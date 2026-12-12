'use strict';
// The team board's server (v1.7.0): headers, static map, hardening, rate limits, rotation, board.json, logs.
// Every server listens on port 0; timeouts are injected small so the slow-client tests stay fast.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const Board = require('../mission-cockpit/scripts/board.js');

const hex = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'board-test-'));
const secrets = () => ({ master: crypto.randomBytes(32).toString('hex'), view: crypto.randomBytes(32).toString('hex'), members: new Set(['alex', 'sam']) });

async function start(extra = {}, sec = secrets()) {
  const dir = tmp(), file = path.join(dir, 'board.json'), lines = [];
  Board.writeSecrets(file, sec);
  const srv = Board.serve({ port: 0, host: '127.0.0.1', file, log: l => lines.push(l), limits: { ms: 600 }, ...extra });
  await once(srv, 'listening');
  const t = { srv, sec, file, lines, port: srv.address().port, dir };
  t.stop = () => { srv.close(); srv.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); };
  t.key = n => hex(sec.master, 'member\n' + n);
  return t;
}
function req(t, o = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: t.port, method: o.method || 'GET', path: o.path || '/api/board', headers: o.headers || {}, agent: false }, res => {
      const c = []; res.on('data', d => c.push(d)); res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() }));
    });
    r.on('error', reject); r.end(o.body);
  });
}
const snap = (member, t = Date.now()) => ({ v: 1, member, version: '1.7.0', t, sessions: [{ id: 'r-abc123', project: null, projectName: null, branchHash: null, status: 'active', last: t, missions: [] }] });
function publish(t, member, body, o = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body), ts = String(Date.now());
  const sig = hex(o.key || t.key(member), 'cockpit-team-v1\nPOST /api/publish\n' + ts + '\n' + sha(raw));
  return req(t, { method: 'POST', path: '/api/publish', headers: { 'x-team-ts': ts, 'x-team-sig': sig, 'content-type': 'application/json', ...(o.headers || {}) }, body: raw });
}
const V = t => ({ 'x-team-view': t.sec.view });
const raw = (t, text) => new Promise(resolve => {
  const s = net.connect(t.port, '127.0.0.1', () => s.write(text));
  let buf = ''; s.on('data', d => { buf += d; }); s.on('close', () => resolve(buf)); s.on('error', () => resolve(buf)); // a reset is an answer too
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Resolves when the server closes the connection, within `ms`; false if it is still open.
function closedWithin(s, ms) {
  s.resume(); // a socket nobody reads from never sees the server's FIN
  return new Promise(resolve => { const timer = setTimeout(() => resolve(false), ms); s.on('close', () => { clearTimeout(timer); resolve(true); }); s.on('error', () => {}); }); // 'close' follows an error
}

test('security headers on every response, no CORS', async () => {
  const t = await start();
  try {
    const want = Board.baseHeaders(false);
    assert.equal(want['content-security-policy'], "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'");
    const rs = [
      await req(t, { headers: V(t) }),                                      // 200
      await req(t),                                                         // 401
      await req(t, { path: '/nope' }),                                      // 404
      await req(t, { method: 'OPTIONS' }),                                  // 405
      await req(t, { method: 'POST', path: '/api/publish', headers: {}, body: '{}' }), // 401
    ];
    assert.deepEqual(rs.map(r => r.code), [200, 401, 404, 405, 401]);
    // 413: answered from the headers alone, before any body is sent
    const big = await raw(t, 'POST /api/publish HTTP/1.1\r\nHost: x\r\nContent-Length: 300000\r\nConnection: close\r\n\r\n');
    assert.match(big, /^HTTP\/1\.1 413 /);
    assert.match(big, /content-security-policy: default-src 'none'/i);
    for (const r of rs) {
      for (const k of ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-frame-options', 'cross-origin-opener-policy', 'cross-origin-resource-policy'])
        assert.equal(r.headers[k], want[k], k + ' on ' + r.code);
      assert.equal(r.headers['strict-transport-security'], undefined);
      assert.deepEqual(Object.keys(r.headers).filter(k => k.startsWith('access-control-')), []);
    }
    assert.equal(rs[0].headers['cache-control'], 'no-store');
    assert.ok(Board.baseHeaders(true)['strict-transport-security']);
  } finally { t.stop(); }
});

test('OPTIONS and HEAD get 405', async () => {
  const t = await start();
  try {
    for (const method of ['OPTIONS', 'HEAD', 'PUT', 'DELETE']) assert.equal((await req(t, { method, path: '/' })).code, 405, method);
  } finally { t.stop(); }
});

test('static files come from a fixed map: hostile paths are 404', async () => {
  const t = await start();
  try {
    for (const p of ['/constructor', '/__proto__', '/..%2f', '//', '/%00', '/board.js?x', '/board.html', '/core.js?x=1', '/api/board?k=1', '/../package.json', '/%2e%2e/%2e%2e/x'])
      assert.equal((await req(t, { path: p, headers: V(t) })).code, 404, p);
    assert.equal((await req(t, { path: '/api/member/__proto__', headers: V(t) })).code, 404);
    assert.equal((await req(t, { path: '/api/member/%E0%A4%A', headers: V(t) })).code, 404);
  } finally { t.stop(); }
});

test('TLS bind rule: a non-loopback host needs a certificate', () => {
  const dir = tmp(), file = path.join(dir, 'board.json');
  try {
    Board.writeSecrets(file, secrets());
    for (const host of ['0.0.0.0', '::', '192.168.1.5', 'example.com']) assert.throws(() => Board.serve({ port: 0, host, file }), /without TLS/, host);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('1,000 bad-token requests with spoofed X-Forwarded-For do not lock out a member or a viewer', async () => {
  const t = await start({ log: () => {} });
  try {
    let limited = 0;
    for (let i = 0; i < 1000; i += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, (_, j) => req(t, { headers: { 'x-team-view': 'bad' + (i + j), 'x-forwarded-for': '10.0.' + ((i + j) >> 8) + '.' + ((i + j) & 255) } })));
      for (const r of batch) { assert.ok(r.code === 401 || r.code === 429); if (r.code === 429) limited++; }
    }
    assert.ok(limited > 0, 'the flood was throttled');
    assert.equal((await publish(t, 'alex', snap('alex'))).code, 204);
    assert.equal((await req(t, { headers: V(t) })).code, 200);
  } finally { t.stop(); }
});

test('--trust-proxy=N takes the Nth X-Forwarded-For entry from the right', () => {
  assert.equal(Board.clientIp('1.1.1.1, 2.2.2.2', '9.9.9.9', 1), '2.2.2.2');
  assert.equal(Board.clientIp('1.1.1.1, 2.2.2.2', '9.9.9.9', 2), '1.1.1.1');
  assert.equal(Board.clientIp('1.1.1.1, 2.2.2.2', '9.9.9.9', 3), '9.9.9.9');
  assert.equal(Board.clientIp('1.1.1.1, evil', '9.9.9.9', 1), '9.9.9.9');
  assert.equal(Board.clientIp('6.6.6.6', '9.9.9.9', 0), '9.9.9.9');
  assert.equal(Board.clientIp(undefined, '::ffff:9.9.9.9', 1), '9.9.9.9');
});

test('with --trust-proxy=1 a flood from one forwarded address leaves another untouched', async () => {
  const t = await start({ trustProxy: 1, log: () => {} });
  try {
    for (let i = 0; i < 60; i++) await req(t, { headers: { 'x-team-view': 'bad', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } });
    assert.equal((await req(t, { headers: { 'x-team-view': 'bad', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } })).code, 429);
    assert.equal((await req(t, { headers: { 'x-team-view': 'bad', 'x-forwarded-for': '1.1.1.1, 3.3.3.3' } })).code, 401);
  } finally { t.stop(); }
});

test('a slow header and a slow body are dropped', async () => {
  const t = await start({ limits: { ms: 500 } });
  try {
    const a = net.connect(t.port, '127.0.0.1', () => a.write('GET /api/board HTTP/1.1\r\nHost: x\r\nX-A: '));
    assert.equal(await closedWithin(a, 4000), true, 'slow header');
    const b = net.connect(t.port, '127.0.0.1', () => b.write('POST /api/publish HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"v"'));
    assert.equal(await closedWithin(b, 4000), true, 'slow body');
  } finally { t.stop(); }
});

test('the connection cap refuses connections past it', async () => {
  const t = await start({ limits: { ms: 5000, maxConnections: 3 } });
  const open = [];
  try {
    for (let i = 0; i < 3; i++) { const s = net.connect(t.port, '127.0.0.1'); await once(s, 'connect'); open.push(s); }
    await sleep(100);
    const extra = net.connect(t.port, '127.0.0.1');
    extra.on('error', () => {}); // the refusal may arrive as a reset
    assert.equal(await closedWithin(extra, 2000), true);
    assert.equal(open.every(s => !s.destroyed), true);
  } finally { open.forEach(s => s.destroy()); t.stop(); }
});

test('Content-Length together with Transfer-Encoding is rejected', async () => {
  const t = await start();
  try {
    const r = await raw(t, 'POST /api/publish HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n');
    assert.match(r, /^HTTP\/1\.1 400 /);
    assert.match(r, /content-security-policy/i);
  } finally { t.stop(); }
});

test('rotate, add and remove take effect in the running board within 2 s', async () => {
  const t = await start();
  try {
    assert.equal((await publish(t, 'zed', snap('zed'), { key: hex(t.sec.master, 'member\nzed') })).code, 401);
    const oldView = t.sec.view;
    assert.equal((await publish(t, 'alex', snap('alex'))).code, 204);
    const s = Board.loadSecrets(t.file);
    s.members.add('zed'); s.members.delete('alex'); s.view = crypto.randomBytes(32).toString('hex');
    Board.writeSecrets(t.file, s);
    await sleep(2600);
    assert.equal((await publish(t, 'zed', snap('zed'), { key: hex(t.sec.master, 'member\nzed') })).code, 204);
    assert.equal((await publish(t, 'alex', snap('alex', Date.now() + 5))).code, 401);
    assert.equal((await req(t, { headers: { 'x-team-view': oldView } })).code, 401);
    const b = JSON.parse((await req(t, { headers: { 'x-team-view': s.view } })).body);
    assert.deepEqual(b.members.map(m => m.member), ['zed'], 'the removed member is gone from the board too');
  } finally { t.stop(); }
});

test('board.json is written 0600 and a world-readable one is refused (POSIX)', { skip: process.platform === 'win32' }, () => {
  const dir = tmp(), file = path.join(dir, 'board.json');
  try {
    Board.writeSecrets(file, secrets());
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    fs.chmodSync(file, 0o644);
    assert.throws(() => Board.serve({ port: 0, host: '127.0.0.1', file }), /can be read by other users/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('writeSecrets leaves no temp file behind and the file reads back', () => {
  const dir = tmp(), file = path.join(dir, 'board.json');
  try {
    Board.writeSecrets(file, secrets());
    const s = secrets();
    Board.writeSecrets(file, s);
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')), []);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).master, s.master);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('writeSecrets does not follow a planted symlink at the old temp name', { skip: process.platform === 'win32' }, () => {
  const dir = tmp(), file = path.join(dir, 'board.json'), decoy = path.join(dir, 'decoy.txt');
  try {
    fs.writeFileSync(decoy, 'untouched');
    fs.symlinkSync(decoy, file + '.' + process.pid + '.tmp');
    Board.writeSecrets(file, secrets());
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'untouched');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a missing, truncated or empty board.json stops the board with a clear message', () => {
  const dir = tmp(), file = path.join(dir, 'board.json');
  try {
    assert.throws(() => Board.serve({ port: 0, file }), /cannot read/);
    fs.writeFileSync(file, '{"master":"abc', { mode: 0o600 });
    assert.throws(() => Board.serve({ port: 0, file }), /not valid JSON/);
    fs.writeFileSync(file, '{"master":"","view":"","members":[]}', { mode: 0o600 });
    assert.throws(() => Board.serve({ port: 0, file }), /not a board file/);
    fs.writeFileSync(file, '{"master":"' + 'a'.repeat(64) + '","view":"' + 'b'.repeat(64) + '","members":["../x"]}', { mode: 0o600 });
    assert.throws(() => Board.serve({ port: 0, file }), /not a board file/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('log lines: no token, no injected line, even with CR LF in a name', async () => {
  const t = await start({ trustProxy: 1 });
  try {
    const evil = 'bob\r\nboard FAKE accepted';
    const body = JSON.stringify(snap(evil));
    const ts = String(Date.now());
    await req(t, { method: 'POST', path: '/api/publish', body, headers: { 'x-team-ts': ts, 'x-team-sig': hex(t.sec.view, 'x'), 'x-forwarded-for': '1.2.3.4' } });
    await req(t, { headers: { 'x-team-view': t.sec.view + 'x', authorization: 'Bearer ' + t.sec.master } });
    await publish(t, 'alex', snap('alex'));
    await publish(t, 'alex', snap('alex', 1));
    const all = t.lines.join('\n');
    assert.ok(t.lines.length >= 4);
    for (const l of t.lines) { assert.doesNotMatch(l, /[\r\n]/); assert.match(l, /^board \d{4}-/); }
    for (const secret of [t.sec.view, t.sec.master, t.key('alex'), t.key('sam')]) assert.equal(all.includes(secret), false);
    assert.doesNotMatch(all, /FAKE/);
    assert.doesNotMatch(all, /\/api\//);
  } finally { t.stop(); }
});

test('--public-host: a wrong Host header gets 421', async () => {
  const t = await start({ publicHost: 'board.example.com' });
  try {
    assert.equal((await req(t, { headers: { ...V(t), host: 'evil.test' } })).code, 421);
    assert.equal((await req(t, { headers: { ...V(t), host: '127.0.0.1:' + t.port } })).code, 421);
    assert.equal((await req(t, { headers: { ...V(t), host: 'Board.Example.com:443' } })).code, 200);
  } finally { t.stop(); }
});

test('publish then read over HTTP: summaries on /api/board, full snapshot on /api/member, 304 with the ETag', async () => {
  const t = await start();
  try {
    assert.equal((await publish(t, 'sam', snap('sam'))).code, 204);
    const r = await req(t, { headers: V(t) });
    assert.equal(JSON.parse(r.body).members[0].member, 'sam');
    assert.equal((await req(t, { headers: { ...V(t), 'if-none-match': r.headers.etag } })).code, 304);
    const m = await req(t, { path: '/api/member/sam', headers: V(t) });
    assert.equal(JSON.parse(m.body).sessions[0].id, 'r-abc123');
    assert.equal((await req(t, { path: '/api/member/sam' })).code, 401);
  } finally { t.stop(); }
});

test('CLI: --url sets the address members post to and viewers open', () => {
  const { execFileSync } = require('child_process');
  const dir = tmp(), file = path.join(dir, 'board.json');
  const run = (...a) => execFileSync(process.execPath, [path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js'), 'team-board', ...a, '--file', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const init = run('init', '--url', 'https://board.example.com:8443/');
    const s = Board.loadSecrets(file);
    assert.ok(init.includes('https://board.example.com:8443/#k=' + s.view), init);
    const add = run('add', 'alex', '--url', 'https://board.example.com:8443');
    const cfg = JSON.parse(add.slice(add.indexOf('{'), add.lastIndexOf('}') + 1));
    assert.equal(cfg.team.url, 'https://board.example.com:8443');
    assert.ok(run('show', '--url', 'https://board.example.com:8443').includes('https://board.example.com:8443/#k=' + s.view));
    for (const bad of ['http://board.example.com', 'https://u:p@board.example.com', 'https://board.example.com/x', 'https://board.example.com/?a=1', 'nonsense'])
      assert.throws(() => run('show', '--url', bad), /--url/, bad);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: init, add, show, rotate, remove', () => {
  const { execFileSync } = require('child_process');
  const dir = tmp(), file = path.join(dir, 'board.json');
  const run = (...a) => execFileSync(process.execPath, [path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js'), 'team-board', ...a, '--file', file, '--public-host', 'board.example.com'], { encoding: 'utf8' });
  try {
    const init = run('init');
    const s = Board.loadSecrets(file);
    assert.ok(init.includes(s.view) && init.includes('https://board.example.com/#k=' + s.view));
    const add = run('add', 'Alex R.');
    const cfg = JSON.parse(add.slice(add.indexOf('{'), add.lastIndexOf('}') + 1));
    assert.deepEqual(cfg, { team: { url: 'https://board.example.com', name: 'Alex R.', postToken: hex(s.master, 'member\nAlex R.') } });
    assert.throws(() => run('add', '../bad'), /name/);
    assert.ok(run('show').includes(cfg.team.postToken));
    run('rotate', 'view');
    assert.notEqual(Board.loadSecrets(file).view, s.view);
    run('rotate', 'master');
    assert.notEqual(Board.loadSecrets(file).master, s.master);
    run('remove', 'Alex R.');
    assert.equal(Board.loadSecrets(file).members.size, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('demo --team: a local board with two members on one project and branch, and a share link', { timeout: 20e3 }, async () => {
  const d = await Board.demoTeam({ port: 0, log: () => {} });
  try {
    assert.match(d.link, /^http:\/\/127\.0\.0\.1:\d+\/#k=[A-Za-z0-9_-]{20,}$/);
    const view = d.link.split('#k=')[1];
    const res = await new Promise((resolve, reject) => http.get(d.link.split('#')[0] + 'api/board', { headers: { 'x-team-view': view } }, r => {
      let b = ''; r.on('data', c => (b += c)); r.on('end', () => resolve({ status: r.statusCode, body: b }));
    }).on('error', reject));
    assert.equal(res.status, 200);
    const ms = JSON.parse(res.body).members;
    assert.deepEqual(ms.map(m => m.member).sort(), ['alex', 'sam']);
    const [a, s] = ms.map(m => m.sessions[0]);
    assert.equal(a.project, s.project);
    assert.equal(a.branchHash, s.branchHash);
    assert.ok(a.missions[0].counts.tasks > 0);
  } finally { await d.stop(); }
});
