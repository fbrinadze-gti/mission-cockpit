'use strict';
// Plan versions (v1.13.0): storing, rendering, diffing, matching, and serving them to the sending key only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-plans-'));
const PORT = 48000 + Math.floor(Math.random() * 900);
process.env.COCKPIT_DIR = DIR; // before config.js is first required
process.env.COCKPIT_PORT = String(PORT);

const cfg = require('../mission-cockpit/scripts/config');
const plans = require('../mission-cockpit/scripts/plans');
const Core = require('../mission-cockpit/web/core.js');
const History = require('../mission-cockpit/scripts/history');
const Sessions = require('../mission-cockpit/scripts/sessions');
const Plan = require('../mission-cockpit/web/plan.js');

// Every tag render() may write; anything else in the output came from the plan.
const OWN = /<\/?(?:p|h[1-6]|ul|li|table|thead|tbody|tr|th|td|pre|code|blockquote|strong|em)>|<ol(?: start="\d+")?>|<\/ol>|<hr>|<a href="https?:\/\/[^"<>]*" target="_blank" rel="noopener noreferrer">|<\/a>/gi;

test('raw HTML, javascript: links and images in a plan are shown as text', () => {
  const hostile = ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '[go](javascript:alert)', '[go](JavaScript:alert)',
    '[go](data:text/html,x)', '[go](//evil.example)', '![pic](https://evil.example/a.png)', '![<b>](x)', '[a](https://e.example/"onmouseover="x)',
    '# <iframe>', '- <svg onload=x>', '| <a> |\n|---|\n| <b> |', '```"><script>\n</pre><script>\n```', '> <form>', '`<u>`', '**<i>**', '1. <x>'];
  for (const md of hostile) {
    const html = Plan.render(md);
    assert.ok(!html.replace(OWN, '').includes('<'), md + ' -> ' + html);
    assert.ok(!/<img|href="(?!https?:)/i.test(html), md + ' -> ' + html);
  }
  assert.match(Plan.render('[go](javascript:alert)'), /\[go\]\(javascript:alert\)/);
  assert.match(Plan.render('![pic](https://e.example/a.png)'), /^<p>!\[pic\]\(https:\/\/e\.example\/a\.png\)<\/p>$/);
  assert.equal(Plan.render('[docs](https://e.example/a?b=1&c=2)'),
    '<p><a href="https://e.example/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs</a></p>');
});

test('headings, lists, tables and code blocks render', () => {
  const html = Plan.render('# Title ##\n\nSome **bold**, *soft* and `a*b*c`\nmore.\n\n- one\n- two\n  1. nested\n\n3) three\n\n| A | B |\n|---|:-:|\n| 1 | x\\|y | extra |\n\n```js\nif (a < b) {}\n\n# not a heading\n```\n---\n> quoted');
  assert.equal(html, '<h1>Title</h1><p>Some <strong>bold</strong>, <em>soft</em> and <code>a*b*c</code>\nmore.</p>' +
    '<ul><li>one</li><li>two<ol><li>nested</li></ol></li></ul><ol start="3"><li>three</li></ol>' +
    '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>x|y</td><td>extra</td></tr></tbody></table>' +
    '<pre><code>if (a &lt; b) {}\n\n# not a heading</code></pre><hr><blockquote><p>quoted</p></blockquote>');
});

test('a hostile 256 KB plan renders, diffs, matches and is masked in under a second each', () => {
  const N = 256 * 1024, fill = s => s.repeat(Math.ceil(N / s.length)).slice(0, N);
  const hostile = ['[', '*', '**a', '`', '![', '[a](', '[a](https://', '>', '> ', '#', '# ', '#\u2028', '- ', '-\u2028 ', '|', '|\n|-|\n', '```\n', ' ', '\n', 'a\n', '- a\n', '**[', '*a*', '&']
    .map(fill).concat(['#' + fill(' ') + 'x', '- ' + fill(' ') + '\u2028', '# ' + fill('#') + 'x', ' -u ' + fill('='), 'a|b\n' + fill('-') + 'x',
      Array.from({ length: 700 }, (_, i) => ' '.repeat(i) + '- x').join('\n')]);
  const { redact } = require('../mission-cockpit/scripts/hook');
  for (const md of hostile) {
    for (const [name, run] of [['render', () => Plan.render(md)], ['diff', () => Plan.diff(md, 'x\n' + md)],
      ['match', () => Plan.match(md, [{ id: '1', subject: 'a b' }])], ['redact', () => redact(md)]]) {
      const t = Date.now();
      run();
      assert.ok(Date.now() - t < 1000, name + ' ' + JSON.stringify(md.slice(0, 20)) + ' took ' + (Date.now() - t) + ' ms');
    }
  }
});

test('a one-line change marks one line removed and one added', () => {
  const d = Plan.diff('a\nb\nc\nd\n', 'a\nb\nC\nd');
  assert.deepEqual(d.filter(x => x.op !== 'same'), [{ op: 'del', line: 'c' }, { op: 'add', line: 'C' }]);
  assert.deepEqual(d.map(x => x.line), ['a', 'b', 'c', 'C', 'd']);
  assert.deepEqual(Plan.diff('', 'a'), [{ op: 'add', line: 'a' }]);
  assert.deepEqual(Plan.diff('1\nx\n2\ny\n3', '1\n2\n3').map(x => x.op), ['same', 'del', 'same', 'del', 'same']);
});

test('two 5,000-line plans diff line by line, and past the cap the middle is replaced whole', () => {
  const a = Array.from({ length: 5000 }, (_, i) => 'line ' + i), b = a.map((l, i) => (i % 2 ? l : 'new ' + i));
  let t = Date.now();
  assert.equal(Plan.diff(a.join('\n'), b.join('\n')).filter(x => x.op === 'same').length, 2500);
  assert.ok(Date.now() - t < 3000, 'took ' + (Date.now() - t) + ' ms');
  const big = 'k\n'.repeat(20000);
  t = Date.now();
  const d = Plan.diff('s\na\n' + big + 'e', 's\nb\n' + big + 'c\ne');
  assert.equal(d[0].op, 'same');
  assert.equal(d.filter(x => x.op === 'del').length, 20001);
  assert.ok(Date.now() - t < 1000);
});

test('a step with no matching task and a task with no matching step are both listed', () => {
  const md = '# Plan\n\n### Task 1: Add the login endpoint\n\n- [ ] detail line\n\n### Task 2: Write the docs\n\n```\n### Task 9: in code\n```\n';
  const tasks = [{ id: '1', subject: 'Add login endpoint' }, { id: '2', subject: 'Tune the database' }];
  const m = Plan.match(md, tasks);
  assert.deepEqual(m.steps, [{ text: 'Task 1: Add the login endpoint', task: tasks[0] }, { text: 'Task 2: Write the docs', task: null }]);
  assert.deepEqual(m.unplanned, [tasks[1]]);
  // no step headings: numbered items, else bullets
  assert.deepEqual(Plan.match('1. **First** thing\n   - sub\n2. Second\n- aside', []).steps.map(s => s.text), ['First thing', 'Second']);
  assert.deepEqual(Plan.match('- [x] Only `bullets`', []).steps.map(s => s.text), ['Only bullets']);
  assert.equal(Plan.match('- fix', [{ id: '1', subject: 'fix the parser' }]).steps[0].task, null, 'one shared word is not a match');
});

test('the same text twice is one version', () => {
  assert.equal(plans.save('v', '# A'), 1);
  assert.equal(plans.save('v', '# A'), 1);
  assert.equal(plans.save('v', '# B'), 2);
  assert.equal(plans.save('v', '# A'), 3, 'going back is a new version');
  for (let n = 4; n <= 11; n++) plans.save('v', 'n' + n);
  assert.deepEqual(plans.list('v').map(p => p.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(plans.list('v')[1].text, '# B');
  assert.deepEqual(plans.list('nobody'), []);
});

test('a token in a plan is masked on disk', () => {
  plans.save('m', 'use ghp_abcdefghijklmnop1234 and password=hunter2');
  const text = fs.readFileSync(path.join(cfg.plansDir('m'), '1.md'), 'utf8');
  assert.ok(!/ghp_abc|hunter2/.test(text), text);
  assert.equal(plans.save('m', 'use ghp_abcdefghijklmnop1234 and password=hunter2'), 1, 'compared after masking');
});

test('a plan is capped at 256 KB without splitting a character, and its folder stays inside plans/', () => {
  plans.save('big', 'a' + '\u20ac'.repeat(100000));
  const text = plans.list('big')[0].text;
  assert.ok(Buffer.byteLength(text) <= 256 * 1024 && Buffer.byteLength(text) > 256 * 1024 - 3);
  assert.ok(!text.includes('\ufffd'));
  const root = path.join(DIR, 'plans');
  for (const id of ['..', '.', '', '../x', '..\\x', 'a.']) {
    assert.equal(path.dirname(cfg.plansDir(id)), root, JSON.stringify(id));
    assert.ok(!cfg.plansDir(id).endsWith('.'));
  }
});

test('a plan event keeps version, decision and time, and only the latest is in the state', () => {
  const S = Sessions.create({ cfg: { ...cfg, history: false }, Core, History });
  S.handle({ sid: 'e', kind: 'waiting', text: 'review', t: 1 });
  S.handle({ sid: 'e', kind: 'plan', version: 1, decision: 'shown', t: 2, text: 'SECRET PLAN' });
  const s = S.get('e');
  assert.deepEqual(s.events[1], { sid: 'e', kind: 'plan', version: 1, decision: 'shown', t: 2 });
  assert.ok(s.state.waiting, 'showing a plan does not clear waiting on you');
  S.handle({ sid: 'e', kind: 'plan', version: 2, decision: 'approved', t: 3 });
  assert.deepEqual(s.state.plan, { version: 2, decision: 'approved', t: 3 });
  assert.equal(s.state.log[s.state.log.length - 1].text, 'You approved plan version 2');
  for (const bad of [{ version: 'x', decision: 'approved' }, { version: 3, decision: '<b>' }, { version: 0, decision: 'shown' }]) {
    S.handle({ sid: 'e', kind: 'plan', t: 4, ...bad });
  }
  assert.equal(s.events.length, 3);
  fs.mkdirSync(cfg.sessionsDir, { recursive: true });
  S.flush();
});

test('plans are served only to the sending key', async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'server.js')],
    { env: { ...process.env, COCKPIT_NO_BROWSER: '1' }, stdio: 'ignore' });
  const req = (method, p, headers = {}, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); r.end(body);
  });
  try {
    let token;
    for (let i = 0; i < 50 && !token; i++) {
      try { await req('GET', '/api/health'); token = fs.readFileSync(cfg.tokenFile, 'utf8'); } catch (_) { await sleep(100); }
    }
    const send = { 'x-cockpit-send': cfg.proof(token, 'send') }, page = cfg.proof(token, 'page');
    assert.equal((await req('GET', '/api/s/served/plans', send)).status, 404, 'unknown session');
    for (const sid of ['served', 'empty']) await req('POST', '/api/event', { 'x-cockpit': token }, JSON.stringify({ sid, kind: 'session_start' }));
    plans.save('served', '# The plan');
    for (const h of [{}, { 'x-cockpit': token }, { 'x-cockpit': page }, { 'x-cockpit-send': page }, { ...send, origin: 'https://evil.example' }]) {
      const r = await req('GET', '/api/s/served/plans', h);
      assert.equal(r.status, 403);
      assert.ok(!r.body.includes('The plan'));
    }
    assert.equal((await req('GET', '/api/s/served/plans?k=' + send['x-cockpit-send'])).status, 403);
    const ok = await req('GET', '/api/s/served/plans', send);
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), [{ version: 1, text: '# The plan' }]);
    assert.deepEqual(JSON.parse((await req('GET', '/api/s/empty/plans', send)).body), []);
    assert.equal((await req('POST', '/api/s/served/plans', { ...send, 'x-cockpit': token })).status, 404);
    assert.match((await req('GET', '/plan.js')).body, /CockpitPlan/);
  } finally { server.kill(); }
});

test('an old session\'s plans are deleted with it', () => {
  plans.save('old', '# Old');
  plans.save('new', '# New');
  fs.mkdirSync(cfg.sessionsDir, { recursive: true });
  for (const id of ['old', 'new']) fs.writeFileSync(cfg.sessionFile(id), JSON.stringify({ id, events: [] }));
  const then = new Date(Date.now() - (cfg.retentionDays + 1) * 864e5);
  fs.utimesSync(cfg.sessionFile('old'), then, then);
  const S = Sessions.create({ cfg, Core, History });
  S.find('old'); S.find('new');
  assert.equal(fs.existsSync(cfg.plansDir('old')), false);
  assert.equal(plans.list('new').length, 1);
});
