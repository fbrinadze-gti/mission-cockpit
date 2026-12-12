// Mission Cockpit for VS Code (#20): everything that doesn't need the vscode API, so node --test covers it.
// Runs on the workspace side, where the cockpit server and its token file are. Sends only the page key.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

// The same settings the plugin reads (mission-cockpit/scripts/config.js): env, then config.json, then defaults.
function settings(env = process.env, home = os.homedir()) {
  const dir = env.COCKPIT_DIR || path.join(home, '.claude', 'cockpit');
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); }
  catch (e) { file = {}; } // no config.json, or unreadable: the plugin falls back to defaults the same way
  return { dir, port: Number(env.COCKPIT_PORT || file.port || 47777) };
}

const hmac = (token, msg) => crypto.createHmac('sha256', token).update(String(msg)).digest('hex');
// The read-only key the cockpit page uses; the token itself never leaves this process.
const pageKey = token => hmac(token, 'page');

// Is cwd one of the folders, or under one (a subfolder, a worktree)? Windows paths ignore case.
function inFolders(cwd, folders, platform = process.platform) {
  if (!cwd) return false;
  const P = platform === 'win32' ? path.win32 : path.posix;
  // Real paths on this machine (a symlinked or junctioned workspace), as the server compares them.
  const real = p => {
    if (platform !== process.platform) return P.resolve(p);
    try { return fs.realpathSync(p); } catch (e) { return P.resolve(p); } // a folder that's gone compares by name
  };
  const norm = p => (platform === 'win32' ? real(p).toLowerCase() : real(p));
  return folders.some(f => {
    const r = P.relative(norm(f), norm(cwd));
    return r === '' || (r !== '..' && !r.startsWith('..' + P.sep) && !P.isAbsolute(r));
  });
}

// The workspace's session: the newest live one, else the newest one.
function pick(sessions, folders, platform) {
  const mine = sessions.filter(s => inFolders(s.cwd, folders, platform)).sort((a, b) => (b.last || 0) - (a.last || 0));
  return mine.find(s => s.status !== 'ended') || mine[0] || null;
}

function statusText(s, now = Date.now()) {
  const n = s.agentsActive || 0, t = s.running || 0;
  const what = n ? `${n} running` : t ? `${t} task${t === 1 ? '' : 's'} running` : 'idle';
  const min = s.eta && s.eta > now ? Math.ceil((s.eta - now) / 60e3) : 0;
  const eta = !min ? '' : min < 60 ? ` · ETA ${min}m` : ` · ETA ${Math.floor(min / 60)}h ${min % 60}m`;
  return '🛰 ' + what + (n || t ? eta : '');
}

function get(port, p, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout }, resolve);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}
async function getJson(port, p) {
  const res = await get(port, p);
  let d = ''; for await (const c of res) d += c;
  return JSON.parse(d);
}

// Check the server proves the token (as cli.js does), then hold the editor stream open. onEvent gets
// ('sessions', list), ('reveal', {id, label, project}) and ('closed') once the stream ends.
async function connect({ port, dir, folders }, onEvent) {
  const token = fs.readFileSync(path.join(dir, 'token'), 'utf8').trim();
  const nonce = crypto.randomBytes(16).toString('hex');
  const h = await getJson(port, '/api/health?nonce=' + nonce);
  if (h.app !== 'mission-cockpit' || h.proof !== hmac(token, nonce)) throw new Error('port ' + port + ' is not this user\'s cockpit');
  const q = folders.map(f => '&cwd=' + encodeURIComponent(f)).join('');
  const res = await get(port, '/api/stream?k=' + pageKey(token) + q, 0);
  if (res.statusCode !== 200) { res.resume(); throw new Error('stream refused: ' + res.statusCode); }
  res.setEncoding('utf8');
  let buf = '';
  res.on('data', c => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i); buf = buf.slice(i + 2);
      const type = /^event: (.+)$/m.exec(frame), data = /^data: (.*)$/m.exec(frame);
      if (!type || !data) continue; // the retry line and pings carry no event
      let payload;
      try { payload = JSON.parse(data[1]); } catch (e) { console.error('mission-cockpit: bad frame', e.message); continue; }
      onEvent(type[1], payload);
    }
  });
  // A dropped connection ends in 'close' too; that's where the caller reconnects.
  res.on('error', e => console.error('mission-cockpit: stream error', e.message));
  res.on('close', () => onEvent('closed'));
  return { key: pageKey(token), close: () => res.destroy() };
}

module.exports = { settings, pageKey, inFolders, pick, statusText, connect };
