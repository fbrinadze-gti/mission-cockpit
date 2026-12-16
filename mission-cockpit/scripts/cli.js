#!/usr/bin/env node
// Cockpit control:  node cli.js <open [sessionId] [--force] | status | stop | demo [--team] | url | summary [sessionId] [--mission N]>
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
function summary(id, mission) {
  const fail = msg => { console.log(msg); process.exitCode = 1; };
  if (mission !== undefined && !(Number.isInteger(mission) && mission > 0)) return fail('--mission needs a mission number, e.g. --mission 2');
  const pick = pickSession(id);
  if (pick.error) return fail(pick.error);
  const st = Core.replay(pick.events, cfg.coreOpts);
  if (!st.missions.length) return fail('No mission in this session yet: Claude has not started building anything.');
  const md = Core.missionReport(st, mission, { footer: cfg.summaryFooter });
  if (!md) return fail('No mission ' + mission + ' in this session (it has ' + st.missions.length + ').');
  process.stdout.write(md);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'team-board') return require('./board.js').cli(args.slice(1)); // the board host's commands; no cockpit server involved
  const mi = args.indexOf('--mission');
  const mission = mi >= 0 ? Number(args.splice(mi, 2)[1]) : undefined;
  const force = args.includes('--force');
  const [cmd = 'open', arg] = args.filter(a => a !== '--force');
  if (cmd === 'url') { console.log(cfg.pageUrl(arg, pageKey(cfg.readToken()))); return; }
  if (cmd === 'stop') {
    let id;
    try { id = await cfg.identify(); } catch (_) { console.log('Cockpit server was not running.'); return; }
    if (!id.token && !id.legacy) { console.log('Port ' + cfg.port + ' is held by something that is not this cockpit; left it alone.'); return; }
    await call('POST', '/api/shutdown', null, id.token || '1');
    console.log('Cockpit server stopped.');
    return;
  }
  if (cmd === 'summary') return summary(arg, mission);
  if (cmd === 'mcp') return require('./mcp.js').run(); // read-only MCP server on stdio (#87)
  const h = await ensureServer();
  if (cmd === 'status') {
    const list = await call('GET', '/api/sessions');
    console.log(`Cockpit v${h.version} running at ${cfg.pageUrl(null, pageKey(auth))}  (auto-open: ${h.open})`);
    if (!list.length) console.log('No sessions yet.');
    for (const s of list.slice(0, 10)) {
      console.log(`- ${s.status.padEnd(6)} ${s.project || '?'}  ${s.done}/${s.total} tasks, ${s.agentsActive} agents active  ${cfg.pageUrl(s.id, pageKey(auth))}\n    ${s.label || ''}`);
    }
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
  console.log('Usage: node cli.js <open [sessionId] [--force] | status | stop | demo [--team] | url [sessionId] | summary [sessionId] [--mission N] | team-board <init | add | remove | rotate | show | serve>>');
}

module.exports = { pickSession };
if (require.main === module) main().catch(e => { console.error('Cockpit: ' + e.message); process.exit(1); });
