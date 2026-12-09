#!/usr/bin/env node
// Cockpit control:  node cli.js <open [sessionId] [--force] | status | stop | demo | url>
'use strict';
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const cfg = require('./config');
const Core = require('../web/core.js');

let auth = ''; // the token, once the server has proved it holds it

function call(method, p, body, key = auth) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: cfg.host, port: cfg.port, path: p, method, timeout: 2000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-cockpit': key } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (_) { resolve(d); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Ask the port who it is. token is set only if the server answered our nonce with HMAC(token, nonce).
async function identify() {
  const nonce = crypto.randomBytes(16).toString('hex');
  const h = (await call('GET', '/api/health?nonce=' + nonce, null, '')) || {};
  const token = cfg.readToken();
  const ok = h.app === 'mission-cockpit' && token && cfg.sameSecret(h.proof, cfg.proof(token, nonce));
  return { h, token: ok ? token : null, legacy: h.app === 'mission-cockpit' && !h.proof };
}

async function ensureServer() {
  let spawnedAt = -99;
  for (let i = 0; i < 30; i++) {
    let id;
    try { id = await identify(); }
    catch (e) {
      if (e.code !== 'ECONNREFUSED') throw e;
      if (i - spawnedAt > 8) { spawnedAt = i; spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); }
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

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const [cmd = 'open', arg] = args.filter(a => a !== '--force');
  const base = `http://${cfg.host}:${cfg.port}/`;
  if (cmd === 'url') { console.log(arg ? base + 's/' + encodeURIComponent(arg) : base); return; }
  if (cmd === 'stop') {
    let id;
    try { id = await identify(); } catch (_) { console.log('Cockpit server was not running.'); return; }
    if (!id.token && !id.legacy) { console.log('Port ' + cfg.port + ' is held by something that is not this cockpit; left it alone.'); return; }
    await call('POST', '/api/shutdown', null, id.token || '1');
    console.log('Cockpit server stopped.');
    return;
  }
  const h = await ensureServer();
  if (cmd === 'status') {
    const list = await call('GET', '/api/sessions');
    console.log(`Cockpit v${h.version} running at ${base}  (auto-open: ${h.open})`);
    if (!list.length) console.log('No sessions yet.');
    for (const s of list.slice(0, 10)) {
      console.log(`- ${s.status.padEnd(6)} ${s.project || '?'}  ${s.done}/${s.total} tasks, ${s.agentsActive} agents active  ${base}s/${encodeURIComponent(s.id)}\n    ${s.label || ''}`);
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
    const sid = 'demo-' + Date.now().toString(36);
    console.log('Playing a demo session: ' + base + 's/' + sid);
    await call('POST', '/api/open/' + sid + '?force=1'); // no events yet, so the session is idle
    for (const [delay, ev] of Core.demoScript()) {
      await sleep(delay);
      await call('POST', '/api/event', Object.assign({ sid, t: Date.now() }, ev));
    }
    console.log('Demo finished.');
    return;
  }
  console.log('Usage: node cli.js <open [sessionId] [--force] | status | stop | demo | url [sessionId]>');
}

main().catch(e => { console.error('Cockpit: ' + e.message); process.exit(1); });
