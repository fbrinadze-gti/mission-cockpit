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
