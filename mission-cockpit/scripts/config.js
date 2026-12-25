// Settings: environment variables win, then ~/.claude/cockpit/config.json, then defaults.
'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const dir = process.env.COCKPIT_DIR || path.join(os.homedir(), '.claude', 'cockpit');
let file = {};
// Only a JSON object counts; anything else (null, an array, a number) is ignored like a parse error.
try { const v = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); if (v && typeof v === 'object' && !Array.isArray(v)) file = v; } catch (_) {}

const portSetting = process.env.COCKPIT_PORT || file.port || 47777; // as written, for doctor's message
const port = Number(portSetting);

// One saved event log per session (server.js writes them, cli.js summary reads them).
const sessionsDir = path.join(dir, 'sessions');
function sessionFile(id) { return path.join(sessionsDir, String(id).replace(/[^\w.-]/g, '_') + '.json'); }

// Per-session token-count cache (the hook reads transcripts from where the last Stop left off, #65).
function usageFile(id) { return path.join(dir, 'usage', String(id).replace(/[^\w.-]/g, '_') + '.json'); }

// One folder per session holds its plan versions (plans.js). The .d suffix does what .json does for the
// session file: "." and ".." can't climb out, Windows can't drop a trailing dot, and ids stay apart.
function plansDir(id) { return path.join(dir, 'plans', String(id).replace(/[^\w.-]/g, '_') + '.d'); }

// Shared secret: the running server writes its token here (readable by this user only), and a
// restarted server reuses it (#50).
// The hook and CLI check the server knows it before sending anything, then use it to post.
const tokenFile = path.join(dir, 'token');
function readToken() {
  try { return fs.readFileSync(tokenFile, 'utf8').trim() || null; }
  catch (e) { return null; } // missing or unreadable: callers treat the server as unverified and send nothing
}
function proof(token, nonce) { return crypto.createHmac('sha256', token).update(String(nonce)).digest('hex'); }
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Host headers the server answers. Clients omit the port when it's 80. remoteHost is one extra name, as sent.
function allowedHosts(p, remoteHost) {
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  return new Set(names.map(n => `${n}:${p}`).concat(p === 80 ? names : [], remoteHost ? remoteHost.toLowerCase() : []));
}

// remoteHost in config.json (phone access): a bare DNS name, lowercased; '' for anything else (a port, a path, a wildcard, spaces,
// localhost, or a name ending in a number, which URLs read as an IPv4 address).
function hostName(v) {
  const h = typeof v === 'string' ? v.toLowerCase() : '';
  return h.length <= 253 && /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*$/.test(h) && !/(^|\.)(localhost|\d+|0x[0-9a-f]*)$/.test(h) ? h : '';
}

// This plugin's version, from its manifest (always shipped with the plugin). A running server
// older than this is replaced, so an upgrade takes effect without waiting for the old server's
// idle shutdown. Newer ones are kept, so two installed versions never take turns restarting each other.
const { version } = require('../.claude-plugin/plugin.json');
function isOlder(a, b) {
  const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
}

// Talking to the local server, for hook.js and cli.js.
const host = '127.0.0.1';
// With a page key, the link carries it in the fragment (#k=), which the page saves and never sends to the server (#50). The key is read-only; the master token is never put in a link.
function pageUrl(id, token) { return `http://${host}:${port}/` + (id ? 's/' + encodeURIComponent(id) : '') + (token ? '#k=' + token : ''); }
// A JSON request; {} when the reply isn't JSON. Connection errors reject.
function call(method, p, body, key = '', timeout = 2000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host, port, path: p, method, timeout,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-cockpit': key } }, res => {
      let d = ''; res.setEncoding('utf8'); res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d) || {}); } catch (_) { resolve({}); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
// Ask the port who it is. token is set only if it answered a fresh nonce with HMAC(token, nonce);
// legacy means a cockpit from before 1.0.2, which has no proofs.
async function identify(timeout) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const h = await call('GET', '/api/health?nonce=' + nonce, null, '', timeout);
  const token = readToken(), ours = h.app === 'mission-cockpit';
  return { h, token: ours && token && sameSecret(h.proof, proof(token, nonce)) ? token : null, legacy: ours && !h.proof };
}
// The program that opens a link, and its arguments. Windows looks for a bare name in the current folder first, and that is the
// project's, so cmd.exe goes by its full path. The others look only in PATH.
function opener(url, platform = process.platform, release = os.release(), env = process.env) {
  const start = ['/c', 'start', '""', url];
  if (platform === 'win32') return [path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), start];
  if (platform === 'darwin') return ['open', [url]];
  return /microsoft/i.test(release) ? ['cmd.exe', start] : ['xdg-open', [url]]; // WSL opens the Windows browser
}
// Start the server detached, logging to server.log (or nowhere if that can't be opened).
function startServer() {
  let out;
  try { fs.mkdirSync(dir, { recursive: true }); out = fs.openSync(path.join(dir, 'server.log'), 'a'); } catch (_) { out = 'ignore'; }
  require('child_process').spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
}

const { posNum: positive } = require('../web/core.js');
// Loop thresholds (#13): only valid overrides; core.js fills in the rest.
function loopSettings(f) {
  const l = (f && f.loop) || {}, out = {};
  for (const k of ['edits', 'fails', 'repeats']) if (Number.isInteger(l[k]) && l[k] >= 2) out[k] = l[k];
  if (positive(l.editMinutes)) out.editMinutes = l.editMinutes;
  return out;
}
// Team board (#11, opt-in). Only the user-level config.json can supply url, name, postToken and caFile;
// the environment can only tighten: COCKPIT_TEAM=off stops publishing, COCKPIT_TEAM_SHARE_LABELS=0 drops labels.
// team.js checks the values; nothing is sent unless url, name and postToken are all there and valid.
function teamSettings(f, env) {
  const t = f && f.team && typeof f.team === 'object' ? f.team : {};
  const str = v => (typeof v === 'string' ? v : undefined);
  return { url: str(t.url), name: str(t.name), postToken: str(t.postToken), caFile: str(t.caFile),
    shareLabels: t.shareLabels !== false && env.COCKPIT_TEAM_SHARE_LABELS !== '0', off: env.COCKPIT_TEAM === 'off' };
}

module.exports = {
  dir, sessionsDir, sessionFile, usageFile, plansDir,
  loopSettings, teamSettings, team: teamSettings(file, process.env),
  // core.js options from the settings: the server's sessions, the page (sent in init) and cli summary.
  coreOpts: { loop: loopSettings(file) },
  version, isOlder,
  host, port, portSetting, pageUrl, call, identify, opener, startServer,
  tokenFile, readToken, proof, sameSecret, allowedHosts,
  // Off by default, and from config.json only: no environment variable can add a host.
  hostName, remoteHost: hostName(file.remoteHost),
  // first-task: open when Claude starts building (first task or agent of a feature)
  // session:    open as soon as a Claude Code session starts
  // never:      don't open; visit the URL yourself or run /cockpit
  open: process.env.COCKPIT_OPEN || file.open || 'first-task',
  noBrowser: process.env.COCKPIT_NO_BROWSER === '1' || file.noBrowser === true,
  // End PR summaries (cli.js summary, COPY SUMMARY) with a "Tracked with Mission Cockpit" link.
  summaryFooter: process.env.COCKPIT_SUMMARY_FOOTER !== '0' && file.summaryFooter !== false,
  retentionDays: Number(file.retentionDays || 14),
  // Task durations kept on this machine for the first ETA of a session (#15): history.json.
  history: file.history !== false,
  historyDays: Number(file.historyDays || 90),
  historyFile: path.join(dir, 'history.json'),
  // Phone alerts (push.js). Nothing is sent until a device turns them on; false hides them and sends nothing.
  push: file.push !== false,
  idleShutdownHours: Number(file.idleShutdownHours || 8)
};
