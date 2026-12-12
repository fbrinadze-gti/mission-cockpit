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
  let conn = null, key = null, current = null, panel = null, panelId, timer = null, stopped = false;
  const folders = () => (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);

  function update(list) {
    current = L.pick(list, folders());
    if (!current) return bar.hide();
    bar.text = L.statusText(current);
    bar.show();
  }

  // No server yet, a restart (new token) or a dropped stream: try again in 5 s, quietly.
  function retry() { if (!stopped) { clearTimeout(timer); timer = setTimeout(loop, 5000); } }
  async function loop() {
    if (stopped) return;
    if (!folders().length) return retry(); // no folder open: no session to follow yet
    try {
      conn = await L.connect({ dir, port, folders: folders() }, (type, data) => {
        if (type === 'sessions') update(data);
        else if (type === 'reveal') show(data.id, true);
        else if (type === 'closed') { conn = null; retry(); }
      });
      key = conn.key;
    } catch (e) {
      conn = null;
      retry();
    }
  }

  // Load the cockpit page in an iframe through the forwarded address, so WSL and Remote-SSH work too.
  async function show(id, preserveFocus) {
    if (!key) return vscode.window.showInformationMessage('Mission Cockpit: no cockpit is running yet. It starts with your next Claude Code session.');
    const base = (await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${port}/`))).toString(true).replace(/\/?$/, '/');
    const url = base + (id ? 's/' + encodeURIComponent(id) : '') + '#k=' + key;
    if (!panel) {
      panel = vscode.window.createWebviewPanel('missionCockpit', 'Mission Cockpit', { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
        { enableScripts: true, retainContextWhenHidden: true }); // scripts for the iframe's page; this document has none
      panel.onDidDispose(() => { panel = null; panelId = undefined; });
    } else panel.reveal(undefined, preserveFocus);
    if (panelId !== id) { panelId = id; panel.webview.html = page(url, new URL(base).origin); }
  }

  ctx.subscriptions.push(
    bar,
    vscode.commands.registerCommand('missionCockpit.open', () => show(current ? current.id : null, false)),
    // New folders: reconnect so the server knows what this window follows.
    vscode.workspace.onDidChangeWorkspaceFolders(() => (conn ? conn.close() : loop())),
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
