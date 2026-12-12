'use strict';
// The team board page (v1.7.0, Task 9): pure renderers, the share-link flow, and the CSP-safe shell.
process.env.TZ = 'UTC';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WEB = path.join(__dirname, '..', 'mission-cockpit', 'web');
const Page = require(path.join(WEB, 'board-page.js'));
const Core = require(path.join(WEB, 'core.js'));

const B = 1e6; // the board clock in these tests
function mission(o) { return Object.assign({ n: 1, label: 'Build the thing', started: B - 600e3, done: null, eta: B + 300e3, counts: { tasks: 8, done: 3, run: 2, blocked: 1, stalled: 0 }, tokens: null, cost: null }, o || {}); }
function sess(o) { return Object.assign({ id: 's1', project: 'github.com/acme/widgets', projectName: 'widgets', branch: 'feat/login', branchHash: 'aaaa1111aaaa1111', status: 'active', last: B - 5e3, missions: [mission()] }, o || {}); }
function mem(name, sessions, o) { return Object.assign({ member: name, version: '1.7.0', last: B - 5e3, age: 5e3, stale: false, sessions: sessions }, o || {}); }
function board(members) { return { t: B, rev: 1, members: members }; }
const count = (s, re) => (s.match(re) || []).length;

test('projects first: one card per project id', () => {
  const html = Page.renderBoard(board([
    mem('ann', [sess()]), mem('bob', [sess({ branch: 'other', branchHash: 'bbbb2222bbbb2222' })]),
    mem('cy', [sess({ project: 'github.com/acme/api', projectName: 'api' })]),
    mem('dee', [sess({ project: null, projectName: null, branch: undefined, branchHash: null })]),
  ]), { now: B });
  assert.equal(count(html, /class="card"/g), 3);
  assert.match(html, /widgets/); assert.match(html, /api/); assert.match(html, /No project/);
  assert.equal(count(html, /data-member="ann"/g), 1);
  assert.match(html, /Build the thing/);
  assert.match(html, /3\/8/);
});

test('amber callout for 2+ active members on one project', () => {
  const html = Page.renderBoard(board([
    mem('ann', [sess()]), mem('bob', [sess({ status: 'waiting', branch: 'x', branchHash: 'bbbb2222bbbb2222' })]),
  ]), { now: B });
  assert.match(html, /class="callout amber"[^>]*>[^<]*2 people on this project/);
  assert.doesNotMatch(html, /callout red/);
  const one = Page.renderBoard(board([mem('ann', [sess()]), mem('bob', [sess({ status: 'idle', branchHash: 'bbbb2222bbbb2222' })])]), { now: B });
  assert.doesNotMatch(one, /callout/);
});

test('red callout names people and branch on the same branchHash', () => {
  const html = Page.renderBoard(board([mem('ann', [sess()]), mem('bob', [sess()]), mem('cy', [sess({ branchHash: 'cccc3333cccc3333', branch: 'zzz' })])]), { now: B });
  assert.match(html, /class="callout red"[^>]*>[^<]*Same branch: ann, bob on feat\/login/);
  assert.equal(count(html, /callout red/g), 1);
});

test('same branch without labels: still red, no branch name in the output', () => {
  const nb = { branch: undefined };
  const html = Page.renderBoard(board([mem('ann', [sess(nb)]), mem('bob', [sess(nb)])]), { now: B });
  assert.match(html, /callout red[^>]*>[^<]*Same branch: ann, bob on the same branch/);
  assert.doesNotMatch(html, /feat\/login/);
});

test('local: ids never red; amber says same folder name', () => {
  const l = { project: 'local:widgets', projectName: 'widgets' };
  const html = Page.renderBoard(board([mem('ann', [sess(l)]), mem('bob', [sess(l)])]), { now: B });
  assert.doesNotMatch(html, /callout red/);
  assert.match(html, /callout amber[^>]*>[^<]*same folder name, no shared remote/);
});

test("stale members don't count", () => {
  const stale = { stale: true, age: 25 * 60e3 };
  const html = Page.renderBoard(board([mem('ann', [sess()]), mem('bob', [sess()], stale)]), { now: B });
  assert.doesNotMatch(html, /callout/);
  assert.match(html, /class="member stale"/);
  assert.match(html, /last seen 25 min ago/);
});

test('groupProjects uses a Map and keeps no-project sessions apart', () => {
  const g = Page.groupProjects(board([mem('ann', [sess()]), mem('__proto__', [sess({ project: '__proto__', projectName: 'p' })]), mem('x', [sess({ project: null })])]));
  assert.ok(Array.isArray(g));
  assert.equal(g.length, 3);
});

const EVIL = ['"><script>alert(1)</script>', "' onload=x", '</text><script>', 'javascript:alert(1)', 'a`b'];
function evilSnapshot(e) {
  const ses = sess({ project: e, projectName: e, branch: e, missions: [Object.assign(mission({ label: e }), {
    tasks: [{ n: '1', subject: e, status: 'in_progress', started: B - 300e3, done: null, deps: [], agent: 'a1', stalled: false },
      { n: '2', subject: e, status: 'pending', started: null, done: null, deps: ['1'], agent: null, stalled: false }],
    agents: [{ id: 'a1', type: e, status: 'running' }] })] });
  return { v: 1, member: e, version: e, t: B, sessions: [ses], age: 0 };
}
function assertClean(html, what) {
  assert.doesNotMatch(html, /<script/i, what);
  const bare = html.replace(/"[^"]*"/g, '""'); // quoted attribute values are inert; what is left must hold no handler
  assert.doesNotMatch(bare, /<[^>]*\son[a-z]+=/i, what + ' event handler attribute');
  assert.doesNotMatch(html, /\b(href|src|action|formaction|xlink:href)\s*=\s*["']?\s*javascript:/i, what + ' javascript: url attribute');
  assert.doesNotMatch(html, /`/, what + ' raw backtick');
  assert.doesNotMatch(html, /"><script|' onload=x|<\/text><script/, what + ' raw payload');
}
for (const e of EVIL) {
  test('XSS: board output stays inert for ' + JSON.stringify(e), () => {
    const m = mem(e, [sess({ project: e, projectName: e, branch: e, missions: [mission({ label: e })] })]);
    const m2 = mem(e + '2', [sess({ project: e, projectName: e, branch: e, missions: [mission({ label: e })] })]);
    assertClean(Page.renderBoard(board([m, m2]), { now: B }), 'board');
  });
  test('XSS: member panel stays inert for ' + JSON.stringify(e), () => {
    const snap = evilSnapshot(e);
    assertClean(Page.renderMember(snap, { width: 900, theme: 'dark', now: B }), 'tasks');
    assertClean(Page.renderMember(snap, { width: 900, theme: 'light', view: 'agents', now: B }), 'agents');
  });
}

test('renderMember draws the flight plan and a toggle', () => {
  const html = Page.renderMember(evilSnapshot('ann'), { width: 900, theme: 'dark' });
  assert.match(html, /<svg[^>]*viewBox="0 0 \d+ \d+"/);
  assert.match(html, /data-view="tasks"/); assert.match(html, /data-view="agents"/);
  const none = Page.renderMember({ v: 1, member: 'ann', version: '1', t: B, age: 0, sessions: [] }, { width: 900 });
  assert.match(none, /No sessions/);
});

// ---- share-link flow with injected environment ----
function makeEnv(hash, replies) {
  const els = new Map();
  const el = (id) => { if (!els.has(id)) els.set(id, { id, innerHTML: '', textContent: '', hidden: false, clientWidth: 900, addEventListener() {}, setAttribute() {} }); return els.get(id); };
  const mk = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
  const env = {
    doc: { getElementById: el, hidden: false, documentElement: { setAttribute() {} }, addEventListener() {} },
    location: { hash: hash, pathname: '/', search: '' },
    history: { calls: [], replaceState(s, t, url) { this.calls.push(url); env.location.hash = ''; } },
    sessionStorage: mk(), localStorage: mk(),
    setInterval: () => 1, clearInterval() {},
    now: () => B,
    requests: [],
    fetch: async (url, init) => {
      env.requests.push({ url: String(url), init: init || {} });
      const r = replies.shift() || { status: 200, body: board([]) };
      return { status: r.status, headers: { get: (h) => (h.toLowerCase() === 'etag' ? r.etag || null : null) }, json: async () => r.body };
    },
    el,
  };
  return env;
}
const TOKEN = 'abcDEF123456tokenXYZ';

test('share link: the fragment token is stored and the fragment cleared', async () => {
  const env = makeEnv('#k=' + TOKEN, [{ status: 200, body: board([mem('ann', [sess()])]) }]);
  await Page.start(env).first;
  assert.equal(env.sessionStorage.getItem('cockpit-board-token'), TOKEN);
  assert.equal(env.localStorage.getItem('cockpit-board-token'), null);
  assert.equal(env.history.calls.length, 1);
  assert.equal(env.location.hash, '');
  assert.ok(!env.history.calls[0].includes(TOKEN));
  assert.equal(env.requests[0].url, '/api/board');
  assert.equal(env.requests[0].init.headers['x-team-view'], TOKEN);
  assert.match(env.el('app').innerHTML, /class="card"/);
});

test('a 401 shows the paste screen and forgets the token', async () => {
  const env = makeEnv('#k=' + TOKEN, [{ status: 401, body: {} }]);
  await Page.start(env).first;
  assert.match(env.el('app').innerHTML, /type="password"/);
  assert.equal(env.sessionStorage.getItem('cockpit-board-token'), null);
});

test('no token at all shows the paste screen with no request', async () => {
  const env = makeEnv('', []);
  await Page.start(env).first;
  assert.match(env.el('app').innerHTML, /type="password"/);
  assert.equal(env.requests.length, 0);
});

test('no request URL ever contains the token; the member fetch sends it as a header', async () => {
  const env = makeEnv('#k=' + TOKEN, [{ status: 200, etag: '"1"', body: board([mem('a b/c', [sess()])]) }, { status: 304 }, { status: 200, body: evilSnapshot('ann') }]);
  const app = Page.start(env);
  await app.first;
  await app.poll();
  assert.equal(env.requests[1].init.headers['if-none-match'], '"1"');
  await app.open('a b/c');
  assert.equal(env.requests[2].url, '/api/member/' + encodeURIComponent('a b/c'));
  for (const r of env.requests) {
    assert.ok(!r.url.includes(TOKEN), r.url);
    assert.equal(r.init.headers['x-team-view'], TOKEN);
  }
});

test('demo mode makes no request and offers a drill-down on sample data', async () => {
  const env = makeEnv('#demo', []);
  const app = Page.start(env);
  await app.first;
  assert.equal(env.requests.length, 0);
  assert.match(env.el('app').innerHTML, /callout red/);
  assert.match(env.el('app').innerHTML, /class="member stale"/);
  await app.open('alice');
  assert.match(env.el('panel').innerHTML, /<svg/);
  assert.equal(env.requests.length, 0);
});

test('demo data draws through Core.fromSnapshot', () => {
  const d = Page.demoData(B);
  for (const s of d.snaps.values()) {
    const st = Core.fromSnapshot(s.sessions[0]);
    assert.ok(Object.keys(st.tasks).length > 0);
  }
});

// ---- static shell ----
const html = fs.readFileSync(path.join(WEB, 'board.html'), 'utf8');
const css = fs.readFileSync(path.join(WEB, 'board.css'), 'utf8');
test('board.html: no inline script body, no style attribute, no inline style element, local assets only', () => {
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) { assert.match(m[1], /\bsrc="[a-z.-]+\.js"/); assert.equal(m[2].trim(), ''); }
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /<style/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /https?:\/\//);
  for (const f of ['board.css', 'core.js', 'gantt.js', 'board-page.js']) assert.ok(html.includes('"' + f + '"'), f);
});
test('board.css: no font-size below 11px, no remote urls', () => {
  const sizes = [...css.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => parseFloat(m[1]));
  assert.ok(sizes.length > 0);
  for (const s of sizes) assert.ok(s >= 11, 'font-size ' + s);
  assert.doesNotMatch(css, /url\(\s*["']?https?:/i);
  assert.doesNotMatch(css, /@import/);
  assert.match(css, /prefers-color-scheme/);
});
test('board-page.js never reads or writes the token outside the header and storage', () => {
  const src = fs.readFileSync(path.join(WEB, 'board-page.js'), 'utf8');
  assert.doesNotMatch(src, /\?k=|\?view=|[^-]token=/);
  assert.doesNotMatch(src, /console\.(log|info|warn|error)/);
});

// ---- GitHub Pages copy never remembers tokens (#47) ----
test('isPages matches only github.io hosts', () => {
  assert.equal(Page.isPages('x.github.io'), true);
  assert.equal(Page.isPages('X.GitHub.IO'), true);
  assert.equal(Page.isPages('board.example.com'), false);
  assert.equal(Page.isPages(undefined), false);
});

test('on Pages a saved localStorage token is ignored, nothing is remembered, no Remember box', async () => {
  const env = makeEnv('', []);
  env.location.hostname = 'x.github.io';
  env.localStorage.setItem('cockpit-board-token', TOKEN);
  const writes = [];
  const set = env.localStorage.setItem; env.localStorage.setItem = (k, v) => { writes.push(k); set(k, v); };
  await Page.start(env).first;
  assert.equal(env.requests.length, 0);
  assert.match(env.el('app').innerHTML, /type="password"/);
  assert.ok(!/id="rem"/.test(env.el('app').innerHTML));
  assert.ok(!writes.includes('cockpit-board-token'));
  assert.equal(env.localStorage.getItem('cockpit-board-token'), null);
});

test('on Pages a pasted link still works for the tab but is not written to localStorage', async () => {
  const env = makeEnv('', [{ status: 200, body: board([]) }]);
  env.location.hostname = 'x.github.io';
  let submit;
  env.doc.getElementById = ((orig) => (id) => { const e = orig(id); if (id === 'app') e.addEventListener = (t, f) => { if (t === 'submit') submit = f; }; return e; })(env.doc.getElementById);
  env.el('tok').value = TOKEN;
  Page.start(env);
  submit({ target: { id: 'paste' }, preventDefault() {} });
  assert.equal(env.sessionStorage.getItem('cockpit-board-token'), TOKEN);
  assert.equal(env.localStorage.getItem('cockpit-board-token'), null);
});

test('off Pages the Remember box is there', async () => {
  const env = makeEnv('', []);
  env.location.hostname = 'board.example.com';
  await Page.start(env).first;
  assert.match(env.el('app').innerHTML, /id="rem"/);
});
