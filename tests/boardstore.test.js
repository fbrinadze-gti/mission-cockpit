'use strict';
// The team board's in-memory store (v1.7.0): signed posts with per-member keys, a validator that
// rebuilds every snapshot, and summary responses with ETag (architecture S7, S8, S9, A9).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createStore } = require('../mission-cockpit/scripts/board.js');

const MASTER = 'm'.repeat(64), VIEW = 'v'.repeat(64);
const hex = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function mk(now = { t: 2e12 }) {
  const S = createStore({ secrets: { master: MASTER, view: VIEW, members: new Set(['alex', 'sam']) }, now: () => now.t });
  return { S, now };
}
function snap(member, t, extra = {}) {
  return { v: 1, member, version: '1.7.0', t, sessions: [{ id: 'r-abc123', project: 'github.com/acme/portal', projectName: 'portal', branch: 'feat/x', branchHash: '0123456789abcdef',
    status: 'active', last: t, missions: [{ n: 1, label: 'Mission 1', started: t - 1000, done: null, eta: t + 5000,
      counts: { tasks: 2, done: 1, run: 1, blocked: 0, stalled: 0 }, tokens: 100, cost: 0.1,
      tasks: [{ n: '1', subject: 'Map it', status: 'completed', started: t - 900, done: t - 500, deps: [], agent: null, stalled: false },
        { n: '2', subject: 'Build it', status: 'in_progress', started: t - 400, done: null, deps: ['1'], agent: 'a1', stalled: false }],
      agents: [{ id: 'a1', type: 'Explore', status: 'running' }] }] }], ...extra };
}
function sign(S, member, body, ts, key) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const k = key || S.memberKey(member);
  return { raw, headers: { 'x-team-ts': String(ts), 'x-team-sig': hex(k, 'cockpit-team-v1\nPOST /api/publish\n' + ts + '\n' + sha(raw)), 'content-type': 'application/json' } };
}
function post(S, member, body, opts = {}) {
  const ts = opts.ts != null ? opts.ts : S.__now();
  const { raw, headers } = sign(S, member, body, ts, opts.key);
  return S.publish('POST', '/api/publish', { ...headers, ...(opts.headers || {}) }, opts.raw != null ? opts.raw : raw);
}
const view = { 'x-team-view': VIEW };

test('memberKey is HMAC(master, "member\\n" + name)', () => {
  const { S } = mk();
  assert.equal(S.memberKey('alex'), hex(MASTER, 'member\nalex'));
});

test('signature matrix', () => {
  const { S, now } = mk();
  const t = now.t;
  assert.equal(post(S, 'alex', snap('alex', t)).code, 204);
  const cases = [
    ['missing ts', { headers: { 'x-team-ts': undefined } }],
    ['malformed ts', { headers: { 'x-team-ts': '12' } }],
    ['malformed sig', { headers: { 'x-team-sig': 'zz' } }],
    ['wrong key', { key: 'nope' }],
    ['the view token as a key', { key: VIEW }],
    ["another member's key", { key: S.memberKey('sam') }],
  ];
  for (const [name, o] of cases) assert.equal(post(S, 'alex', snap('alex', t + 1), o).code, 401, name);
  // a body changed after signing
  const { headers } = sign(S, 'alex', snap('alex', t + 2), t);
  assert.equal(S.publish('POST', '/api/publish', headers, JSON.stringify(snap('alex', t + 3))).code, 401);
  // a member not on the list, even with the right derivation
  assert.equal(post(S, 'eve', snap('eve', t + 4), { key: hex(MASTER, 'member\neve') }).code, 401);
  // clock: only after a valid signature does the board say it was the clock
  const skew = post(S, 'alex', snap('alex', t + 5), { ts: t - 121e3 });
  assert.equal(skew.code, 401); assert.equal(skew.headers['x-team-error'], 'clock');
  assert.equal(post(S, 'alex', snap('alex', t + 6), { ts: t - 121e3, key: 'bad' }).headers['x-team-error'], undefined);
  // replay
  const body = snap('alex', t + 7), signed = sign(S, 'alex', body, t);
  assert.equal(S.publish('POST', '/api/publish', signed.headers, signed.raw).code, 204);
  assert.equal(S.publish('POST', '/api/publish', signed.headers, signed.raw).code, 401);
  // non-monotonic t
  assert.equal(post(S, 'alex', snap('alex', t + 1)).code, 409);
});

test('replay cache full: 429, nothing evicted', () => {
  const { S, now } = mk();
  S.__fillReplay(10000);
  assert.equal(post(S, 'alex', snap('alex', now.t)).code, 429);
});

test('view checks', () => {
  const { S, now } = mk();
  post(S, 'alex', snap('alex', now.t));
  assert.equal(S.board({}).code, 401);
  assert.equal(S.board({ 'x-team-view': S.memberKey('alex') }).code, 401);
  assert.equal(S.board({ 'x-team-view': 'v' }).code, 401);
  assert.equal(S.board({ 'x-team-view': ['a', 'b'] }).code, 401);
  assert.equal(S.board(view).code, 200);
  assert.equal(S.member({}, 'alex').code, 401);
});

test('validation: hostile bodies get 4xx and never echo the input', () => {
  const { S, now } = mk();
  let t = now.t;
  const bad = [
    snap('alex', ++t, { v: 2 }),
    snap('__proto__', ++t),
    snap('alex', ++t, { sessions: [{ ...snap('alex', t).sessions[0], id: '__proto__' }] }),
    snap('alex', ++t, { sessions: [{ ...snap('alex', t).sessions[0], id: 'constructor' }] }),
    snap('alex', ++t, { sessions: [{ ...snap('alex', t).sessions[0], status: 'hacked' }] }),
    snap('alex', ++t, { t: 'soon' }),
    snap('alex', ++t, { t: NaN }),
    snap('alex', ++t, { t: -5 }),
    snap('alex', ++t, { sessions: 'x' }),
    snap('alex', ++t, { sessions: new Array(21).fill(snap('alex', t).sessions[0]) }),
  ];
  // built as text: JSON.stringify itself overflows the stack on an object this deep
  const deep = JSON.stringify(snap('alex', ++t)).replace('"status":"active"', '"x":' + '{"x":'.repeat(10000) + '1' + '}'.repeat(10000) + ',"status":"active"');
  const many = snap('alex', ++t); many.sessions[0].missions[0].tasks = new Array(201).fill(many.sessions[0].missions[0].tasks[0]);
  const deps = snap('alex', ++t); deps.sessions[0].missions[0].tasks[0].deps = new Array(100000).fill('1');
  // JSON.stringify turns Infinity into null (a valid "no usage"), so write the overflow literally
  const tok = JSON.stringify(snap('alex', ++t)).replace('"tokens":100', '"tokens":1e999');
  const enumA = snap('alex', ++t); enumA.sessions[0].missions[0].agents[0].status = 'rogue';
  for (const b of [...bad, deep, many, deps, tok, enumA]) {
    const r = post(S, 'alex', b);
    assert.ok(r.code >= 400 && r.code < 500, JSON.stringify(r.code));
    assert.equal(JSON.stringify(r).includes('hacked') || JSON.stringify(r).includes('rogue'), false);
  }
  assert.equal(post(S, 'alex', '{', { raw: '{' }).code, 400);
  // bidi and control characters are stripped, numbers as strings refused
  const bidi = snap('alex', ++t); bidi.sessions[0].missions[0].tasks[0].subject = 'Fix\u202e\u0000 it';
  assert.equal(post(S, 'alex', bidi).code, 204);
  assert.equal(JSON.parse(S.member(view, 'alex').body).sessions[0].missions[0].tasks[0].subject, 'Fix it');
  const strNum = snap('alex', ++t); strNum.sessions[0].missions[0].started = '5';
  assert.equal(post(S, 'alex', strNum).code, 400);
});

test('members: grey at 120 s, gone at 24 h on the board clock; remove revokes; the 51st is refused', () => {
  const { S, now } = mk();
  post(S, 'alex', snap('alex', now.t));
  now.t += 121e3;
  let b = JSON.parse(S.board(view).body);
  assert.equal(b.members[0].stale, true);
  assert.equal(b.members[0].age, 121e3);
  now.t += 864e5;
  assert.deepEqual(JSON.parse(S.board(view).body).members, []);
  S.reload({ master: MASTER, view: VIEW, members: new Set(['sam']) });
  assert.equal(post(S, 'alex', snap('alex', now.t)).code, 401);
  const names = new Set(Array.from({ length: 51 }, (_, i) => 'm' + i));
  S.reload({ master: MASTER, view: VIEW, members: names });
  for (let i = 0; i < 50; i++) assert.equal(post(S, 'm' + i, snap('m' + i, now.t)).code, 204);
  assert.equal(post(S, 'm50', snap('m50', now.t)).code, 503);
  assert.equal(JSON.parse(S.board(view).body).members.length, 50);
});

test('board responses: summaries, ETag and 304, member() has the full snapshot', () => {
  const { S, now } = mk();
  post(S, 'alex', snap('alex', now.t));
  const r = S.board(view);
  const b = JSON.parse(r.body);
  assert.equal(r.headers['cache-control'], 'no-store');
  const m = b.members[0];
  assert.deepEqual(Object.keys(m).sort(), ['age', 'last', 'member', 'sessions', 'stale', 'version']);
  assert.equal(m.sessions[0].missions[0].tasks, undefined, 'summaries only');
  assert.deepEqual(m.sessions[0].missions[0].counts, { tasks: 2, done: 1, run: 1, blocked: 0, stalled: 0 });
  assert.equal(S.board({ ...view, 'if-none-match': r.headers.etag }).code, 304);
  now.t += 1000;
  post(S, 'sam', snap('sam', now.t));
  assert.equal(S.board({ ...view, 'if-none-match': r.headers.etag }).code, 200);
  const full = S.member(view, 'alex');
  assert.equal(full.code, 200);
  assert.equal(JSON.parse(full.body).sessions[0].missions[0].tasks.length, 2);
  assert.equal(typeof JSON.parse(full.body).age, 'number');
  assert.equal(S.member(view, 'nobody').code, 404);
  assert.equal(S.member(view, '__proto__').code, 404);
});

test('a session waiting on the operator is accepted (Core reports waiting)', () => {
  const { S, now } = mk();
  const b = snap('alex', now.t); b.sessions[0].status = 'waiting';
  assert.equal(post(S, 'alex', b).code, 204);
  assert.equal(JSON.parse(S.board(view).body).members[0].sessions[0].status, 'waiting');
});
