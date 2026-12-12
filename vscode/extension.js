// Mission Cockpit for VS Code (#20): the live cockpit in an editor panel, and a status bar item.
// Follows the session whose folder is this workspace's; the server reveals it here instead of opening a browser.
'use strict';
const vscode = require('vscode');
const L = require('./lib');

function activate(ctx) {
  const { dir, port } = L.settings();
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  bar.command = 'missionCockpit.open';
  bar.tooltip = 'Mission Cockpit: open the panel';
  // One connection at a time: gen invalidates a stream (or a connect still in flight) once it's replaced.
  let conn = null, gen = 0, key = null, current = null, panel = null, shown = '', timer = null, stopped = false;
  const folders = () => (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);

  function update(list) {
    current = L.pick(list, folders());
    if (!current) return bar.hide();
    bar.text = L.statusText(current);
    bar.show();
  }

  // Drop the current stream and connect again after `ms`. No server yet, a restart (new token) or a
  // dropped stream retries in 5 s, quietly; a folder change reconnects at once.
  function restart(ms) {
    const old = conn; conn = null; gen++;
    if (old) old.close();
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(loop, ms);
  }
  async function loop() {
    if (stopped) return;
    if (!folders().length) return restart(5000); // no folder open: no session to follow yet
    const mine = ++gen;
    try {
      const c = await L.connect({ dir, port, folders: folders() }, (type, data) => {
        if (mine !== gen) return; // a stream this window already replaced
        if (type === 'sessions') update(data);
        else if (type === 'reveal') show(data.id, true);
        else if (type === 'closed') { current = null; bar.hide(); restart(5000); }
      });
      if (mine !== gen || stopped) return c.close(); // replaced or disposed while connecting
      conn = c; key = c.key;
    } catch (e) {
      if (mine === gen) restart(5000);
    }
  }

  // Load the cockpit page in an iframe through the forwarded address, so WSL and Remote-SSH work too.
  // The panel is made before the await, so two quick reveals share one panel.
  async function show(id, preserveFocus) {
    if (!key) return vscode.window.showInformationMessage('Mission Cockpit: no cockpit is running yet. It starts with your next Claude Code session.');
    if (!panel) {
      panel = vscode.window.createWebviewPanel('missionCockpit', 'Mission Cockpit', { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
        { enableScripts: true, retainContextWhenHidden: true }); // scripts for the iframe's page; this document has none
      const p = panel;
      p.onDidDispose(() => { if (panel === p) { panel = null; shown = ''; } });
    } else panel.reveal(undefined, preserveFocus);
    const target = panel;
    const base = (await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${port}/`))).toString(true).replace(/\/?$/, '/');
    const url = base + (id ? 's/' + encodeURIComponent(id) : '') + '#k=' + key;
    // Reload only for another session or a new key (the server restarted with a new token).
    if (panel === target && url !== shown) { shown = url; panel.webview.html = page(url, new URL(base).origin); }
  }

  ctx.subscriptions.push(
    bar,
    vscode.commands.registerCommand('missionCockpit.open', () => show(current ? current.id : null, false)),
    // New folders: reconnect so the server knows what this window follows.
    vscode.workspace.onDidChangeWorkspaceFolders(() => restart(0)),
    { dispose() { stopped = true; clearTimeout(timer); clearInterval(tick); if (conn) conn.close(); } }
  );
  const tick = setInterval(() => { if (current && bar.text) bar.text = L.statusText(current); }, 30e3); // the ETA counts down
  loop();
}

const attr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function page(url, origin) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${attr(origin)}; style-src 'unsafe-inline';">
<style>html,body,iframe{margin:0;padding:0;border:0;width:100%;height:100%;overflow:hidden}</style></head>
<body><iframe src="${attr(url)}" title="Mission Cockpit"></iframe></body></html>`;
}

function deactivate() {}

module.exports = { activate, deactivate };
