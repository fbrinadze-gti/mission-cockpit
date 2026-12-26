'use strict';
// The shared Flight Plan renderer (v1.7.0) and the helpers it shares with the page.
// The golden files in fixtures/gantt were captured from the 1.6.1 page in Chrome (America/New_York),
// so times in the SVG are local to that zone.
process.env.TZ = 'America/New_York';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../mission-cockpit/web/core.js');

test('esc escapes & < > " \' and the backtick', () => {
  assert.equal(Core.esc('<a href="x" onclick=\'y\'>&`</a>'), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;&lt;/a&gt;');
  assert.equal(Core.esc(null), '');
  assert.equal(Core.esc(5), '5');
});
test('clockStr and hhmmss match the page', () => {
  assert.equal(Core.clockStr(0), 'T+00:00');
  assert.equal(Core.clockStr(65e3), 'T+01:05');
  assert.equal(Core.clockStr(3723e3), 'T+01:02:03');
  assert.equal(Core.clockStr(-5), 'T+00:00');
  assert.equal(Core.hhmmss(1108950), '19:18:28');
});

const fs = require('fs');
const path = require('path');
const GOLD = path.join(__dirname, 'fixtures', 'gantt');
const demo = require('./fixtures/v152-demo.json');
for (const f of fs.readdirSync(GOLD).filter(n => n.endsWith('.json'))) {
  test('gantt.js reproduces the 1.6.1 page byte for byte: ' + f, () => {
    const Gantt = require('../mission-cockpit/web/gantt.js');
    const g = JSON.parse(fs.readFileSync(path.join(GOLD, f), 'utf8'));
    const st = Core.createState();
    demo.events.forEach(e => Core.apply(st, e));
    const r = Gantt[g.view === 'agents' ? 'lanes' : 'tasks'](st, st.mission, { now: g.now, width: g.width, theme: g.theme });
    assert.equal(String(r.width), g.out.width);
    assert.equal(String(r.height), g.out.height);
    assert.equal(r.svg, g.out.svg);
  });
}

test('with a layout, bars sit where the page put its rows, in their state colour, with no labels of their own', () => {
  const Gantt = require('../mission-cockpit/web/gantt.js');
  const st = Core.createState();
  demo.events.forEach(e => Core.apply(st, e));
  const rows = {}, list = Core.missionTasks(st, st.mission);
  list.forEach((tk, i) => { rows[tk.key] = { y: 30 + i * 200, h: 64, cy: 62 + i * 200, tone: 'work', color: '#4fd1ff' }; });
  const r = Gantt.tasks(st, st.mission, { now: st.meta.last, width: 390, theme: 'dark', layout: { left: 0, height: 1500, rows } });
  assert.deepEqual([r.width, r.height], [390, 1500]);
  list.forEach((tk, i) => {
    const g = r.svg.slice(r.svg.indexOf('<g class="row" data-key="' + tk.key + '"')), bar = /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="16"/.exec(g);
    assert.equal(+bar[2], 54 + i * 200);
    assert.ok(+bar[1] >= 0 && +bar[1] + +bar[3] <= 390);
    assert.ok(!r.svg.includes('>' + Core.esc(tk.subject) + '<'));
  });
});

/* ---------- the window: now and what comes next (v1.14.0) ---------- */
const MIN = 60e3, HOUR = 60 * MIN, T0 = Date.UTC(2026, 11, 25, 12, 0); // 7:00 AM in New York
const Gantt = require('../mission-cockpit/web/gantt.js');

test('windowOf: looks ahead to the finish and back by the same, at least 30 minutes, never before the start', () => {
  assert.deepEqual(Gantt.windowOf(T0, T0 + 8 * HOUR, T0 + 9 * HOUR), { from: T0 + 7 * HOUR, to: T0 + 9 * HOUR });
  assert.deepEqual(Gantt.windowOf(T0, T0 + 10 * MIN, T0 + 20 * MIN), { from: T0, to: T0 + 20 * MIN });
  assert.deepEqual(Gantt.windowOf(T0, T0 + 8 * HOUR, T0 + 8 * HOUR + 5 * MIN), { from: T0 + 7.5 * HOUR, to: T0 + 8 * HOUR + 5 * MIN });
  assert.deepEqual(Gantt.windowOf(T0, T0 + 8 * HOUR, T0 + 6 * HOUR), { from: T0 + 7.5 * HOUR, to: T0 + 8 * HOUR }, 'a finish already past looks no further than now');
});

// Task 1 was over long before the window, task 2 began before it and still runs, task 3 waits for both.
function long() {
  const st = Core.createState(), at = (m, e) => Core.apply(st, { t: T0 + m * MIN, ...e });
  const up = (id, status, more) => ({ kind: 'task_update', id, status, ...more });
  at(0, { kind: 'session_start', cwd: '/code/acme', source: 'startup' });
  ['1', '2', '3'].forEach(id => at(0, { kind: 'task_create', id, subject: 'Task ' + id }));
  at(0, up('3', undefined, { addBlockedBy: ['1', '2'] }));
  at(1, up('1', 'in_progress')); at(60, up('1', 'completed'));
  at(61, up('2', 'in_progress')); at(500, { kind: 'tool', tool: 'Read' });
  const keys = Core.missionTasks(st, st.mission).map(t => t.key), rows = {};
  keys.forEach((k, i) => { rows[k] = { y: 30 + i * 64, h: 64, cy: 62 + i * 64, tone: 'work', color: '#4fd1ff' }; });
  return { st, keys, now: T0 + 480 * MIN, layout: { left: 300, height: 260, rows } };
}
const draw = (c, o) => Gantt.tasks(c.st, c.st.mission, { now: c.now, width: 1200, theme: 'dark', layout: c.layout, ...o });
const rowOf = (svg, k) => { const from = svg.indexOf('<g class="row" data-key="' + k + '"'); return svg.slice(from, svg.indexOf('</g>', from)); };
const bars = s => [...s.matchAll(/<rect x="([-\d.]+)" y="[-\d.]+" width="([-\d.]+)" height="16"/g)].map(m => [+m[1], +m[2]]);

test('with a window, a bar begun before it starts at the left edge, and one that ended before it is not drawn', () => {
  const c = long(), r = draw(c, { window: true });
  assert.ok(bars(rowOf(r.svg, c.keys[0])).length === 0, 'its row stays, its bar does not');
  const run = bars(rowOf(r.svg, c.keys[1]));
  assert.equal(run[0][0], 300);
  assert.ok(run.every(([x, w]) => x >= 300 && w >= 0));
  assert.doesNotMatch(r.svg, /(width|height)="-/);
  assert.doesNotMatch(r.svg, /x1="[-]|x2="[-]/);
  assert.ok(bars(rowOf(draw(c).svg, c.keys[0])).length > 0, 'the whole mission shows it');
});

test('with a window, no arrow comes from a task outside it, and no mark from before it', () => {
  const c = long();
  Core.apply(c.st, { t: T0 + 30 * MIN, kind: 'compact' });
  const r = draw(c, { window: true }), all = draw(c);
  assert.ok(!r.svg.includes('data-from="' + c.keys[0] + '"'));
  assert.ok(r.svg.includes('data-from="' + c.keys[1] + '"'));
  assert.ok(all.svg.includes('data-from="' + c.keys[0] + '"'));
  assert.ok(all.kinds.compact && !r.kinds.compact);
});

test('with a layout the axis reads clock times, at round ones', () => {
  const c = long(), labels = s => [...s.matchAll(/<text x="[\d.]+" y="16" fill[^>]*>([^<]*)</g)].map(m => m[1].replace(/\s/g, ' '));
  for (const o of [{}, { window: true }]) {
    const l = labels(draw(c, o).svg);
    assert.ok(l.length > 1);
    l.forEach(x => assert.match(x, /^\d{1,2}:[0-5][05]( [AP]M)?$/, x));
  }
});

test('the window needs a layout: the board draws the same with it or without', () => {
  const c = long(), o = { now: c.now, width: 1200, theme: 'dark' };
  assert.equal(Gantt.tasks(c.st, c.st.mission, { ...o, window: true }).svg, Gantt.tasks(c.st, c.st.mission, o).svg);
});

test('with a layout: one track per line, solid for what happened, pale for the forecast, and one mark for now', () => {
  const c = long(), r = draw(c, { window: true }), run = rowOf(r.svg, c.keys[1]), next = rowOf(r.svg, c.keys[2]);
  assert.equal((r.svg.match(/class="trk"/g) || []).length, 3); assert.equal((r.svg.match(/class="nowm"/g) || []).length, 3);
  assert.match(run, /class="past"/); assert.doesNotMatch(next, /class="past"/); assert.match(next, /class="next"/);
  assert.equal((r.svg.match(/>Now</g) || []).length, 1);
  c.layout.over = true;
  assert.doesNotMatch(draw(c).svg, /nowm|>Now</);
});
test('with a layout nothing leaves the chart, at 340 px and 1048 px', () => {
  for (const width of [340, 1048]) {
    const c = long(); c.layout.left = width > 700 ? 380 : 16;
    for (const [x, w] of bars(draw(c, { width }).svg)) assert.ok(x >= c.layout.left && x + w <= width - 16 + 0.1, width + ': ' + x + ' + ' + w);
  }
});

/* ---------- clock axis: every view, any length, any locale ---------- */
const axis = svg => [...svg.matchAll(/<text x="([\d.]+)" y="16" fill="#7b8a99" font-size="(\d+)">([^<]*)</g)].map(m => ({ x: +m[1], size: +m[2], s: m[3].replace(/\s/g, ' ') }));
const CLOCK = /^\d{1,2}:\d\d(:\d\d)?( [AP]M)?$/, DAY = /^[A-Z][a-z]{2} \d{1,2}$|^\d{1,2}\. [A-Z]/;
function span(hours) {
  const c = long();
  c.now = T0 + hours * HOUR;
  Core.apply(c.st, { t: c.now - MIN, kind: 'tool', tool: 'Read' });
  return c;
}
function apart(labels, what) {
  labels.slice(1).forEach((l, i) => assert.ok(l.x - labels[i].x >= labels[i].s.length * 6.6, what + ': ' + labels.map(x => x.s + '@' + Math.round(x.x))));
}
// What `new Intl.DateTimeFormat([])` gives a browser set to another locale.
function inLocale(locale, run) {
  const Real = Intl.DateTimeFormat;
  Intl.DateTimeFormat = function (_, o) { return new Real(locale, o); };
  try { return run(); } finally { Intl.DateTimeFormat = Real; }
}

const LANE = { tone: () => ['Working', 'var(--work)', 's-work'] };
test('Agents: with opts.layout the axis reads clock times at 12 px, without it it counts from the start', () => {
  const c = long(), o = { now: c.now, width: 1200, theme: 'dark' };
  const clock = axis(Gantt.lanes(c.st, c.st.mission, { ...o, layout: LANE }).svg);
  assert.ok(clock.length > 1);
  clock.forEach(l => { assert.match(l.s, CLOCK); assert.equal(l.size, 12); assert.match(l.s, /[05] [AP]M$/); });
  assert.equal(axis(Gantt.lanes(c.st, c.st.mission, o).svg)[0].s, '+00:00');
});

for (const locale of ['en-US', 'de-DE']) {
  test('clock labels stay apart and name the day at midnight, 9 h and 50 h, ' + locale, () => inLocale(locale, () => {
    for (const hours of [9, 50]) for (const width of [340, 720, 1200]) {
      const c = span(hours);
      c.layout.left = width > 700 ? 300 : 0;
      const views = {
        tasks: axis(Gantt.tasks(c.st, c.st.mission, { now: c.now, width, theme: 'dark', layout: { ...c.layout, over: true } }).svg),
        agents: axis(Gantt.lanes(c.st, c.st.mission, { now: c.now, width, theme: 'dark', layout: { ...LANE, phone: width < 700, over: true } }).svg)
      };
      for (const [view, l] of Object.entries(views)) {
        const what = [view, hours, width].join(' ');
        assert.ok(l.length >= 1, what);
        l.forEach(x => assert.ok(CLOCK.test(x.s) || DAY.test(x.s), what + ': ' + x.s));
        if (locale === 'de-DE') l.forEach(x => assert.doesNotMatch(x.s, /[AP]M/));
        apart(l, what);
        if (hours === 50) assert.ok(l.some(x => DAY.test(x.s)), what + ' names a day: ' + l.map(x => x.s));
        assert.ok(!l.some(x => /^(12:00 AM|00:00)$/.test(x.s)), what + ': midnight shows the day');
      }
    }
  }));
}

test('the legend says nothing of critical or forecast for a task the window leaves out', () => {
  const c = long(), only = c.keys[0];
  const r = draw(c, { window: true }), f = r.fc;
  assert.ok(f.sch[only].e < c.now - 30 * MIN);
  assert.ok(!f.sch[only].proj && !f.critical[only], 'only finished work ends before now, and that is neither');
});

test('neighbouring clock labels keep 8 px between them, and Now keeps its place', () => {
  for (let sec = 40; sec < 400; sec += 7) for (const width of [340, 720, 1048]) for (const window of [false, true]) {
    const c = long(); c.now = T0 + 481 * MIN; c.layout.left = width > 700 ? 300 : 16;
    const st = Core.createState(), at = (s, e) => Core.apply(st, { t: T0 + 5000 + s * 1000, ...e });
    at(0, { kind: 'task_create', id: '1', subject: 'A' }); at(1, { kind: 'task_update', id: '1', status: 'in_progress' });
    const o = { now: T0 + 5000 + sec * 1000, width, theme: 'dark' }, what = [sec, width, window].join(' ');
    const svg = Gantt.tasks(st, 1, { ...o, window, layout: { left: c.layout.left, height: 100, rows: { '1:1': { y: 30, h: 64, cy: 62, tone: 'work', color: '#4fd1ff' } } } }).svg;
    const now = +/<text x="([\d.]+)" y="16" class="now"/.exec(svg)[1];
    const all = axis(svg).map(l => [l.x - l.s.length * 3.5, l.x + l.s.length * 3.5]).concat([[now - 14, now + 14]]).sort((a, b) => a[0] - b[0]);
    all.slice(1).forEach((l, i) => assert.ok(l[0] - all[i][1] >= 7.9, what + ': ' + JSON.stringify(all)));
    const lanes = axis(Gantt.lanes(st, 1, { ...o, layout: LANE }).svg);
    lanes.slice(1).forEach((l, i) => assert.ok(l.x - lanes[i].x - (l.s.length + lanes[i].s.length) * 3.5 >= 7.9, 'agents ' + what));
  }
});

/* ---------- the Agents chart on the cockpit page (v1.14.0) ---------- */
function crew() {
  const st = Core.createState(), at = (s, e) => Core.apply(st, { t: T0 + s * 1000, ...e });
  at(0, { kind: 'prompt', text: 'Build it' });
  at(1, { kind: 'task_create', id: '1', subject: 'First' }); at(2, { kind: 'task_update', id: '1', status: 'in_progress' });
  at(3, { kind: 'agent_launch', type: 'demo:Explore', desc: '<b>look</b> ' + 'far and wide '.repeat(20), bg: true }); at(4, { kind: 'agent_start', agent_id: 'a1', agent_type: 'demo:Explore' });
  at(20, { kind: 'tool', name: 'Read', id: 'r', agent: 'a1' });
  at(60, { kind: 'task_update', id: '1', status: 'completed' });
  at(61, { kind: 'task_create', id: '2', subject: 'Second' }); at(62, { kind: 'task_update', id: '2', status: 'in_progress' });
  return st;
}
test('Agents on the page: as wide as its box, 44 px rows on a phone, rounded bars, colours by name', () => {
  const st = crew(), draw = (width, phone, over) => Gantt.lanes(st, 1, { now: T0 + 90e3, width, theme: 'light', layout: { ...LANE, phone, over } });
  for (const [width, phone, h] of [[288, true, 44], [358, true, 44], [658, false, 54], [1048, false, 54]]) {
    const r = draw(width, phone), rows = [...r.svg.matchAll(/class="row-bg" x="0" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(m => m.slice(1).map(Number));
    assert.equal(r.width, width); assert.equal(rows.length, 2, 'Claude and one agent');
    rows.forEach(x => assert.deepEqual(x.slice(1), [width, h])); assert.equal(rows[1][0] - rows[0][0], h); assert.equal(r.height, rows[1][0] + h);
    for (const m of r.svg.matchAll(/<rect class="(?:past|next|life|trk|call)" x="([\d.]+)"[^>]* width="([\d.]+)"[^>]*>/g)) {
      assert.ok(+m[1] >= 16 - 1e-6 && +m[1] + +m[2] <= width - 16 + 1e-6, m[0]); assert.match(m[0], / rx="/);
    }
    assert.doesNotMatch(r.svg.replace(/<g class="axis">.*?<\/g>/, ''), /#[0-9a-f]{6}|url\(#hatch/, 'the page has the colours');
  }
  const s = draw(1048).svg;
  assert.match(s, />Claude</); assert.match(s, />Explore</); assert.match(s, /&lt;b&gt;look/); assert.doesNotMatch(s, /<b>|MAIN|demo:/);
  assert.match(s, /class="nowm"/); assert.doesNotMatch(draw(1048, false, true).svg, /class="nowm"/);
  assert.match(s, /class="past"[^>]*fill="var\(--good\)"/); assert.match(s, /class="past"[^>]*fill="var\(--work\)"/);
  assert.match(s, /tabindex="0" role="button" aria-label="Claude, working, busy \d+%/);
});
