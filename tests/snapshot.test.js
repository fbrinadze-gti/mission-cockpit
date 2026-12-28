'use strict';
// The team snapshot (v1.7.0): an allowlist of fields, a scrubber on free text, and fromSnapshot so the
// board can draw a member's Flight Plan with the same renderer.
process.env.TZ = 'America/New_York';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../mission-cockpit/web/core.js');
const Gantt = require('../mission-cockpit/web/gantt.js');
const demo = require('./fixtures/v152-demo.json');

const B = 1e6;
const OPTS = { member: 'alex', version: '1.7.0', shareLabels: true, now: B + 60e3 };
function state(events) { const st = Core.createState(); events.forEach(e => Core.apply(st, e)); return st; }
function snap(st, extra = {}, opts = {}) {
  return Core.teamSnapshot([{ state: st, projectId: 'github.com/acme/portal', branchHash: '0123456789abcdef', runId: 'r-abc123', ...extra }], { ...OPTS, ...opts });
}
const marked = () => state([
  { sid: 'MKSID', kind: 'session_start', cwd: '/home/MKCWD/portal', branch: 'feat/passkeys', t: B },
  { sid: 'MKSID', kind: 'prompt', text: 'MKPROMPT do the thing', t: B + 100 },
  { sid: 'MKSID', kind: 'task_create', id: '1', subject: 'Map the auth flow', description: 'MKDESC', activeForm: 'MKACTIVE', t: B + 200 },
  { sid: 'MKSID', kind: 'task_create', id: '2', subject: 'Build endpoints', t: B + 300 },
  { sid: 'MKSID', kind: 'task_update', id: '2', addBlockedBy: ['1'], owner: 'MKOWNER', t: B + 400 },
  { sid: 'MKSID', kind: 'agent_launch', type: 'Explore', desc: 'MKAGENTDESC (task #1)', prompt: 'MKAGENTPROMPT', t: B + 500 },
  { sid: 'MKSID', kind: 'task_update', id: '1', status: 'in_progress', t: B + 600 },
  { sid: 'MKSID', kind: 'tool', name: 'Bash', summary: 'MKTOOL rm -rf', path: 'src/MKPATH.ts', t: B + 700 },
  { sid: 'MKSID', kind: 'waiting', text: 'MKWAIT', t: B + 800 },
]);

test('snapshot redacts every field', () => {
  const json = JSON.stringify(snap(marked()));
  for (const m of ['MKSID', 'MKCWD', 'MKDESC', 'MKACTIVE', 'MKOWNER', 'MKAGENTDESC', 'MKAGENTPROMPT', 'MKTOOL', 'MKPATH', 'MKWAIT']) assert.equal(json.includes(m), false, m);
  const s = JSON.parse(json);
  assert.deepEqual(Object.keys(s).sort(), ['member', 'sessions', 't', 'v', 'version']);
  assert.deepEqual(Object.keys(s.sessions[0]).sort(), ['branch', 'branchHash', 'id', 'last', 'missions', 'project', 'projectName', 'status']);
  assert.equal(s.sessions[0].id, 'r-abc123');
  assert.equal(s.sessions[0].projectName, 'portal');
  assert.equal(s.sessions[0].branch, 'feat/passkeys');
  const ms = s.sessions[0].missions[0];
  assert.equal(ms.label, 'MKPROMPT do the thing', 'the mission label (the prompt) is shared with labels on');
  assert.deepEqual(ms.tasks.map(t => [t.n, t.subject, t.status, t.deps]), [['1', 'Map the auth flow', 'in_progress', []], ['2', 'Build endpoints', 'pending', ['1']]]);
  assert.deepEqual(ms.agents, [{ id: 'a1', type: 'Explore', status: 'running' }]);
  assert.equal(ms.tasks[0].agent, 'a1');
});

test('the team snapshot carries no story', () => {
  const st = marked();
  assert.ok(st.story.length > 3, 'there is a story to leak');
  const json = JSON.stringify(snap(st));
  assert.equal(/story/i.test(json), false);
  for (const it of st.story) assert.equal(json.includes(Core.storyText(st, it, OPTS.now)), false, it.kind);
});

test('scrubber drops paths, URLs, emails, secrets, long tokens and control characters', () => {
  for (const bad of ['C:\\Users\\x', 'see /etc/passwd', 'read https://x.io', 'ping a@b.co', 'sk-proj123', 'use ghp_abc', 'gho_1', 'github_pat_9', 'xoxb-12',
    'AKIAABCDEF', 'eyJhbGciOi', 'abcdefghij0123456789', 'd:/work']) assert.equal(Core.scrub(bad), null, bad);
  assert.equal(Core.scrub('Add risk-based sign-in'), 'Add risk-based sign-in');
  assert.equal(Core.scrub('a\u0000b\u202ec\u0085d\u2066e'), 'abcde');
  assert.equal(Core.scrub('word '.repeat(30)).length, 80);
  assert.equal(Core.scrub(''), null);
  assert.equal(Core.scrub(42), null);
  assert.equal(Core.scrub('feat/passkeys'), null, 'a slash is a path in free text');
  assert.equal(Core.scrub('feat/passkeys', true), 'feat/passkeys', 'branches keep their slashes');
  for (const bad of ['/feat', 'a//b', 'C:/x', 'a\\b', 'user@host/x']) assert.equal(Core.scrub(bad, true), null, bad);
});

test('shareLabels false gives placeholders and no branch', () => {
  const s = snap(marked(), {}, { shareLabels: false }).sessions[0];
  assert.equal('branch' in s, false);
  assert.equal(s.branchHash, '0123456789abcdef');
  assert.deepEqual(s.missions[0].tasks.map(t => t.subject), ['Task #1', 'Task #2']);
  assert.equal(s.missions[0].label, 'Mission 1');
  assert.equal(JSON.stringify(s).includes('MKPROMPT'), false);
});

test('a subject that fails the scrubber becomes its placeholder; a bad branch is dropped', () => {
  const st = state([{ kind: 'session_start', cwd: '/w/p', branch: 'fix/AKIAABCDEFGHIJ', t: B }, { kind: 'task_create', id: '4', subject: 'Edit C:\\secret\\notes.txt', t: B + 1 }]);
  const s = snap(st).sessions[0];
  assert.equal(s.missions[0].tasks[0].subject, 'Task #4');
  assert.equal('branch' in s, false);
});

test('size caps: sessions, missions, tasks, 80-character strings, 64 KB', () => {
  const big = [];
  for (let i = 0; i < 25; i++) {
    const ev = [{ kind: 'session_start', cwd: '/w/p' + i, t: B + i * 1000 }];
    for (let k = 0; k < 250; k++) ev.push({ kind: 'task_create', id: String(k), subject: 'x'.repeat(10) + ' ' + 'y'.repeat(150), t: B + i * 1000 + k + 1 });
    big.push({ state: state(ev), projectId: 'local:p' + i, branchHash: null, runId: 'r-' + i });
  }
  const s = Core.teamSnapshot(big, OPTS), json = JSON.stringify(s);
  assert.ok(Buffer.byteLength(json) <= 64 * 1024, 'size ' + Buffer.byteLength(json));
  assert.ok(s.sessions.length <= 20 && s.sessions.length >= 1);
  assert.equal(s.sessions[0].id, 'r-24', 'most recent first; the oldest drop');
  assert.ok(s.sessions.every(x => x.missions.every(m => m.tasks.length <= 200 && m.tasks.every(t => t.subject.length <= 80))));
  const many = [{ kind: 'session_start', cwd: '/w/q', t: B }];
  for (let m = 0; m < 12; m++) {
    many.push({ kind: 'task_create', id: 'a' + m, subject: 'step', t: B + m * 100 + 1 }, { kind: 'task_update', id: 'a' + m, status: 'completed', t: B + m * 100 + 2 });
  }
  const ms = snap(state(many)).sessions[0].missions;
  assert.equal(ms.length, 10);
  assert.equal(ms[ms.length - 1].n, 12);
});

test('old session snapshots: no cwd and no remote still publish, and draw', () => {
  const st = state(demo.events.filter(e => e.kind !== 'session_start'));
  const s = snap(st, { projectId: null, branchHash: null }).sessions[0];
  assert.equal(s.project, null);
  assert.equal(s.projectName, null);
  const back = Core.fromSnapshot(s);
  const r = Gantt.tasks(back, back.mission, { now: OPTS.now, width: 1280, theme: 'dark' });
  assert.ok(r && r.svg.length > 1000);
});

test('fromSnapshot draws the demo: 7 task rows, STALLED where stalled is true', () => {
  const st = state(demo.events);
  const s = snap(st).sessions[0];
  const m = s.missions[s.missions.length - 1];
  m.tasks[6].status = 'in_progress'; m.tasks[6].done = null; m.tasks[6].stalled = true;
  const back = Core.fromSnapshot(s);
  const r = Gantt.tasks(back, back.mission, { now: demo.events[demo.events.length - 1].t + 60e3, width: 1280, theme: 'dark' });
  assert.equal((r.svg.match(/<g class="row" /g) || []).length, 7);
  assert.match(r.svg, /STALLED/);
  assert.match(r.svg, /class="dep ok/, 'dependencies survive as arrows');
  const lanes = Gantt.lanes(back, back.mission, { now: demo.events[demo.events.length - 1].t + 60e3, width: 1280, theme: 'dark' });
  assert.equal((lanes.svg.match(/class="row lane"/g) || []).length, 6, 'MAIN and five agents');
});

test('scrub removes zero-width and other invisible format characters (fuzz finding, phase 4)', () => {
  const inv = [0x200b, 0x200c, 0x200d, 0x2060, 0x180e, 0x00ad, 0x034f, 0x2061, 0x206a, 0x2028, 0x115f, 0x3164];
  for (const c of inv) assert.equal(Core.scrub('a' + String.fromCharCode(c) + 'b'), 'ab', 'U+' + c.toString(16));
  assert.equal(Core.scrub('café 中文'), 'café 中文', 'ordinary letters stay');
});

test('v1.16.0: an agent\'s report never goes to the team board', () => {
  const st = marked();
  Core.apply(st, { sid: 'MKSID', kind: 'task_update', id: '1', report: 'MKREPORT', progress: '1/2', concern: 'MKCONCERN', t: B + 900 });
  assert.equal(st.tasks['1:1'].report.text, 'MKREPORT');
  assert.doesNotMatch(JSON.stringify(snap(st)), /MKREPORT|MKCONCERN/);
});
