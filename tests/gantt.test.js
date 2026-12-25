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
  list.forEach((tk, i) => { rows[tk.key] = { y: 30 + i * 200, h: 64, cy: 62 + i * 200, tone: 'work', color: '#4fd1ff', fill: null }; });
  const r = Gantt.tasks(st, st.mission, { now: st.meta.last, width: 390, theme: 'dark', layout: { left: 0, names: false, height: 1500, rows } });
  assert.deepEqual([r.width, r.height], [390, 1500]);
  list.forEach((tk, i) => {
    const g = r.svg.slice(r.svg.indexOf('<g class="row" data-key="' + tk.key + '"')), bar = /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="20"/.exec(g);
    assert.equal(+bar[2], 52 + i * 200);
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
  keys.forEach((k, i) => { rows[k] = { y: 30 + i * 64, h: 64, cy: 62 + i * 64, tone: 'work', color: '#4fd1ff', fill: null }; });
  return { st, keys, now: T0 + 480 * MIN, layout: { left: 300, names: false, height: 260, rows } };
}
const draw = (c, o) => Gantt.tasks(c.st, c.st.mission, { now: c.now, width: 1200, theme: 'dark', layout: c.layout, ...o });
const rowOf = (svg, k) => { const from = svg.indexOf('<g class="row" data-key="' + k + '"'); return svg.slice(from, svg.indexOf('</g>', from)); };
const bars = s => [...s.matchAll(/<rect (?:class="crit-bar" )?x="([-\d.]+)" y="[-\d.]+" width="([-\d.]+)" height="(?:20|2)"/g)].map(m => [+m[1], +m[2]]);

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
  const c = long(), labels = s => [...s.matchAll(/<text x="[\d.]+" y="16"[^>]*>([^<]*)</g)].map(m => m[1].replace(/\s/g, ' '));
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
