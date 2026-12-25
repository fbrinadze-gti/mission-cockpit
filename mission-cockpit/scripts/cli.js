#!/usr/bin/env node
// Cockpit control:  node cli.js <open [sessionId] [--force] | status [--json] | stop | doctor [--fix] [--json] | demo [--team] | url | phone | pair <code> | findings <file|-> [sessionId] [--source name] | summary [sessionId] [--mission N] [--json] | wait [sessionId] [--mission N] --until done|blocked|waiting [--timeout 30m]>
// wait exits 0 when met, 124 on timeout, 1 on error, 2 on bad arguments. COCKPIT_WAIT_MS sets its poll interval (default 2000; for tests).
'use strict';
const fs = require('fs');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');
const cfg = require('./config');
const Core = require('../web/core.js');

let auth = ''; // the token, once the server has proved it holds it
// Links carry the page's read-only key, derived from the token, never the token itself (#50).
const pageKey = t => (t ? cfg.proof(t, 'page') : '');
const call = (method, p, body, key = auth) => cfg.call(method, p, body, key);

async function ensureServer() {
  let spawnedAt = -99;
  for (let i = 0; i < 30; i++) {
    let id;
    try { id = await cfg.identify(); }
    catch (e) {
      if (e.code !== 'ECONNREFUSED') throw e;
      if (i - spawnedAt > 8) { spawnedAt = i; cfg.startServer(); }
      await sleep(150); continue;
    }
    if (id.token && cfg.isOlder(id.h.version, cfg.version)) {
      // Our own server, from an older plugin version: replace it so this version's behaviour applies.
      await call('POST', '/api/shutdown', null, id.token);
      await sleep(150); continue;
    }
    if (id.token) { auth = id.token; return id.h; }
    if (id.h.app !== 'mission-cockpit') throw new Error('port ' + cfg.port + ' is used by another program');
    if (id.legacy) await call('POST', '/api/shutdown', null, '1'); // a cockpit from before 1.0.2: replace it
    await sleep(150); // a server that just started may not have written its token yet
  }
  throw new Error('cockpit server did not start, or could not prove it is the cockpit on port ' + cfg.port);
}

// The events of a saved session file, or null if it's missing or unreadable.
function readEvents(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).events; } catch (_) { return null; }
}
function samePath(a, b) {
  const norm = p => {
    try { p = fs.realpathSync(p); } catch (_) { p = path.resolve(p); } // a folder that's gone still compares by name
    return process.platform === 'win32' ? p.toLowerCase() : p;
  };
  return !!a && norm(a) === norm(b);
}

// A saved session, read from disk (no server needed): the given id, else the newest session started in
// cwd, else the newest. -> { id, events } or { error }. Used by summary, wait and the MCP server (#87).
function pickSession(id, cwd = process.cwd()) {
  const dir = cfg.sessionsDir;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => path.join(dir, f)) : [];
  if (!files.length) return { error: 'No saved sessions in ' + dir };
  if (id) {
    const events = readEvents(cfg.sessionFile(id));
    return events ? { id, events } : { error: 'No session ' + id + '. Run: node ' + __filename + ' status' };
  }
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of files) {
    const evs = readEvents(f), start = evs && evs.find(e => e.kind === 'session_start');
    if (start && samePath(start.cwd, cwd)) return { id: path.basename(f, '.json'), events: evs };
  }
  const events = readEvents(files[0]);
  return events ? { id: path.basename(files[0], '.json'), events } : { error: 'Could not read ' + files[0] };
}

// Print a mission as Markdown for a PR body.
function summary(id, mission, json) {
  const fail = msg => { console.log(msg); process.exitCode = 1; };
  if (mission !== undefined && !(Number.isInteger(mission) && mission > 0)) return fail('--mission needs a mission number, e.g. --mission 2');
  const pick = pickSession(id);
  if (pick.error) return fail(pick.error);
  const st = Core.replay(pick.events, cfg.coreOpts);
  if (!st.missions.length) return fail('No mission in this session yet: Claude has not started building anything.');
  if (json) {
    const view = Core.stateView(st, Date.now(), mission);
    if (!view) return fail('No mission ' + mission + ' in this session (it has ' + st.missions.length + ').');
    return console.log(JSON.stringify(Object.assign({ id: pick.id }, view)));
  }
  const md = Core.missionReport(st, mission, { footer: cfg.summaryFooter });
  if (!md) return fail('No mission ' + mission + ' in this session (it has ' + st.missions.length + ').');
  process.stdout.write(md);
}

const UNITS = { s: 1e3, m: 60e3, h: 3600e3 };
const parseTimeout = t => { const m = /^(\d+)([smh])$/.exec(t); return m && Number(m[1]) * UNITS[m[2]]; };

// Block until a mission is done, a task is blocked or Claude is waiting. Exit 0 met, 124 timeout, 1 error, 2 bad arguments.
async function wait(id, mission, until, timeoutArg = '30m') {
  const bad = msg => { console.log(msg); process.exitCode = 2; };
  if (!['done', 'blocked', 'waiting'].includes(until)) return bad('--until needs done, blocked or waiting');
  const ms = parseTimeout(timeoutArg);
  if (!ms) return bad('--timeout needs a number and a unit, e.g. 90s, 30m or 2h');
  if (mission !== undefined && !(Number.isInteger(mission) && mission > 0)) return bad('--mission needs a mission number, e.g. --mission 2');
  const pick = pickSession(id);
  if (pick.error) { console.log(pick.error); process.exitCode = 1; return; }
  const every = Number(process.env.COCKPIT_WAIT_MS) || 2000, end = Date.now() + ms;
  const q = '/api/v1/s/' + encodeURIComponent(pick.id) + '/state' + (mission ? '?mission=' + mission : '');
  const met = v => {
    if (until === 'blocked') { const t = v.tasks.find(x => x.blocked); return t && 'Task #' + t.id + ' is blocked (' + t.subject + ').'; }
    if (until === 'waiting') return v.waiting && 'Claude is waiting: ' + v.waiting.text;
    const m = v.missions.find(x => x.n === (mission || v.mission));
    return m && m.state === 'done' && 'Mission ' + m.n + ' is done (' + m.done + '/' + m.total + ' tasks).';
  };
  for (;;) {
    try {
      await ensureServer(); // restarts a stopped server
      const v = await call('GET', q);
      const msg = v.api && met(v); // no api: a mission that does not exist yet (404), keep waiting
      if (msg) { console.log(msg); return; }
    } catch (e) { if (/another program/.test(e.message)) throw e; } // refused, reset, timed out: retry until the deadline
    const left = end - Date.now();
    if (left <= 0) { console.log('Timed out after ' + timeoutArg + ' waiting for ' + until + '.'); process.exitCode = 124; return; }
    await sleep(Math.min(every, left));
  }
}

// A QR code in half-block characters, two module rows to a line, with its quiet zone of 4.
function qrText(text) {
  const m = require('../web/qr.js').matrix(text), size = m.length + 8;
  const dark = (r, c) => !!(m[r - 4] && m[r - 4][c - 4]);
  // In a terminal: black on white, whatever its colours are. Anywhere else there is no colour, so the ink is
  // the light modules, which is right on a dark background.
  const colour = process.stdout.isTTY && !process.env.NO_COLOR;
  const ink = colour ? dark : (r, c) => !dark(r, c);
  const lines = [];
  for (let r = 0; r < size; r += 2) {
    let line = '';
    for (let c = 0; c < size; c++) line += ' \u2584\u2580\u2588'[(ink(r, c) ? 2 : 0) + (ink(r + 1, c) ? 1 : 0)];
    lines.push(colour ? '\x1b[30;107m' + line + '\x1b[0m' : line);
  }
  return { width: size, colour, text: lines.join('\n') };
}

// What to do on an iPhone, where a Home Screen app starts without the key. The iPhone test may change these words.
const HOME_SCREEN = 'If you add the page to the Home Screen, the app asks for the link once. Copy the whole link above to your phone and paste it there. Keep it private.';

// The link as a code to scan, or what to do where one can't be read.
function showCode(link) {
  // Past 213 bytes (a host name of about 140) a link does not fit; the printed link still has it all.
  if (Buffer.byteLength(link) > 213) return;
  const qr = qrText(link);
  if (process.stdout.columns && process.stdout.columns < qr.width) return console.log('Widen the window to ' + qr.width + ' columns to see the code, then run this again.');
  console.log('Or point the phone\'s camera at this code. It is that link, so show it to nobody else.');
  console.log(qr.text);
  // No colour: most likely Claude ran this, where the code may come out inverted or be retyped wrongly.
  if (!qr.colour) console.log('If the camera does not read it, run this in your own terminal: node "' + __filename + '" phone');
}

// Phone access: print what to run and the link. Changes nothing, starts nothing.
function phone() {
  const file = path.join(cfg.dir, 'config.json');
  if (!cfg.remoteHost) {
    console.log('Phone access is off. To turn it on, add this computer\'s Tailscale name to ' + file + ':');
    console.log('  { "remoteHost": "mybox.tail1234.ts.net" }');
    console.log('A bare host name only (no https://, port or path). `tailscale status --json` shows it as Self.DNSName, without the final dot.');
    console.log('Then run `node "' + __filename + '" stop` and `node "' + __filename + '" phone` again.');
    return;
  }
  console.log('Phone access through your own tailnet (' + cfg.remoteHost + '):');
  console.log('1. Install Tailscale on this computer and on the phone, and sign both in to the same tailnet.');
  console.log('2. On this computer run: tailscale serve --bg http://127.0.0.1:' + cfg.port);
  console.log('   Use serve, never funnel: funnel would publish the cockpit to the internet.');
  const k = pageKey(cfg.readToken());
  const link = 'https://' + cfg.remoteHost + '/#k=' + k;
  if (k) {
    console.log('Then open on the phone: ' + link);
    showCode(link);
    console.log(HOME_SCREEN);
  }
  else console.log('No key yet: start the cockpit (/cockpit), then run this again for the link.');
  console.log('If the cockpit was already running when you set remoteHost, stop it first: node "' + __filename + '" stop');
  console.log('To turn it off: tailscale serve --https=443 off, remove "remoteHost" from ' + file + ', and stop the cockpit.');
}

// The findings in a JSON text, checked and masked like a command, or { error } naming the first bad item.
function readFindings(text) {
  const { redact } = require('./hook.js');
  let list;
  try { list = JSON.parse(text.replace(/^\ufeff/, '')); } catch (_) { return { error: 'The findings are not valid JSON.' }; }
  if (!Array.isArray(list)) return { error: 'The findings must be a JSON array of {file, line, severity, text}.' };
  if (list.length > 500) return { error: 'At most 500 findings at a time; got ' + list.length + '.' };
  const str = v => typeof v === 'string' && v.trim() !== '';
  const items = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    const bad = !x || typeof x !== 'object' || Array.isArray(x) ? 'is not an object'
      : !str(x.file) || x.file.length > 200 ? 'needs a file (a path of at most 200 characters)'
      : x.line != null && !(Number.isInteger(x.line) && x.line > 0) ? 'has a line that is not a whole number from 1'
      : !str(x.severity) || x.severity.length > 20 ? 'needs a severity (a word such as error or warning)'
      : !str(x.text) ? 'needs a text' : null;
    if (bad) return { error: 'Finding ' + (i + 1) + ' ' + bad + ': ' + Core.trunc(JSON.stringify(x), 120) };
    items.push({ file: redact(x.file), line: x.line == null ? null : x.line, severity: redact(x.severity), text: Core.trunc(redact(x.text), 200) });
  }
  return { items };
}

// Attach CI or linter results to a session. A later post from the same source replaces them.
async function findings(file, id, source) {
  const fail = (msg, code = 1) => { console.log(redactLine(msg)); process.exitCode = code; };
  const redactLine = m => require('./hook.js').redact(m);
  if (!file) return fail('Usage: node cli.js findings <file|-> [sessionId] [--source name]', 2);
  let text = '';
  if (file === '-') { process.stdin.setEncoding('utf8'); for await (const c of process.stdin) text += c; }
  else try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return fail('Could not read ' + file); }
  const got = readFindings(text);
  if (got.error) return fail(got.error);
  const pick = pickSession(id);
  if (pick.error) return fail(pick.error);
  const ev = { sid: pick.id, kind: 'findings', t: Date.now(), source: Core.trunc(require('./hook.js').redact(source || (file === '-' ? 'stdin' : path.basename(file))), 60), items: got.items };
  if (JSON.stringify(ev).length > 256 * 1024) return fail('Those findings are too large to send at once; send fewer.');
  await ensureServer();
  const r = await call('POST', '/api/event', ev);
  if (!r.ok) return fail('The cockpit did not take the findings.');
  console.log(got.items.length + ' findings added to session ' + pick.id + '.');
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'team-board') return require('./board.js').cli(args.slice(1)); // the board host's commands; no cockpit server involved
  const mi = args.indexOf('--mission');
  const mission = mi >= 0 ? Number(args.splice(mi, 2)[1]) : undefined;
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const until = opt('--until'), timeout = opt('--timeout'), source = opt('--source');
  const force = args.includes('--force'), json = args.includes('--json');
  const [cmd = 'open', arg] = args.filter(a => a !== '--force' && a !== '--json');
  if (cmd === 'url') { console.log(cfg.pageUrl(arg, pageKey(cfg.readToken()))); return; }
  if (cmd === 'stop') {
    let id;
    try { id = await cfg.identify(); } catch (_) { console.log('Cockpit server was not running.'); return; }
    if (!id.token && !id.legacy) { console.log('Port ' + cfg.port + ' is held by something that is not this cockpit; left it alone.'); return; }
    await call('POST', '/api/shutdown', null, id.token || '1');
    console.log('Cockpit server stopped.');
    return;
  }
  if (cmd === 'phone') return phone();
  if (cmd === 'summary') return summary(arg, mission, json);
  if (cmd === 'wait') return wait(arg, mission, until, timeout);
  if (cmd === 'findings') return findings(arg, args.filter(a => a !== '--force' && a !== '--json')[2], source);
  if (cmd === 'mcp') return require('./mcp.js').run(); // read-only MCP server on stdio (#87)
  // Before ensureServer(): a plain doctor run must never start the server.
  if (cmd === 'doctor') { process.exitCode = await require('./doctor.js').cli(args); return; }
  const h = await ensureServer();
  if (cmd === 'status') {
    if (json) { const r = await call('GET', '/api/v1/sessions'); return console.log(JSON.stringify({ api: 1, version: h.version, url: cfg.pageUrl(null, pageKey(auth)), sessions: r.sessions })); }
    const list = await call('GET', '/api/sessions');
    console.log(`Cockpit v${h.version} running at ${cfg.pageUrl(null, pageKey(auth))}  (auto-open: ${h.open})`);
    if (!list.length) console.log('No sessions yet.');
    for (const s of list.slice(0, 10)) {
      console.log(`- ${s.status.padEnd(6)} ${s.project || '?'}  ${s.done}/${s.total} tasks, ${s.agentsActive} agents active  ${cfg.pageUrl(s.id, pageKey(auth))}\n    ${s.label || ''}`);
    }
    return;
  }
  if (cmd === 'pair') {
    const r = await call('POST', '/api/pair/confirm', { code: String(arg || '') });
    console.log(r.ok ? 'This page can now answer Claude.' : 'That code is wrong or has expired. Get a new one on the page.');
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'open') {
    const r = await call('POST', '/api/open/' + (arg ? encodeURIComponent(arg) : '') + (force ? '?force=1' : ''));
    if (arg && !r.known) {
      console.log('No session ' + arg + '. Run: node ' + __filename + ' status');
      return;
    }
    if (r.idle && !force) {
      console.log("No active work in this session, so the page wasn't opened.");
      console.log('Open it anyway: node ' + __filename + ' open' + (arg ? ' ' + arg : '') + ' --force');
      console.log('URL: ' + r.url);
      return;
    }
    console.log((r.opened ? 'Opened ' : 'Open this in your browser: ') + r.url);
    return;
  }
  if (cmd === 'demo') {
    if (process.argv.includes('--team')) {
      const d = await require('./board.js').demoTeam({ unref: false });
      console.log('Team board demo, two members on one project and branch. Open:');
      console.log(d.link);
      console.log('Press Ctrl+C to stop; the demo board and its secrets are removed.');
      process.on('SIGINT', () => d.stop().then(() => process.exit(0)));
      return;
    }
    const sid = 'demo-' + Date.now().toString(36);
    console.log('Playing a demo session: ' + cfg.pageUrl(sid, pageKey(auth)));
    await call('POST', '/api/open/' + sid + '?force=1'); // no events yet, so the session is idle
    for (const [delay, ev] of Core.demoScript()) {
      await sleep(delay);
      await call('POST', '/api/event', Object.assign({ sid, t: Date.now() }, ev));
    }
    console.log('Demo finished.');
    return;
  }
  console.log('Usage: node cli.js <open [sessionId] [--force] | status [--json] | stop | doctor [--fix] [--json] | demo [--team] | url [sessionId] | phone | pair <code> | findings <file|-> [sessionId] [--source name] | summary [sessionId] [--mission N] [--json] | wait [sessionId] [--mission N] --until done|blocked|waiting [--timeout 30m] | team-board <init | add | remove | rotate | show | serve>>');
}

module.exports = { pickSession };
if (require.main === module) main().catch(e => { console.error('Cockpit: ' + e.message); process.exit(1); });
