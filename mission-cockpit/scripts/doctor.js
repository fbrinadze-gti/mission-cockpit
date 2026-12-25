// cli.js doctor [--fix] [--json]: checks what the cockpit depends on and prints a fix for each problem.
// A plain run is read-only: it writes no files and never starts, stops or replaces the server.
// --fix applies the safe repairs below, then checks again. It never edits config.json, never writes the
// token, never kills a process and never deletes a file.
'use strict';
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const { valid, goodDevice } = require('./push');

const KNOWN_KEYS = ['port', 'open', 'noBrowser', 'summaryFooter', 'retentionDays', 'history', 'historyDays', 'idleShutdownHours', 'loop', 'team', 'remoteHost', 'push'];
const OPEN_VALUES = ['first-task', 'session', 'never'];
const DAY = 864e5;

const ok = (detail) => ({ status: 'ok', detail });
const warn = (detail, fix, repair) => ({ status: 'warn', detail, fix, repair });
const fail = (detail, fix, repair) => ({ status: 'fail', detail, fix, repair });

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
function suggest(key) {
  const k = key.toLowerCase();
  return KNOWN_KEYS.find(c => editDistance(k, c.toLowerCase()) <= 2) || KNOWN_KEYS.find(c => c.toLowerCase().startsWith(k) || k.startsWith(c.toLowerCase()));
}
const writable = p => { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch (_) { return false; } };
// The server saves an active session about once a second, not atomically, and prunes expired ones on start.
// So a file written in the last few seconds may be mid-write (not broken), and one listed may be gone by the
// time it's read (not broken either).
const SETTLE_MS = 5000;
const GONE = 'gone';
// Saved sessions as { f, t: mtime }, newest first; files deleted since the listing are left out.
function sessionFiles() {
  let names;
  try { names = fs.readdirSync(cfg.sessionsDir).filter(f => f.endsWith('.json')); } catch (_) { return []; }
  const out = [];
  for (const f of names) { try { out.push({ f, t: fs.statSync(path.join(cfg.sessionsDir, f)).mtimeMs }); } catch (_) { /* gone */ } }
  return out.sort((a, b) => b.t - a.t);
}
// The session's data, GONE when it was deleted meanwhile, or null when it can't be read.
function readSession(f) {
  try { const d = JSON.parse(fs.readFileSync(path.join(cfg.sessionsDir, f), 'utf8')); return d && Array.isArray(d.events) ? d : null; }
  catch (e) { return e.code === 'ENOENT' ? GONE : null; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(test, ms) { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await test()) return true; return false; }

// Start this plugin's server and wait until it proves it holds the token.
async function startCurrent() {
  cfg.startServer();
  let s;
  if (!(await until(async () => (s = await probe()).state === 'current', 10000))) throw new Error('the server did not start; see ' + path.join(cfg.dir, 'server.log'));
  return s;
}
// Stop an older or pre-1.0.2 cockpit the way ensureServer() does, wait for the port to free, start ours.
async function replace(s) {
  await cfg.call('POST', '/api/shutdown', null, s.state === 'legacy' ? '1' : s.token);
  if (!(await until(async () => (await probe()).state === 'none', 3000))) throw new Error('the old server did not stop');
  return startCurrent();
}

// True when dir is folder or inside it, so doctor run from a project's subfolder still finds its sessions.
function within(dir, folder) {
  if (!folder) return false;
  const norm = p => { try { p = fs.realpathSync(p); } catch (_) { p = path.resolve(p); } return process.platform === 'win32' ? p.toLowerCase() : p; };
  const rel = path.relative(norm(folder), norm(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
const ago = ms => (ms < 3600e3 ? Math.max(0, Math.round(ms / 60e3)) + ' min' : Math.round(ms / 3600e3) + ' h') + ' ago';

async function node() {
  const v = process.versions.node;
  return Number(v.split('.')[0]) >= 18 ? ok('v' + v) : fail('v' + v + ' is older than the Node 18 the cockpit needs', 'install Node 18 or later');
}

async function folder() {
  const missing = [cfg.dir, cfg.sessionsDir].find(p => !fs.existsSync(p));
  const create = async () => { fs.mkdirSync(cfg.sessionsDir, { recursive: true }); return 'created ' + missing; };
  if (missing) return warn(missing + ' does not exist yet (created on first run)', 'run doctor --fix, or start Claude Code here', create);
  const locked = [cfg.dir, cfg.sessionsDir].find(p => !writable(p));
  if (locked) return fail(locked + ' is not writable, so sessions and the token cannot be saved', 'give your user write access to ' + locked);
  return ok(cfg.dir + ' is writable');
}

async function config() {
  const file = path.join(cfg.dir, 'config.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    return e.code === 'ENOENT' ? ok('no config.json (defaults)') : fail('config.json cannot be read: ' + e.message, 'check the file\'s permissions');
  }
  if (raw.charCodeAt(0) === 0xFEFF) return fail('config.json starts with a byte-order mark, so all its settings are ignored', 'save it as UTF-8 without BOM');
  let data;
  try { data = JSON.parse(raw); } catch (e) { return fail('config.json is not valid JSON (' + e.message + '), so all its settings are ignored', 'fix the JSON in ' + file); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('config.json is not a JSON object, so all its settings are ignored', 'make it an object, e.g. {"open":"never"}');
  const problems = [];
  for (const k of Object.keys(data)) {
    if (KNOWN_KEYS.includes(k)) continue;
    const s = suggest(k);
    problems.push('unknown key "' + k + '"' + (s ? ' (did you mean "' + s + '"?)' : ''));
  }
  if ('open' in data && !OPEN_VALUES.includes(data.open)) problems.push('"open" is "' + data.open + '"; use ' + OPEN_VALUES.join(', '));
  if ('remoteHost' in data && !cfg.hostName(data.remoteHost)) problems.push('"remoteHost" is ignored; use a bare host name (not localhost or an IP address; no port, path, wildcard or spaces), e.g. mybox.tail1234.ts.net');
  return problems.length ? warn('config.json: ' + problems.join('; '), 'edit ' + file) : ok('config.json is valid');
}

async function env() {
  if (process.env.COCKPIT_DISABLE === '1') return warn('COCKPIT_DISABLE=1: hooks are off for sessions started from this shell', 'unset COCKPIT_DISABLE');
  const shown = ['COCKPIT_OPEN', 'COCKPIT_PORT', 'COCKPIT_NO_BROWSER'];
  const set = Object.keys(process.env).filter(k => k.startsWith('COCKPIT_')).sort()
    .map(k => (shown.includes(k) ? k + '=' + process.env[k] : k));
  return ok(set.length ? set.join(', ') : 'no COCKPIT_* settings');
}

// What holds the port: none | current | older | legacy | foreign | unproven. Only asks /api/health.
async function probe() {
  let id;
  try { id = await cfg.identify(1500); }
  catch (e) { return { state: e.code === 'ECONNREFUSED' ? 'none' : 'foreign' }; }
  const h = id.h || {};
  if (h.app !== 'mission-cockpit') return { state: 'foreign' };
  if (id.legacy) return { state: 'legacy', version: h.version };
  if (!id.token) return { state: 'unproven', version: h.version, pid: h.pid };
  return { state: cfg.isOlder(h.version, cfg.version) ? 'older' : 'current', version: h.version, token: id.token };
}

async function server(ctx) {
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    ctx.server = { state: 'badport' };
    return fail('"' + cfg.portSetting + '" is not a valid port', 'set COCKPIT_PORT (or "port" in config.json) to a number from 1 to 65535');
  }
  const s = ctx.server = await probe();
  const p = cfg.port;
  switch (s.state) {
    case 'none': return warn('nothing on port ' + p + ": the server isn't running (it starts on the next event)", 'run doctor --fix, or /cockpit',
      async () => 'started cockpit v' + (await startCurrent()).version);
    case 'current': return ok('cockpit v' + s.version + ' on port ' + p + (cfg.isOlder(cfg.version, s.version) ? ' (newer than this plugin v' + cfg.version + ')' : ''));
    case 'older': return fail('cockpit v' + s.version + ' is running, older than this plugin (v' + cfg.version + ')', 'run doctor --fix, or: node cli.js stop',
      async () => 'replaced v' + s.version + ' with v' + (await replace(s)).version);
    case 'legacy': return fail('a cockpit from before v1.0.2 holds port ' + p, 'run doctor --fix, or: node cli.js stop',
      async () => 'replaced the pre-1.0.2 cockpit with v' + (await replace(s)).version);
    case 'unproven': return fail('a cockpit (pid ' + s.pid + ') holds port ' + p + " but doesn't match the token file", 'end process ' + s.pid + ', then run /cockpit');
    default: return fail('port ' + p + ' is used by another program', 'set COCKPIT_PORT to a free port');
  }
}

async function token(ctx) {
  const s = ctx.server || {};
  if (s.state === 'none') return ok('no server running; the token is created on start');
  // No cockpit we could check (bad port, another program) or one older than tokens: the server line says what to do.
  if (['badport', 'foreign', 'legacy'].includes(s.state)) return ok('not checked (see server)');
  if (!cfg.readToken()) {
    return fail("token file missing or unreadable, so hooks can't post", 'end the server process' + (s.pid ? ' (pid ' + s.pid + ')' : '') + ' and run /cockpit');
  }
  return ok('present');
}

// Phone alerts. Reads push.json itself: loading it through push.js would rewrite or set aside a damaged one.
// Nothing from the file is printed, not even a parser's message, which can quote it.
async function alerts() {
  if (!cfg.push) return ok('phone alerts turned off in config.json ("push": false)');
  const remote = '; remote address (remoteHost) ' + (cfg.remoteHost ? 'set' : 'not set');
  let data = { devices: [], sent: [] };
  try {
    data = JSON.parse(fs.readFileSync(path.join(cfg.dir, 'push.json'), 'utf8'));
  } catch (e) {
    if (e.code && e.code !== 'ENOENT') return warn('push.json cannot be read (' + e.code + ')' + remote, "check the file's permissions");
    if (!e.code) data = null;
  }
  if (!valid(data)) {
    return warn('push.json is damaged' + remote, 'the cockpit sets it aside as push.json.broken when it starts; then turn alerts on again on each device');
  }
  const devices = data.devices.filter(goodDevice), stale = devices.filter(d => d.wrongKey).length;
  const state = devices.length ? 'phone alerts on for ' + devices.length + ' device' + (devices.length > 1 ? 's' : '') : 'phone alerts off (no device has turned them on)';
  if (!stale) return ok(state + remote);
  return warn(state + '; ' + stale + (stale > 1 ? ' have keys that no longer fit' : ' has a key that no longer fits') + remote,
    'on that device, open Alerts and choose Turn on again');
}

async function sessions() {
  const read = sessionFiles().map(x => Object.assign(x, { d: readSession(x.f) })).filter(x => x.d !== GONE);
  if (!read.length) return ok('no saved sessions');
  const files = read.map(x => x.f);
  const bad = read.filter(x => !x.d && Date.now() - x.t > SETTLE_MS).map(x => x.f);
  if (!bad.length) return ok(files.length + ' saved, all readable');
  return warn(bad.length + ' of ' + files.length + " saved sessions can't be read: " + bad.join(', '), 'run doctor --fix to move them to sessions/broken/', async () => {
    const dest = path.join(cfg.sessionsDir, 'broken');
    fs.mkdirSync(dest, { recursive: true });
    for (const f of bad) {
      let to = path.join(dest, f);
      if (fs.existsSync(to)) to = path.join(dest, path.basename(f, '.json') + '-' + Date.now() + '.json'); // never overwrite
      try { fs.renameSync(path.join(cfg.sessionsDir, f), to); } catch (e) { if (e.code !== 'ENOENT') throw e; } // pruned meanwhile
    }
    return 'moved ' + bad.length + ' to sessions/broken/';
  });
}

async function hooks(ctx) {
  for (const { f } of sessionFiles()) {
    const d = readSession(f), start = d && d !== GONE && d.events.find(e => e && e.kind === 'session_start');
    if (!start || !within(ctx.cwd, start.cwd)) continue;
    const last = Math.max(...d.events.map(e => Number(e && e.t) || 0));
    if (Date.now() - last <= DAY) return ok('last event from this folder ' + ago(Date.now() - last));
    break;
  }
  return warn('no events from this folder in the last 24 hours',
    'if Claude Code is running here, check /plugin shows mission-cockpit enabled and /hooks lists its hooks');
}

const CHECKS = { node, folder, config, env, server, token, alerts, sessions, hooks };

async function pass(ctx) {
  const out = [];
  for (const [id, fn] of Object.entries(CHECKS)) {
    let r;
    try { r = await fn(ctx); } catch (e) { r = fail('check failed: ' + e.message); }
    out.push(Object.assign({ id }, r));
  }
  return out;
}

// The order --fix repairs in: the folder first, since the server writes its token there.
const FIX_ORDER = ['folder', 'sessions', 'server'];

async function run({ fix = false, cwd = process.cwd() } = {}) {
  const first = await pass({ cwd });
  if (!fix) return first;
  const fixed = {}, errors = {};
  for (const id of FIX_ORDER) {
    const c = first.find(x => x.id === id);
    if (!c || !c.repair) continue;
    try { fixed[id] = await c.repair(); } catch (e) { errors[id] = e.message; }
  }
  const second = await pass({ cwd });
  for (const c of second) {
    if (fixed[c.id]) c.fixed = fixed[c.id];
    if (errors[c.id]) c.fixError = errors[c.id];
    delete c.repair;
  }
  return second;
}

const ICON = { ok: '✓', warn: '⚠', fail: '✗' };
function format(checks, version, fixed = false) {
  const lines = ['Mission Cockpit doctor (plugin v' + version + ')'];
  for (const c of checks) {
    lines.push(ICON[c.status] + ' ' + c.id.padEnd(10) + ' ' + c.detail);
    if (c.fixed) lines.push(' '.repeat(13) + 'fixed: ' + c.fixed);
    if (c.fixError) lines.push(' '.repeat(13) + 'fix failed: ' + c.fixError);
    if (c.status !== 'ok' && c.fix) lines.push(' '.repeat(13) + 'fix: ' + c.fix);
  }
  const f = checks.filter(c => c.status === 'fail').length, w = checks.filter(c => c.status === 'warn').length;
  if (!f && !w) lines.push('All checks passed.');
  else lines.push(f + ' failed, ' + w + ' warning' + (w === 1 ? '' : 's') + '.' +
    (!fixed && checks.some(c => c.repair) ? ' Run with --fix to repair what can be repaired.' : ''));
  return lines.join('\n');
}

async function cli(args) {
  const fix = args.includes('--fix'), json = args.includes('--json');
  const checks = await run({ fix });
  if (json) console.log(JSON.stringify({ api: 1, version: cfg.version, checks: checks.map(({ repair, ...c }) => c) }));
  else console.log(format(checks, cfg.version, fix));
  return checks.some(c => c.status === 'fail') ? 1 : 0;
}

module.exports = { CHECKS, run, format, cli };
