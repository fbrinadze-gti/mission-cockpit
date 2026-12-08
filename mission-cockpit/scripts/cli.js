#!/usr/bin/env node
// Cockpit control:  node cli.js <open [sessionId] | status | stop | demo | url>
'use strict';
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const cfg = require('./config');
const Core = require('../web/core.js');

function call(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: cfg.host, port: cfg.port, path: p, method, timeout: 2000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-cockpit': '1' } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (_) { resolve(d); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function ensureServer() {
  try { const h = await call('GET', '/api/health'); if (h.app === 'mission-cockpit') return h; throw new Error('port ' + cfg.port + ' is used by another program'); }
  catch (e) {
    if (e.code !== 'ECONNREFUSED') throw e;
    spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    for (let i = 0; i < 30; i++) { await sleep(150); try { return await call('GET', '/api/health'); } catch (_) {} }
    throw new Error('cockpit server did not start');
  }
}

async function main() {
  const [cmd = 'open', arg] = process.argv.slice(2);
  const base = `http://${cfg.host}:${cfg.port}/`;
  if (cmd === 'url') { console.log(arg ? base + 's/' + encodeURIComponent(arg) : base); return; }
  if (cmd === 'stop') {
    try { await call('POST', '/api/shutdown'); console.log('Cockpit server stopped.'); } catch (_) { console.log('Cockpit server was not running.'); }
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
    const r = await call('POST', '/api/open/' + (arg ? encodeURIComponent(arg) : ''));
    console.log((r.opened ? 'Opened ' : 'Open this in your browser: ') + r.url);
    return;
  }
  if (cmd === 'demo') {
    const sid = 'demo-' + Date.now().toString(36);
    console.log('Playing a demo session: ' + base + 's/' + sid);
    await call('POST', '/api/open/' + sid);
    for (const [delay, ev] of Core.demoScript()) {
      await sleep(delay);
      await call('POST', '/api/event', Object.assign({ sid, t: Date.now() }, ev));
    }
    console.log('Demo finished.');
    return;
  }
  console.log('Usage: node cli.js <open [sessionId] | status | stop | demo | url [sessionId]>');
}

main().catch(e => { console.error('Cockpit: ' + e.message); process.exit(1); });
