'use strict';
// Security fuzzing and abuse tests (v1.7.0, task 12). Seeded, so a failure reproduces: the seed is in the test names.
// Every server here listens on 127.0.0.1 and nothing leaves the machine. Tokens never go into a name, a message or a log line.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const { spawn } = require('child_process');
const Board = require('../mission-cockpit/scripts/board.js');

const SEED = 20261211;
const SERVER = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'server.js');
const MASTER = 'a1'.repeat(32), VIEW = 'b2'.repeat(32), NAMES = ['alex', 'sam'];
const hex = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex');
const shaHex = s => crypto.createHash('sha256').update(s).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'security-test-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- seeded generators ---------- */
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ri = (r, n) => Math.floor(r() * n);
const pick = (r, a) => a[ri(r, a.length)];
// bidi overrides and isolates, zero-width, BOM, C0, C1, line and paragraph separators
const NASTY = ['\u202e', '\u202a', '\u202c', '\u2066', '\u2069', '\u061c', '\u200e', '\u200f', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u0000', '\u0007', '\u001b', '\u007f', '\u0085', '\u009f', '\u2028', '\u2029', '\r', '\n'];
const nastyStr = r => { let s = 'ab'; for (let i = 0, n = 1 + ri(r, 6); i < n; i++) s += pick(r, NASTY) + pick(r, ['x', 'Z', '1', ' ']); return s; };
const PROTO = ['__proto__', 'constructor', 'prototype'];

function snap(member, t) {
  return { v: 1, member, version: '1.7.0', t, sessions: [{ id: 'r-abc123', project: 'github.com/acme/portal', projectName: 'portal', branch: 'feat/x', branchHash: '0123456789abcdef',
    status: 'active', last: t, missions: [{ n: 1, label: 'Mission 1', started: t - 1000, done: null, eta: t + 5000,
      counts: { tasks: 2, done: 1, run: 1, blocked: 0, stalled: 0 }, tokens: 100, cost: 0.1,
      tasks: [{ n: '1', subject: 'Map it', status: 'completed', started: t - 900, done: t - 500, deps: [], agent: null, stalled: false },
        { n: '2', subject: 'Build it', status: 'in_progress', started: t - 400, done: null, deps: ['1'], agent: 'a1', stalled: false }],
      agents: [{ id: 'a1', type: 'Explore', status: 'running' }] }] }] };
}
// JSON.stringify writes an own "__proto__" key only if it was defined as an own property
function defineOwn(o, k, v) { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); }
function randJson(r, depth = 0) {
  const k = ri(r, depth > 4 ? 6 : 9);
  switch (k) {
    case 0: return null;
    case 1: return r() < 0.5;
    case 2: return pick(r, [0, 1, -1, 1e15, 1e16, 1.5e300, 5e-324, 2 ** 53, -(2 ** 31), r() * 1e13]);
    case 3: return pick(r, ['', 'alex', 'r-abc', nastyStr(r), 'x'.repeat(ri(r, 5000))]);
    case 4: return Math.floor(r() * 1e13);
    case 5: return pick(r, ['v', 'member', 't', 'sessions', 'tasks']);
    case 6: return Array.from({ length: ri(r, 5) }, () => randJson(r, depth + 1));
    default: { const o = {}; for (let i = 0, n = ri(r, 6); i < n; i++) defineOwn(o, r() < 0.2 ? pick(r, PROTO) : pick(r, ['v', 'member', 'version', 't', 'sessions', 'id', 'x', nastyStr(r)]), randJson(r, depth + 1)); return o; }
  }
}
function evilValue(r) {
  switch (ri(r, 14)) {
    case 0: return null;
    case 1: return -1;
    case 2: return 1e16;
    case 3: return 'x'.repeat(300 + ri(r, 100000));
    case 4: return nastyStr(r);
    case 5: return [];
    case 6: return {};
    case 7: return [[]];
    case 8: return Array.from({ length: 300 }, () => 0);
    case 9: { let v = 0; for (let i = 0; i < 60; i++) v = [v]; return v; }
    case 10: { const o = {}; defineOwn(o, '__proto__', { polluted: true }); return o; }
    case 11: return true;
    case 12: return 'r-' + nastyStr(r);
    default: return pick(r, ['running', 'done', 'x', '0123456789abcdeg', '']);
  }
}
function allNodes(o, out = []) {
  if (o && typeof o === 'object') for (const k of Object.keys(o)) { out.push([o, k]); allNodes(o[k], out); }
  return out;
}
function allObjects(o, out = []) {
  if (o && typeof o === 'object') { if (!Array.isArray(o)) out.push(o); for (const k of Object.keys(o)) allObjects(o[k], out); }
  return out;
}
const TEXT_KEYS = ['label', 'subject', 'project', 'projectName', 'branch', 'version', 'type'];
// A body, as a Buffer, built from a valid snapshot for member `who` at time t. Returns { buf, kind }.
function genBody(r, who, t) {
  const cls = ri(r, 12);
  const base = snap(who, t);
  if (cls === 0) return { buf: Buffer.from(JSON.stringify(randJson(r))), kind: 'random-json' };
  if (cls === 1) return { buf: Buffer.from(Array.from({ length: ri(r, 2000) }, () => ri(r, 256))), kind: 'random-bytes' };
  if (cls === 2) { const s = JSON.stringify(base); return { buf: Buffer.from(s.slice(0, ri(r, s.length))), kind: 'truncated' }; }
  if (cls === 3) { const d = 1000 + ri(r, 120000); return { buf: Buffer.from('['.repeat(d) + ']'.repeat(r() < 0.5 ? d : ri(r, d))), kind: 'deep-array-text' }; }
  if (cls === 4) { const d = 1000 + ri(r, 20000); return { buf: Buffer.from('{"v":1,"member":"' + who + '","version":"1","t":' + t + ',"sessions":' + '{"a":'.repeat(d) + '1' + '}'.repeat(d) + '}'), kind: 'deep-object-text' }; }
  if (cls === 5) { // proto keys at every level
    for (const o of allObjects(base)) { defineOwn(o, '__proto__', { polluted: 1 }); defineOwn(o, 'constructor', { prototype: { polluted: 1 } }); defineOwn(o, 'prototype', { polluted: 1 }); }
    return { buf: Buffer.from(JSON.stringify(base)), kind: 'proto-everywhere' };
  }
  if (cls === 6) { // proto keys as raw text, first and last in the object, plus duplicate keys
    let s = JSON.stringify(base);
    s = pick(r, [
      s.replace(/^\{/, '{"__proto__":{"polluted":1},'), s.replace(/\}$/, ',"__proto__":{"polluted":1}}'), s.replace(/^\{/, '{"constructor":{"prototype":{"polluted":1}},'),
      s.replace(/^\{/, '{"t":1,"t":' + t + ',"member":"sam","member":"' + who + '",'), s.replace('"sessions":[{', '"sessions":[{"prototype":1,'),
    ]);
    return { buf: Buffer.from(s), kind: 'proto-or-duplicate-text' };
  }
  if (cls === 7) { // numbers as text
    let s = JSON.stringify(base);
    const bad = pick(r, ['1e999', '-1e999', '-0', '0x10', 'NaN', 'Infinity', '1e-999', '99999999999999999999999', '-1', '1.', '01', '+1', '.5']);
    let n = 1 + ri(r, 3);
    s = s.replace(/-?\d+(\.\d+)?(?=[,}\]])/g, m => (n-- > 0 && r() < 0.4 ? bad : m));
    return { buf: Buffer.from(s), kind: 'numbers-as-text' };
  }
  // 8-11: structural mutations of a valid snapshot (wrong types, huge strings, bidi/control text, arrays for objects)
  const m = base;
  for (let i = 0, n = 1 + ri(r, 3); i < n; i++) {
    const nodes = allNodes(m);
    if (cls === 8 && r() < 0.8) { // text fields get nasty strings: these stay valid and must come out clean
      const tk = nodes.filter(([, k]) => TEXT_KEYS.includes(k));
      if (tk.length) { const [p, k] = pick(r, tk); p[k] = nastyStr(r) + (r() < 0.3 ? 'y'.repeat(ri(r, 500)) : ''); continue; }
    }
    const [p, k] = pick(r, nodes);
    const op = ri(r, 4);
    if (op === 0) delete p[k]; else if (op === 1) defineOwn(p, r() < 0.5 ? pick(r, PROTO) : 'extra' + ri(r, 9), evilValue(r)); else p[k] = evilValue(r);
  }
  return { buf: Buffer.from(JSON.stringify(m)), kind: 'mutated-snapshot' };
}

/* ---------- signing and checks ---------- */
function signed(key, buf, ts) {
  return { 'x-team-ts': String(ts), 'x-team-sig': hex(key, 'cockpit-team-v1\nPOST /api/publish\n' + ts + '\n' + shaHex(buf)) };
}
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const protoState = () => [Object.prototype, Array.prototype, Function.prototype].map(p => Object.getOwnPropertyNames(p).sort().join('|'));
const excerpt = buf => JSON.stringify(buf.toString('latin1').slice(0, 160)) + ' (' + buf.length + ' bytes, sha256 ' + shaHex(buf).slice(0, 12) + ')';

/* ---------- 1. the store ---------- */
test(`store publish fuzz: 5,000 seeded bodies (seed ${SEED})`, () => {
  const r = mulberry32(SEED), before = protoState(), codes = {}, failures = [];
  const now = 2e12, view = { 'x-team-view': VIEW };
  const fail = (i, kind, buf, what) => { if (failures.length < 12) failures.push(`#${i} ${kind}: ${what} input ${excerpt(buf)}`); };
  for (let i = 0; i < 5000; i++) {
    const S = Board.createStore({ secrets: { master: MASTER, view: VIEW, members: new Set(NAMES) }, now: () => now });
    const who = pick(r, NAMES);
    const { buf, kind } = i % 50 === 0 ? { buf: Buffer.from(JSON.stringify(snap(who, now))), kind: 'valid' } : genBody(r, who, now);
    let res;
    try { res = S.publish('POST', '/api/publish', signed(S.memberKey(who), buf, now), buf); }
    catch (e) { fail(i, kind, buf, 'threw ' + e.name); continue; }
    codes[res.code] = (codes[res.code] || 0) + 1;
    if (![204, 400, 413, 429].includes(res.code)) fail(i, kind, buf, 'status ' + res.code);
    // Nothing of the input comes back: the answer is a fixed shape from a fixed vocabulary.
    const okReason = ['ok', 'schema', 'json', 'size', 'rate', 'replay-full'].includes(res.reason);
    const okShape = Object.keys(res).every(k => ['code', 'reason', 'headers', 'member', 'bytes'].includes(k)) && Object.keys(res.headers).length === 0 && (res.member === undefined || NAMES.includes(res.member));
    if (!okReason || !okShape) fail(i, kind, buf, 'unexpected response shape ' + JSON.stringify(res).slice(0, 120));
    if (res.code === 204) {
      for (const [what, out] of [['board', S.board(view)], ['member', S.member(view, who)]]) {
        let j;
        try { j = JSON.parse(out.body); } catch (e) { fail(i, kind, buf, what + ' view is not JSON (' + e.name + ')'); continue; }
        if (out.code !== 200 || typeof j !== 'object') fail(i, kind, buf, what + ' view status ' + out.code);
        if (BAD_CHARS.test(out.body)) fail(i, kind, buf, what + ' view has a raw bidi, zero-width or control character');
      }
    }
  }
  assert.deepEqual(protoState(), before, 'a built-in prototype gained a key');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted'), false);
  assert.ok(codes[204] > 100 && codes[400] > 1000, 'the fuzz must exercise both the accept and the reject paths: ' + JSON.stringify(codes));
  assert.equal(failures.length, 0, `seed ${SEED}, codes ${JSON.stringify(codes)}:\n` + failures.join('\n'));
});

/* ---------- servers and raw requests ---------- */
async function startBoard(extra = {}) {
  const dir = tmp(), file = path.join(dir, 'board.json'), lines = [];
  Board.writeSecrets(file, { master: MASTER, view: VIEW, members: new Set(NAMES) });
  const srv = Board.serve({ port: 0, host: '127.0.0.1', file, log: l => lines.push(l), limits: { ms: 600 }, ...extra });
  await once(srv, 'listening');
  return { srv, lines, port: srv.address().port, key: n => hex(MASTER, 'member\n' + n),
    stop() { srv.close(); srv.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
// Send raw bytes, read until the server closes. status 0 means it closed without answering; hung means it never closed.
function rawReq(port, data, wait = 5000) {
  return new Promise(resolve => {
    const chunks = []; let hung = false, err = null;
    const s = net.connect(port, '127.0.0.1', () => s.write(data));
    const t = setTimeout(() => { hung = true; s.destroy(); }, wait);
    s.on('data', c => chunks.push(c));
    s.on('error', e => { err = e.code; }); // a reset by the server counts as an answer; 'close' follows and reports what was read
    s.on('close', () => { clearTimeout(t); const text = Buffer.concat(chunks).toString('latin1'); const m = /^HTTP\/1\.[01] (\d{3})/.exec(text); resolve({ status: m ? Number(m[1]) : 0, text, hung, err }); });
  });
}
const httpReq = (port, o) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method: o.method || 'GET', path: o.path || '/api/board', headers: o.headers || {}, agent: false }, res => {
    const c = []; res.on('data', d => c.push(d)); res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() }));
  });
  r.on('error', reject); r.end(o.body);
});
function build(method, p, headers, body) {
  const h = { host: '127.0.0.1', connection: 'close', ...headers };
  return Buffer.concat([Buffer.from(method + ' ' + p + ' HTTP/1.1\r\n' + Object.keys(h).map(k => k + ': ' + h[k] + '\r\n').join('') + '\r\n', 'latin1'), body || Buffer.alloc(0)]);
}

/* ---------- 2. the HTTP surface ---------- */
test(`board HTTP fuzz: 300 seeded requests with bad headers, bad paths, bad framing (seed ${SEED})`, async () => {
  const t = await startBoard(), r = mulberry32(SEED + 1), before = protoState();
  const tokens = [MASTER, VIEW, t.key('alex'), t.key('sam')];
  const results = [], failures = [];
  try {
    const job = async i => {
      const k = i % 12, who = pick(r, NAMES), ts = Date.now();
      const { buf } = genBody(r, who, ts);
      const ok = signed(t.key(who), buf, ts);
      const post = (h, body = buf, extra = {}) => build('POST', '/api/publish', { 'content-length': body.length, ...h, ...extra }, body);
      let data;
      switch (k) {
        case 0: data = post(ok); break;
        case 1: data = post({ 'x-team-sig': ok['x-team-sig'] }); break;
        case 2: data = post({ 'x-team-ts': pick(r, ['', 'abc', '-1', '1e12', '17' + '9'.repeat(30), '0x1234567890123', ' 2000000000000', ts + ';' + ts]), 'x-team-sig': ok['x-team-sig'] }); break;
        case 3: data = post({ 'x-team-ts': ok['x-team-ts'], 'x-team-sig': pick(r, ['', 'zz', ok['x-team-sig'].slice(1), ok['x-team-sig'] + '0', 'g'.repeat(64), ok['x-team-sig'].toUpperCase(), 'f'.repeat(4000)]) }); break;
        case 4: data = post(ok, buf, { 'content-length': Math.max(0, buf.length - 1 - ri(r, 20)) }); break;
        case 5: data = post(ok, buf, { 'content-length': buf.length + 1 + ri(r, 500) }); break;
        case 6: data = post(ok, Buffer.from('0\r\n\r\n'), { 'transfer-encoding': 'chunked', 'content-length': 5 }); break;
        case 7: data = build(pick(r, ['PUT', 'DELETE', 'PATCH', 'BREW', 'OPTIONS', 'TRACE', 'CONNECT', 'get', 'PO ST', 'HEAD']), pick(r, ['/api/publish', '/api/board', '/']), { 'content-length': 0, ...ok }); break;
        case 8: data = build('GET', pick(r, ['/../board.json', '/%2e%2e/board.json', '//api/board', '/..%2fboard.json', '/api/member/%2e%2e%2fboard.json', '/api/member/%ff', '/api/member/' + '..%2f'.repeat(20), '/%00', '/board.json', '/./api/board/../board.json', '/\\..\\board.json', 'http://example.com/api/board', '*']), { 'x-team-view': VIEW }); break;
        case 9: data = build('GET', '/' + pick(r, ['a', '%41', '../']).repeat(20000 + ri(r, 60000)), { 'x-team-view': VIEW }); break;
        case 10: data = build('GET', '/api/board', { [pick(r, ['x-team-view', 'x-forwarded-for', 'if-none-match', 'x-x'])]: 'q'.repeat(17000 + ri(r, 30000)) }); break;
        default: data = post(ok, buf, { 'content-length': pick(r, ['abc', '-1', '1e3', '0x10', '', '1 2', '99999999999999999999', String(300 * 1024)]) }); break;
      }
      const res = await rawReq(t.port, data);
      results.push({ i, k, res });
    };
    for (let i = 0; i < 300; i += 25) await Promise.all(Array.from({ length: Math.min(25, 300 - i) }, (_, j) => job(i + j)));
    for (const { i, k, res } of results) {
      if (res.hung) failures.push(`#${i} case ${k}: the connection never closed`);
      if (res.status >= 500) failures.push(`#${i} case ${k}: status ${res.status}`);
      for (const tok of tokens) if (res.text.includes(tok)) failures.push(`#${i} case ${k}: a board token is in the response`);
    }
    for (const l of t.lines) for (const tok of tokens) if (l.includes(tok)) failures.push('a board token is in a log line');
    const after = await httpReq(t.port, { path: '/api/board', headers: { 'x-team-view': VIEW } });
    assert.equal(after.code, 200, 'the board no longer answers /api/board');
    assert.equal(Array.isArray(JSON.parse(after.body).members), true);
    for (const tok of tokens) assert.equal((after.body + JSON.stringify(after.headers)).includes(tok), false);
    assert.deepEqual(protoState(), before);
    assert.equal(({}).polluted, undefined);
    assert.equal(failures.length, 0, `seed ${SEED + 1}:\n` + failures.slice(0, 12).join('\n'));
  } finally { t.stop(); }
});

/* ---------- 3. abuse ---------- */
test('a replayed post is refused; a post three minutes off is refused', async () => {
  const t = await startBoard();
  try {
    const ts = Date.now(), buf = Buffer.from(JSON.stringify(snap('alex', ts)));
    const h = { ...signed(t.key('alex'), buf, ts), 'content-length': buf.length };
    assert.equal((await httpReq(t.port, { method: 'POST', path: '/api/publish', headers: h, body: buf })).code, 204);
    assert.equal((await httpReq(t.port, { method: 'POST', path: '/api/publish', headers: h, body: buf })).code, 401, 'replay');
    for (const off of [-180e3, 180e3]) {
      const b2 = Buffer.from(JSON.stringify(snap('alex', ts + 5)));
      const r = await httpReq(t.port, { method: 'POST', path: '/api/publish', headers: { ...signed(t.key('alex'), b2, Date.now() + off), 'content-length': b2.length }, body: b2 });
      assert.equal(r.code, 401, 'timestamp off by ' + off);
    }
  } finally { t.stop(); }
});

test('200 bad signatures from one IP hit 429, and a correctly signed post from that IP still gets 204', async () => {
  const t = await startBoard();
  try {
    const body = Buffer.from(JSON.stringify(snap('alex', Date.now()))), codes = {};
    for (let i = 0; i < 200; i += 20) {
      const batch = await Promise.all(Array.from({ length: 20 }, () => httpReq(t.port, { method: 'POST', path: '/api/publish', body,
        headers: { 'x-team-ts': String(Date.now()), 'x-team-sig': crypto.randomBytes(32).toString('hex'), 'content-length': body.length } })));
      for (const b of batch) codes[b.code] = (codes[b.code] || 0) + 1;
    }
    assert.ok(codes[429] > 100, 'rate limit never engaged: ' + JSON.stringify(codes));
    assert.deepEqual(Object.keys(codes).sort(), ['401', '429']);
    const ts = Date.now(), good = Buffer.from(JSON.stringify(snap('alex', ts)));
    const r = await httpReq(t.port, { method: 'POST', path: '/api/publish', body: good, headers: { ...signed(t.key('alex'), good, ts), 'content-length': good.length } });
    assert.equal(r.code, 204, 'a verified post was refused because of the IP\'s earlier failures');
  } finally { t.stop(); }
});

/* ---------- 4. the local cockpit ---------- */
test(`local cockpit /api/event: 500 seeded random events with the right token (seed ${SEED})`, async () => {
  const dir = tmp(), r = mulberry32(SEED + 2);
  const port = await new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^COCKPIT_|^NODE_OPTIONS$/.test(k)) delete env[k];
  Object.assign(env, { COCKPIT_PORT: String(port), COCKPIT_DIR: dir, COCKPIT_NO_BROWSER: '1' });
  const logFd = fs.openSync(path.join(dir, 'server.log'), 'a');
  const child = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', logFd, logFd] });
  const before = protoState(), failures = [];
  try {
    const tokenFile = path.join(dir, 'token');
    for (let i = 0; i < 160 && !fs.existsSync(tokenFile); i++) await sleep(50);
    const token = fs.readFileSync(tokenFile, 'utf8');
    assert.ok(token.length > 0, 'the cockpit never wrote its token');
    const KINDS = ['session_start', 'prompt', 'tool_start', 'tool', 'agent_launch', 'task_create', 'task_update', 'todo_write', 'agent_result', 'agent_start', 'agent_stop', 'usage', 'prior'];
    const SIDS = ['s1', 's2', 's3', '', '../../x', '..\\..\\x', 'a/b', 'con', 'nul', 'aux.log', nastyStr(r), '__proto__', 'constructor', 'x'.repeat(5000)];
    const genEvent = () => {
      const c = ri(r, 10);
      if (c === 0) return JSON.stringify(randJson(r));
      if (c === 1) { const s = JSON.stringify({ sid: 's1', kind: 'tool', name: 'Read', t: Date.now() }); return s.slice(0, ri(r, s.length)); }
      if (c === 2) return '{"sid":"s1","kind":"prompt","__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"text":"x"}';
      if (c === 3) return '['.repeat(1000 + ri(r, 100000));
      const ev = { sid: pick(r, SIDS), kind: pick(r, KINDS), t: pick(r, [Date.now(), 0, -1, 1e16, 'x', null, Date.now() + ri(r, 1e6)]) };
      for (let i = 0, n = ri(r, 7); i < n; i++) defineOwn(ev, r() < 0.15 ? pick(r, PROTO) : pick(r, ['id', 'subject', 'status', 'owner', 'name', 'text', 'todos', 'deps', 'agent', 'agent_id', 'agent_type', 'desc', 'cost', 'tokens', 'mission', 'durations', 'cwd', 'branch', nastyStr(r)]), randJson(r, 1));
      return JSON.stringify(ev);
    };
    for (let i = 0; i < 500; i++) {
      const body = genEvent();
      let res;
      try { res = await httpReq(port, { method: 'POST', path: '/api/event', body, headers: { 'x-cockpit': token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }); }
      catch (e) { failures.push(`#${i}: request failed (${e.code}) input ${excerpt(Buffer.from(body))}`); if (child.exitCode !== null) break; continue; }
      if (res.code >= 500) failures.push(`#${i}: status ${res.code} input ${excerpt(Buffer.from(body))}`);
      if (res.body.includes(token)) failures.push(`#${i}: the cockpit token is in a response`);
    }
    assert.equal(child.exitCode, null, 'the cockpit process exited');
    const list = await httpReq(port, { path: '/api/sessions', headers: { 'x-cockpit': token } });
    assert.equal(list.code, 200);
    assert.ok(Array.isArray(JSON.parse(list.body)));
    assert.deepEqual(protoState(), before);
    assert.equal(failures.length, 0, `seed ${SEED + 2}:\n` + failures.slice(0, 12).join('\n'));
  } finally {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    fs.closeSync(logFd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phone alerts: only the sending key, from our own page, gets to /api/push, and only a push service we know is saved', async () => {
  const dir = tmp(), port = require('./fixtures/port.js')(), end = require('./fixtures/end.js');
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, COCKPIT_PORT: String(port), COCKPIT_DIR: dir, COCKPIT_NO_BROWSER: '1' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 160 && !fs.existsSync(path.join(dir, 'token')); i++) await sleep(50);
    const token = fs.readFileSync(path.join(dir, 'token'), 'utf8'), page = hex(token, 'page'), send = hex(token, 'send');
    const call = (method, headers, body = '', p = '/api/push') => httpReq(port, { method, path: p, body, headers: { ...headers, 'content-length': Buffer.byteLength(body) } });
    for (const method of ['GET', 'POST']) {
      for (const [what, h] of Object.entries({ 'no key': {}, 'the page key': { 'x-cockpit': page }, 'the page key as the sending key': { 'x-cockpit-send': page }, 'the token': { 'x-cockpit': token },
        'the token as the sending key': { 'x-cockpit-send': token }, 'a foreign origin': { 'x-cockpit-send': send, origin: 'https://evil.example' }, 'a null origin': { 'x-cockpit-send': send, origin: 'null' } })) {
        const r = await call(method, h, method === 'POST' ? '{"action":"removeAll"}' : '');
        assert.equal(r.code, 403, method + ' with ' + what);
        assert.equal(r.body, '{"ok":false}');
      }
      for (const k of [page, send]) assert.equal((await call(method, {}, '', '/api/push?k=' + k)).code, 403, method + ' with a key in the address');
    }
    assert.equal(fs.existsSync(path.join(dir, 'push.json')), false, 'a refused request makes no file');
    const ok = { 'x-cockpit-send': send, origin: 'http://127.0.0.1:' + port };
    assert.equal((await call('GET', ok)).code, 200);
    const ecdh = crypto.createECDH('prime256v1'), keys = { p256dh: ecdh.generateKeys('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
    for (const endpoint of ['http://127.0.0.1:' + port + '/api/shutdown', 'https://169.254.169.254/', 'https://web.push.apple.com.evil.example/x', 'https://web.push.apple.com:8443/x', 'file:///etc/passwd']) {
      const r = await call('POST', ok, JSON.stringify({ action: 'add', subscription: { endpoint, keys } }));
      assert.equal(r.code, 400, endpoint);
      assert.equal(JSON.parse(r.body).ok, false);
    }
    await assert.rejects(call('POST', ok, JSON.stringify({ action: 'add', pad: 'x'.repeat(300 * 1024) })), 'a body over the limit is cut off');
    const now = (await call('GET', ok)).body;
    assert.equal(JSON.parse(now).devices, 0);
    assert.ok(!now.includes(JSON.parse(fs.readFileSync(path.join(dir, 'push.json'), 'utf8')).key), 'the private key stays here');
  } finally { await end(child, dir); }
});

test('review: SECURITY.md no longer names the removed budget route (#72)', () => {
  const fs = require('fs'), path = require('path');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'SECURITY.md'), 'utf8');
  assert.doesNotMatch(doc, /budget/i);
});
