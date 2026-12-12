'use strict';
// End to end (v1.7.0 acceptance criteria 4 and 8): a real board, real cockpit servers publishing to it,
// hook events in, and the board's own page logic deciding the callouts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Board = require('../mission-cockpit/scripts/board.js');
const Page = require('../mission-cockpit/web/board-page.js');

const SERVER = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'server.js');
const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-e2e-' + p + '-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex');
function freePort() { return new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }); }
function call(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); r.end(data);
  });
}
async function until(fn, ms) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(200); }
}

async function startBoard(members) {
  const file = path.join(tmp('board'), 'board.json');
  const secrets = { master: crypto.randomBytes(32).toString('hex'), view: crypto.randomBytes(32).toString('hex'), members: new Set(members) };
  Board.writeSecrets(file, secrets);
  const srv = Board.serve({ port: 0, host: '127.0.0.1', file, log: () => {} });
  await new Promise(r => (srv.listening ? r() : srv.once('listening', r)));
  const port = srv.address().port;
  return { port, secrets, key: n => hex(secrets.master, 'member\n' + n), board: () => call(port, 'GET', '/api/board', null, { 'x-team-view': secrets.view }),
    close: () => new Promise(r => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); }) };
}
async function startCockpit(team) {
  const dir = tmp('cockpit'), port = await freePort();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ team }));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^COCKPIT_|^NODE_OPTIONS$/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SERVER], { env: { ...env, COCKPIT_PORT: String(port), COCKPIT_DIR: dir, COCKPIT_NO_BROWSER: '1' }, stdio: 'ignore' });
  assert.ok(await until(() => fs.existsSync(path.join(dir, 'token')), 8000), 'cockpit started');
  const tok = fs.readFileSync(path.join(dir, 'token'), 'utf8');
  return { event: ev => call(port, 'POST', '/api/event', ev, { 'x-cockpit': tok }), stop() { child.kill(); } };
}
function repo(folder, url) {
  const root = path.join(tmp('repo'), folder);
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
  return root;
}
const working = (sid, cwd, branch) => [
  { sid, kind: 'session_start', cwd, branch },
  { sid, kind: 'prompt', text: 'Add passkey sign-in' },
  { sid, kind: 'task_create', id: '1', subject: 'Map the auth flow' },
  { sid, kind: 'task_create', id: '2', subject: 'Build endpoints' },
  { sid, kind: 'task_update', id: '1', status: 'in_progress' },
];

test("a member's task change shows on the board within 10 s", { timeout: 40e3 }, async () => {
  const b = await startBoard(['alex']);
  const c = await startCockpit({ url: 'http://127.0.0.1:' + b.port, name: 'alex', postToken: b.key('alex') });
  try {
    for (const ev of working('e2e-1', repo('portal', 'git@github.com:acme/portal.git'), 'feat/passkeys')) await c.event(ev);
    const first = await until(async () => { const m = JSON.parse((await b.board()).body).members[0]; return m && m.sessions[0].missions[0].counts.tasks === 2 && m; }, 10e3);
    assert.ok(first, 'the first snapshot arrived');
    assert.equal(first.sessions[0].project, 'github.com/acme/portal');
    const t0 = Date.now();
    await c.event({ sid: 'e2e-1', kind: 'task_create', id: '3', subject: 'Write tests' });
    const seen = await until(async () => JSON.parse((await b.board()).body).members[0].sessions[0].missions[0].counts.tasks === 3, 10e3);
    assert.ok(seen, 'the new task reached the board');
    assert.ok(Date.now() - t0 < 10e3, 'within 10 s: ' + (Date.now() - t0) + ' ms');
    const raw = (await b.board()).body;
    for (const leak of ['e2e-1', 'portal' + path.sep, os.tmpdir(), b.key('alex')]) assert.equal(raw.includes(leak), false, leak);
  } finally { c.stop(); await b.close(); }
});

test('two members, same remote, different folders: one card, amber; same branch: red', { timeout: 60e3 }, async () => {
  const b = await startBoard(['alex', 'sam', 'kim']);
  const url = 'http://127.0.0.1:' + b.port;
  const alex = await startCockpit({ url, name: 'alex', postToken: b.key('alex') });
  const sam = await startCockpit({ url, name: 'sam', postToken: b.key('sam') });
  const kim = await startCockpit({ url, name: 'kim', postToken: b.key('kim'), shareLabels: false });
  try {
    for (const ev of working('a', repo('portal', 'https://github.com/Acme/Portal.git'), 'main')) await alex.event(ev);
    for (const ev of working('s', repo('portal-copy', 'git@github.com:acme/portal'), 'feat/other')) await sam.event(ev);
    const data = await until(async () => { const d = JSON.parse((await b.board()).body); return d.members.length === 2 && d; }, 15e3);
    assert.ok(data, 'both members on the board');
    let html = Page.renderBoard(data, { now: data.t });
    assert.equal(Page.groupProjects(data).length, 1, 'one card for one remote');
    assert.match(html, /2 people on this project/);
    assert.doesNotMatch(html, /Same branch/);
    // kim joins on alex's branch, labels off: red, and no branch name leaves kim's machine
    for (const ev of working('k', repo('elsewhere', 'https://github.com/acme/portal'), 'main')) await kim.event(ev);
    const d2 = await until(async () => { const d = JSON.parse((await b.board()).body); return d.members.length === 3 && d; }, 15e3);
    assert.ok(d2, 'kim on the board');
    const k = d2.members.find(m => m.member === 'kim').sessions[0];
    assert.equal('branch' in k, false);
    assert.equal(k.branchHash, d2.members.find(m => m.member === 'alex').sessions[0].branchHash);
    html = Page.renderBoard(d2, { now: d2.t });
    assert.match(html, /Same branch/);
    assert.match(html, /alex/); assert.match(html, /kim/);
  } finally { alex.stop(); sam.stop(); kim.stop(); await b.close(); }
});
