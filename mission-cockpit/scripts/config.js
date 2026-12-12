// Settings: environment variables win, then ~/.claude/cockpit/config.json, then defaults.
'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const dir = process.env.COCKPIT_DIR || path.join(os.homedir(), '.claude', 'cockpit');
let file = {};
try { file = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch (_) {}

const port = Number(process.env.COCKPIT_PORT || file.port || 47777);

// One saved event log per session (server.js writes them, cli.js summary reads them).
const sessionsDir = path.join(dir, 'sessions');
function sessionFile(id) { return path.join(sessionsDir, String(id).replace(/[^\w.-]/g, '_') + '.json'); }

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

// Host headers the server answers: a loopback name on any port, or none. The DNS rebinding guard needs
// only the name (a hostile site sends its own); a forwarded port (Remote-SSH, WSL, VS Code) differs (#20).
function isLoopbackHost(h) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(String(h || '').toLowerCase());
}

// Same folder on this machine; Windows paths compare without case. A folder that's gone compares by name.
function samePath(a, b) { return !!a && !!b && norm(a) === norm(b); }
function norm(p) {
  try { p = fs.realpathSync(p); } catch (_) { p = path.resolve(p); }
  return process.platform === 'win32' ? p.toLowerCase() : p;
}
// The folder itself or anything under it (a subfolder, a worktree in it).
function inside(child, parent) {
  if (!child || !parent) return false;
  const r = path.relative(norm(parent), norm(child));
  return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); // '..foo' is a child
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
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d) || {}); } catch (_) { resolve({}); } });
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
// Start the server detached, logging to server.log (or nowhere if that can't be opened).
function startServer() {
  let out;
  try { fs.mkdirSync(dir, { recursive: true }); out = fs.openSync(path.join(dir, 'server.log'), 'a'); } catch (_) { out = 'ignore'; }
  require('child_process').spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
}

// Budget per mission (#16): a positive number, or null for none. The environment wins over the file.
const { posNum: positive } = require('../web/core.js');
const fromEnv = v => (v == null || String(v).trim() === '' ? null : positive(Number(v)));
function budgetSettings(f, env) {
  const b = (f && f.budget) || {};
  return {
    missionCost: fromEnv(env.COCKPIT_BUDGET_COST) ?? positive(b.missionCost),
    missionTokens: fromEnv(env.COCKPIT_BUDGET_TOKENS) ?? positive(b.missionTokens),
    warnAt: typeof b.warnAt === 'number' && b.warnAt > 0 && b.warnAt < 1 ? b.warnAt : 0.8
  };
}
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
const budget = budgetSettings(file, process.env);

module.exports = {
  dir, sessionsDir, sessionFile,
  budgetSettings, loopSettings, budget, teamSettings, team: teamSettings(file, process.env),
  // core.js options from the settings: the server's sessions, the page (sent in init) and cli summary.
  coreOpts: { loop: loopSettings(file), warnAt: budget.warnAt },
  version, isOlder,
  host, port, pageUrl, call, identify, startServer,
  tokenFile, readToken, proof, sameSecret, isLoopbackHost, samePath, inside,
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
  idleShutdownHours: Number(file.idleShutdownHours || 8)
};
