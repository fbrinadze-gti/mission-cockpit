'use strict';
// The mission story (v1.13.0): structured items in the reducer, and the plain sentences made from them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const Core = require('../mission-cockpit/web/core.js');
const { normalize } = require('../mission-cockpit/scripts/hook.js');

const T0 = 1e12, SEC = 1e3, MIN = 60e3;
// Each entry is [ms since T0, event].
const run = list => Core.replay(list.map(([d, e]) => ({ sid: 's', t: T0 + d, ...e })));
const lines = st => st.story.map(i => Core.storyText(st, i, st.meta.last));
const last = st => lines(st).pop();
const of = (st, kind) => st.story.filter(i => i.kind === kind);
const file = (id, subject) => ({ kind: 'task_create', id, subject });
const go = (id, agent) => ({ kind: 'task_update', id, status: 'in_progress', agent });
const finish = (id, agent) => ({ kind: 'task_update', id, status: 'completed', agent });
const agent = (type, desc, id = 'x1', bg) => [[0, { kind: 'agent_launch', type, desc, bg }], [0, { kind: 'agent_start', agent_id: id, agent_type: type }]];
const read = (f, a) => ({ kind: 'tool', name: 'Read', summary: f, path: f, agent: a });
const edit = (f, a) => ({ kind: 'tool', name: 'Edit', summary: f, file: f, agent: a });
const bash = (cmd, a, error) => ({ kind: 'tool', name: 'Bash', summary: cmd, fp: cmd, agent: a, ...(error && { ok: false, error }) });

test('a started task', () => {
  assert.equal(last(run([[0, file('3', 'Build the endpoints')], [1, go('3')]])), 'Claude started “Build the endpoints”');
});

test('reading: different files are counted, a file read twice is one file', () => {
  const ev = agent('Explore', 'Map the auth flow');
  for (let i = 0; i < 11; i++) ev.push([i, read('src/f' + i + '.ts', 'x1')]);
  ev.push([20, read('src/f3.ts', 'x1')], [21, read('src/auth/login.ts', 'x1')]);
  const st = run(ev);
  assert.equal(last(st), 'The Explore agent is reading src/auth/login.ts (12 files so far)');
  assert.equal(of(st, 'work').length, 1);
});

test('editing', () => {
  const ev = agent('Backend', 'Endpoints');
  for (let i = 0; i < 9; i++) ev.push([i, read('f' + i, 'x1')]);
  for (let i = 0; i < 5; i++) ev.push([10 + i, edit('webauthn.ts', 'x1')]);
  assert.equal(last(run(ev)), 'The Backend agent is editing webauthn.ts (5 edits, 9 files read)');
});

test('singular counts, runs, searches, web pages and MCP tools read naturally', () => {
  const say = (...tools) => last(run(tools.map((e, i) => [i, e])));
  assert.equal(say(edit('a.js')), 'Claude is editing a.js');
  assert.equal(say(read('b.js'), edit('a.js')), 'Claude is editing a.js (1 edit, 1 file read)');
  assert.equal(say(read('b.js'), bash('ls')), 'Claude is reading b.js (1 command run)');
  assert.equal(say(bash('npm test')), 'Claude is running ‘npm test’');
  assert.equal(say(bash('ls'), bash('npm test')), 'Claude is running ‘npm test’ (2 commands so far)');
  const grep = { kind: 'tool', name: 'Grep', summary: '"x"' };
  assert.equal(say(grep), 'Claude is searching');
  assert.equal(say(grep, grep), 'Claude is searching (2 searches so far)');
  assert.equal(say({ kind: 'tool', name: 'WebFetch', summary: 'x.io' }), 'Claude is reading a web page');
  assert.equal(say({ kind: 'tool', name: 'context7:query-docs', summary: 'x' }), 'Claude is using context7');
});

test('paths: a worktree file reads as its repo path, a file outside the project by name only', () => {
  assert.equal(last(run([[0, edit('.claude/worktrees/agent-1/src/a.js')]])), 'Claude is editing src/a.js');
  assert.equal(last(run([[0, edit('C:\\Users\\me\\notes.txt')]])), 'Claude is editing notes.txt');
});

test('an agent returning, and one that fails', () => {
  const st = run([...agent('Explore', 'Map the auth flow'), [4 * MIN, { kind: 'agent_stop', agent_id: 'x1' }]]);
  assert.equal(last(st), 'The Explore agent finished “Map the auth flow” in 4 min');
  const bad = run([...agent('Backend', 'Endpoints'), [MIN, { kind: 'agent_result', desc: 'Endpoints', ok: false, error: 'rate limit' }], [MIN + 1, { kind: 'agent_stop', agent_id: 'x1' }]]);
  assert.equal(last(bad), 'The Backend agent could not finish “Endpoints”: rate limit');
});

// Tasks 2 and 3 wait on 1. History says 10 min a task, so at the start the finish is 20 min off; 1 takes `min`.
const chain = min => [[0, { kind: 'prior', durations: { '*': 10 * MIN } }],
  [0, file('1', 'Map the code')], [0, file('2', 'B')], [0, file('3', 'C')],
  [0, { kind: 'task_update', id: '2', addBlockedBy: ['1'] }], [0, { kind: 'task_update', id: '3', addBlockedBy: ['1'] }],
  [0, go('1')], [min * MIN, finish('1')]];

test('a finished task says what it unblocked and how the finish moved', () => {
  // Before: 10 min for task 1, then one 10 min task = 20. After: 4 min median, so 4 + 4 = 8, which is 12 sooner.
  const st = run(chain(4));
  assert.equal(last(st), 'Claude finished “Map the code” in 4 min. That unblocks #2 and #3. The finish moved 12 min earlier');
  assert.deepEqual(of(st, 'done')[0].unblocked, ['1:2', '1:3']);
  const it = { ...of(st, 'done')[0], etaDelta: -6 * MIN };
  assert.equal(Core.storyText(st, it, 0), 'Claude finished “Map the code” in 4 min. That unblocks #2 and #3. The finish moved 6 min earlier');
  assert.equal(last(run(chain(12))).split('. ')[2], 'The finish moved 2 min later');
});

test('no time, nothing unblocked, no forecast: those clauses are left out', () => {
  assert.equal(last(run([[0, file('1', 'A')], [MIN, finish('1')]])), 'Claude finished “A”');
  const st = run([[0, file('1', 'A')], [0, go('1')], [40 * SEC, finish('1')]]);
  assert.equal(last(st), 'Claude finished “A” in 40 sec');
  assert.equal(of(st, 'done')[0].etaDelta, null, 'the last task leaves no forecast to compare');
});

test('a task that still waits on another is not called unblocked', () => {
  const st = run([[0, file('1', 'A')], [0, file('2', 'B')], [0, file('3', 'C')], [0, { kind: 'task_update', id: '3', addBlockedBy: ['1', '2'] }],
    [0, go('1')], [MIN, finish('1')], [MIN, go('2')], [2 * MIN, finish('2')]]);
  assert.deepEqual(of(st, 'done').map(i => i.unblocked), [[], ['1:3']]);
});

test('an agent that finished its own task is not announced twice; Claude ticking it off takes no credit', () => {
  const head = [[0, file('1', 'Map the code')], ...agent('Explore', 'Map it (task #1)'), [0, go('1', 'x1')]];
  const own = run([...head, [4 * MIN, finish('1', 'x1')], [4 * MIN, { kind: 'agent_stop', agent_id: 'x1' }]]);
  assert.deepEqual(lines(own).slice(1), ['The Explore agent started “Map the code”', 'The Explore agent finished “Map the code” in 4 min']);
  const ticked = run([...head, [4 * MIN, { kind: 'agent_stop', agent_id: 'x1' }], [5 * MIN, finish('1')]]);
  assert.deepEqual(lines(ticked).slice(2), ['The Explore agent finished “Map it” in 4 min', 'Claude marked “Map the code” as done, after 5 min']);
});

test('an agent goes by its task’s title, or by its assignment without the task number', () => {
  const launch = desc => ({ kind: 'agent_launch', type: 'frontend', desc });
  assert.equal(last(run([[0, file('4', 'Build the UI')], [1, launch('Frontend: button (task #4)')]])), 'The frontend agent started “Build the UI”');
  assert.equal(last(run([[0, launch('Frontend: button (task #4)')]])), 'The frontend agent started “Frontend: button”');
  assert.equal(last(run([[0, launch('(task #4)')]])), 'The frontend agent started work');
  // Sent to look at finished work: it did not start that task again.
  assert.equal(last(run([[0, file('4', 'Build the UI')], [1, finish('4')], [2, launch('Review the button (task #4)')]])), 'The frontend agent started “Review the button”');
});

test('a reopened task is timed from the reopen', () => {
  const back = status => ({ kind: 'task_update', id: '1', status });
  const ev = [[0, file('1', 'A')], [0, go('1')], [MIN, finish('1')]];
  assert.deepEqual(lines(run([...ev, [180 * MIN, go('1')], [181 * MIN, finish('1')]])).slice(-2), ['Claude started “A”', 'Claude finished “A” in 1 min']);
  assert.deepEqual(lines(run([...ev, [2 * MIN, back('pending')], [180 * MIN, go('1')], [182 * MIN, finish('1')]])).slice(-2), ['Claude started “A”', 'Claude finished “A” in 2 min']);
  assert.equal(last(run([...ev, [2 * MIN, back('pending')], [180 * MIN, finish('1')]])), 'Claude finished “A”', 'never restarted: no time to give');
});

test('work is told as current by its own agent’s activity, and ends when its agent hands over', () => {
  const launch = bg => [[0, edit('a.js')], [1, { kind: 'agent_launch', type: 'Explore', desc: 'd', bg }], [1, { kind: 'agent_start', agent_id: 'x1', agent_type: 'Explore' }]];
  const mine = st => Core.storyText(st, of(st, 'work')[0], st.meta.last);
  assert.equal(mine(run(launch(false))), 'Claude edited a.js');
  assert.equal(of(run(launch(false)), 'work')[0].end, T0 + 1);
  assert.equal(mine(run(launch(true))), 'Claude is editing a.js');
  assert.equal(mine(run([...launch(true), [120 * MIN, read('b', 'x1')]])), 'Claude edited a.js');
  const quiet = run([...launch(true), [2, read('b', 'x1')], [120 * MIN, edit('c.js')]]);
  assert.equal(Core.storyText(quiet, of(quiet, 'work').find(i => i.who === 'A1'), quiet.meta.last), 'The Explore agent read b');
});

test('an agent returning before its task is done does not claim the task', () => {
  const go1 = desc => run([[0, file('1', 'Ship it')], [0, { kind: 'agent_launch', type: 'Explore', desc, prompt: 'look at task #1' }], [0, { kind: 'agent_start', agent_id: 'x1', agent_type: 'Explore' }], [MIN, { kind: 'agent_stop', agent_id: 'x1' }]]);
  assert.equal(last(go1()), 'The Explore agent finished its work in 1 min');
  assert.equal(last(go1('Look (task #1)')), 'The Explore agent finished “Look” in 1 min');
  assert.equal(go1().story.pop().task, '1:1', 'still grouped with it');
});

test('a resumed agent is working again; a call that lands just after its stop is not', () => {
  const stop = { kind: 'agent_stop', agent_id: 'x1' };
  const ev = [...agent('Explore', 'Look'), [MIN, stop]];
  assert.equal(last(run([...ev, [MIN + 500, read('b', 'x1')]])), 'The Explore agent read b');
  const again = [...ev, [3 * MIN, read('b', 'x1')]];
  assert.equal(last(run(again)), 'The Explore agent is reading b');
  assert.equal(last(run([...again, [4 * MIN, stop]])), 'The Explore agent read b');
  assert.equal(last(run([...again, [4 * MIN, stop], [4 * MIN + 500, read('c', 'x1')]])), 'The Explore agent read c');
});

test('a loop names a file outside the project by name only', () => {
  const out = 'C:\\Users\\me\\n.txt';
  assert.equal(last(run([1, 2, 3, 4, 5, 6].map(i => [i, edit(out)]))), 'Claude is stuck: it edited n.txt 6 times in 10 min');
  assert.equal(last(run([1, 2, 3, 4].map(i => [i, read(out)]))), 'Claude is stuck: it keeps making the same call, Read n.txt 4 times in a row');
});

test('a long outside path in a loop is cut to its name, not to a folder', () => {
  const dir = 'C:\\Users\\me\\' + 'secret-folder\\'.repeat(9), four = e => last(run([1, 2, 3, 4].map(i => [i, e])));
  assert.equal(four({ ...read(dir + 'n.txt'), summary: Core.trunc(dir, 60) }), 'Claude is stuck: it keeps making the same call, Read n.txt 4 times in a row');
  assert.equal(four({ kind: 'tool', name: 'Grep', summary: '"x" in ' + dir + 'lib' }), 'Claude is stuck: it keeps making the same call, Grep "x" in lib 4 times in a row');
  assert.equal(four(bash('cat /etc/hosts')), 'Claude is stuck: it keeps making the same call, Bash cat /etc/hosts 4 times in a row', 'commands stay exact');
});

test('files seen are forgotten when the work closes', () => {
  assert.deepEqual(run([[0, read('a.js')], [1, { kind: 'stop' }]]).storySeen, {});
});

test('missions are told apart by number, even at one timestamp', () => {
  const st = run([[0, { kind: 'prompt', text: 'one' }], [0, file('1', 'A')], [0, finish('1')], [0, { kind: 'prompt', text: 'two' }], [0, read('a.js')], [0, file('2', 'B')]]);
  assert.deepEqual(of(st, 'mission').map(i => Core.storyText(st, i, 0)), ['Mission 1 started', 'Mission 2 started']);
  const rest = m => Core.storyGroups(st, m).pop().items.map(i => i.kind);
  assert.deepEqual([rest(1), rest(2)], [['prompt', 'mission'], ['prompt', 'work', 'mission']]);
});

test('stopping while agents still run is not your turn', () => {
  const two = [...agent('Explore', 'Look', 'x1', true), ...agent('Test', 'Check', 'x2', true), [1, { kind: 'stop' }]];
  assert.equal(last(run(two)), 'Claude is waiting for 2 agents to finish');
  const one = [...two, [2, { kind: 'agent_stop', agent_id: 'x2' }]];
  const say = st => Core.storyText(st, of(st, 'standby')[0], st.meta.last);
  assert.equal(say(run(one)), 'Claude is waiting for the Explore agent to finish');
  assert.equal(say(run([...one, [3, { kind: 'agent_stop', agent_id: 'x1' }]])), 'Claude has stopped for now. Your turn');
});

test('only agents that really run are waited for: not a launch that was denied', () => {
  const launch = bg => [0, { kind: 'agent_launch', type: 'Explore', desc: 'Look', bg }], stop = [1, { kind: 'stop' }];
  assert.equal(last(run([launch(false), stop])), 'Claude has stopped for now. Your turn');
  assert.equal(last(run([launch(true), stop])), 'Claude is waiting for the Explore agent to finish');
  assert.equal(last(run([launch(false), ...agent('Test', 'Check', 'x1', true), stop])), 'Claude is waiting for the Test agent to finish');
});

test('an agent resumed after your turn is waited for again, until it stops', () => {
  const ev = [...agent('Explore', 'Look'), [1, { kind: 'stop' }], [MIN, { kind: 'agent_stop', agent_id: 'x1' }]];
  const say = st => Core.storyText(st, of(st, 'standby')[0], st.meta.last);
  assert.equal(say(run(ev)), 'Claude has stopped for now. Your turn');
  const again = [...ev, [3 * MIN, read('b', 'x1')]];
  assert.equal(say(run(again)), 'Claude is waiting for the Explore agent to finish');
  assert.equal(say(run([...again, [4 * MIN, { kind: 'agent_stop', agent_id: 'x1' }]])), 'Claude has stopped for now. Your turn');
});

test('a plan shown, approved and sent back', () => {
  const plan = (version, decision) => ({ kind: 'plan', version, decision });
  const st = run([[0, read('a.js')], [1, plan(1, 'shown')], [2, plan(1, 'sentback')], [3, plan(2, 'shown')], [4, plan(2, 'approved')], [5, plan(3, 'other')]]);
  assert.deepEqual(lines(st), ['Claude read a.js', 'Claude showed you plan version 1', 'You sent plan version 1 back', 'Claude showed you plan version 2', 'You approved plan version 2']);
});

test('a todo list: finishing one and starting the next in one event', () => {
  const list = (a, b) => ({ kind: 'todo_write', todos: [{ content: 'A', status: a }, { content: 'B', status: b }] });
  const st = run([[0, list('in_progress', 'pending')], [2 * MIN, list('completed', 'in_progress')]]);
  assert.match(lines(st)[2], /^Claude finished “A” in 2 min/);
  assert.equal(last(st), 'Claude started “B”');
});

test('a loop, and the failures before it', () => {
  const fail = bash('npm test', 'x1', 'Exit code 1');
  const ev = [...agent('Test', 'Run tests'), [1, fail], [2, edit('a.js', 'x1')], [3, fail], [4, fail]];
  const st = run(ev);
  assert.equal(last(st), 'The Test agent is stuck: ‘npm test’ failed 3 times in a row');
  assert.equal(of(st, 'failed').length, 2, 'the third failure is told as the loop');
  assert.equal(lines(st)[2], 'The Test agent ran ‘npm test’ and it failed: Exit code 1');
  const more = run([...ev, [5, fail]]);
  assert.equal(last(more), 'The Test agent is stuck: ‘npm test’ failed 4 times in a row');
  const fixed = run([...ev, [5, bash('npm test', 'x1')]]);
  assert.equal(lines(fixed).slice(-2)[0], 'The Test agent was stuck: ‘npm test’ failed 3 times in a row');
  const edits = run([1, 2, 3, 4, 5, 6].map(i => [i, edit('a.js')]));
  assert.equal(last(edits), 'Claude is stuck: it edited a.js 6 times in 10 min');
  const same = run([1, 2, 3, 4].map(i => [i, bash('ls')]));
  assert.equal(last(same), 'Claude is stuck: it keeps making the same call, Bash ls 4 times in a row');
});

test('a permission prompt, by whoever asks, until it is answered', () => {
  const ask = text => ({ kind: 'waiting', text });
  const st = run([[0, edit('a.js')], [1, ask('Claude needs your permission to use Bash')], [2, ask('Claude needs your permission to use Bash')]]);
  assert.equal(last(st), 'Claude needs you: may it run a shell command?');
  assert.equal(of(st, 'waiting').length, 1);
  assert.equal(of(st, 'work')[0].end, T0 + 1, 'the work before it is closed');
  assert.equal(lines(run([[1, ask('Claude needs your permission to use Bash')], [2, bash('ls')]]))[0], 'Claude needed you: may it run a shell command?');
  const sub = run([...agent('Test', 'Run'), [1, { ...ask('Claude needs your permission to use Write'), agent: 'x1' }]]);
  assert.equal(last(sub), 'The Test agent needs you: may it write a file?');
  assert.equal(last(run([[0, ask('Claude needs your permission to use constructor')]])), 'Claude needs you: may it use constructor?');
  assert.equal(last(run([[0, ask('Claude Code needs your approval for the plan')]])), 'Claude needs you: it needs your approval for the plan');
});

test('stop, prompt, mission, compaction and the session ending', () => {
  const st = run([[0, { kind: 'prompt', text: 'Add <b>login</b>' }], [1, file('1', 'A')], [2, { kind: 'compact' }], [3, { kind: 'stop' }]]);
  assert.deepEqual(lines(st), ['You asked: “Add <b>login</b>”', 'Mission 1 started', 'Claude summarized the earlier conversation to free up space', 'Claude has stopped for now. Your turn']);
  const over = run([[0, { kind: 'stop' }], [1, { kind: 'prompt', text: 'go on' }], [2, edit('a.js')], [3, { kind: 'session_end' }]]);
  assert.deepEqual(lines(over), ['Claude finished its turn', 'You asked: “go on”', 'Claude edited a.js', 'The session ended']);
});

test('routine calls by one agent on one task stay one item', () => {
  const ev = [[0, file('1', 'A')], [0, file('2', 'B')], ...agent('Explore', 'Look around'), [0, go('1')]];
  for (let i = 1; i < 60; i++) ev.push([i, i % 2 ? read('m' + i) : read('x' + i, 'x1')]);
  const st = run(ev);
  assert.deepEqual(of(st, 'work').map(i => [i.who, i.task, i.reads]), [['main', '1:1', 30], ['A1', null, 29]]);
  const moved = run([...ev, [70, finish('1')], [71, go('2')], [72, read('z')]]);
  assert.deepEqual(of(moved, 'work').map(i => [i.who, i.task, i.end]), [['main', '1:1', T0 + 70], ['A1', null, null], ['main', '1:2', null]]);
});

test('work that went quiet is not told as still going on', () => {
  const st = run([[0, edit('a.js')]]);
  assert.equal(Core.storyText(st, st.story[0], T0 + Core.HUNG_MS + 1), 'Claude edited a.js');
});

test('calls from an agent the cockpit has not paired are not told as Claude’s', () => {
  assert.equal(run([[0, edit('a.js', 'nobody')]]).story.length, 0);
});

test('a Codex session says Codex, not Claude', () => {
  const st = run([[0, { kind: 'session_start', app: 'codex' }], [1, edit('a.js')], [2, { kind: 'waiting', text: 'Codex wants to run Bash: install' }], [3, { kind: 'stop' }]]);
  assert.deepEqual(lines(st), ['Codex edited a.js', 'Codex needed you: may it run a shell command?', 'Codex has stopped for now. Your turn']);
  assert.equal(normalize({ hook_event_name: 'SessionStart', cwd: __dirname }, 'tasks').app, 'claude');
  const code = "process.stdout.write(require(process.argv[1]).normalize({ hook_event_name: 'SessionStart' }, 'tasks').app)";
  assert.equal(execFileSync(process.execPath, ['-e', code, require.resolve('../mission-cockpit/scripts/hook.js'), '--agent', 'codex'], { encoding: 'utf8' }), 'codex');
});

test('groups: one per task in order, the rest last, each mission its own', () => {
  const st = run([[0, { kind: 'prompt', text: 'first' }], [1, file('1', 'A')], [1, file('2', 'B')], [2, go('1')], [3, edit('a.js')], [4, finish('1')], [5, go('2')], [6, finish('2')],
    [7, { kind: 'stop' }], [8, { kind: 'prompt', text: 'second' }], [9, file('3', 'C')]]);
  const kinds = m => Core.storyGroups(st, m).map(g => [g.task, g.title, g.state, g.ms, g.items.map(i => i.kind).join(' ')]);
  assert.deepEqual(kinds(1), [['1:1', 'A', 'done', 2, 'start work done'], ['1:2', 'B', 'done', 1, 'start done'], [null, 'Not tied to a task', null, null, 'prompt mission standby']]);
  assert.deepEqual(kinds(), [['2:3', 'C', 'pending', null, ''], [null, 'Not tied to a task', null, null, 'prompt mission']]);
});

test('20,000 events and 40 tasks leave at most 400 items and replay in under 1 second', () => {
  const ev = [];
  for (let i = 1; i <= 40; i++) ev.push({ kind: 'task_create', id: String(i), subject: 'Task ' + i });
  for (let i = 0; ev.length < 20000; i++) {
    const id = String(1 + Math.floor(i / 500) % 40);
    if (i % 500 === 0) ev.push(go(id));
    ev.push(i % 20 === 7 ? bash('cmd ' + i, undefined, 'Exit code 1') : i % 3 ? read('f' + i % 97) : edit('g' + i % 89));
    if (i % 500 === 499) ev.push(finish(id));
  }
  ev.forEach((e, i) => { e.t = T0 + i * 1000; });
  const s = process.hrtime.bigint(), st = Core.replay(ev), ms = Number(process.hrtime.bigint() - s) / 1e6;
  assert.equal(ev.length, 20000);
  assert.equal(st.story.length, 400);
  assert.ok(new Set(st.story.map(i => i.id)).size === 400);
  assert.ok(ms < 1000, 'took ' + ms + ' ms');
  lines(st).forEach(l => assert.doesNotMatch(l, /undefined|null|NaN/));
});

// Turns (v1.14.0): the story cut at each prompt.
const ask = text => ({ kind: 'prompt', text });
const stop = { kind: 'stop' };
const brief = st => Core.turns(st).map(u => [u.asked, u.t - T0, u.end == null ? null : u.end - T0, u.items.map(i => i.kind).join(' ')]);

test('turns: one per prompt, newest first, each with its own work', () => {
  const st = run([[0, ask('one')], [1, edit('a.js')], [2, stop], [10, ask('two')], [11, file('1', 'A')], [12, finish('1')], [20, ask('three')], [21, edit('b.js')]]);
  // end: when Claude stopped, or the next prompt if it never did; null while the newest goes on.
  assert.deepEqual(brief(st), [['three', 20, null, 'work'], ['two', 10, 20, 'mission done'], ['one', 0, 2, 'work']]);
});

test('turns: a stop ends the turn until Claude moves again', () => {
  const ev = [[0, ask('one')], [1, edit('a.js')], [2, stop]];
  assert.deepEqual(brief(run(ev)), [['one', 0, 2, 'work']]);
  assert.deepEqual(brief(run([...ev, [3, edit('b.js')]])), [['one', 0, null, 'work work']]);
  assert.deepEqual(brief(run([...ev, [3, { kind: 'session_end' }]])), [['one', 0, 2, 'work']]);
});

test('turns: a prompt sent mid-work starts its own work', () => {
  const st = run([[0, ask('one')], [1, edit('a.js')], [2, ask('two')], [3, edit('b.js')], [4, edit('c.js')], [5, stop]]);
  assert.deepEqual(brief(st), [['two', 2, 5, 'work'], ['one', 0, 2, 'work']]);
  assert.deepEqual(Core.turns(st).map(u => u.items[0].edits), [2, 1]);
});

test('turns: what follows a stop without Claude doing anything keeps the stop time', () => {
  const ev = [[0, ask('one')], [1, edit('a.js')], [2, stop]];
  const end = more => brief(run([...ev, ...more]))[0][2];
  assert.equal(end([[60, { kind: 'compact', trigger: 'manual' }], [61, { kind: 'session_start', source: 'compact' }]]), 2);
  assert.equal(end([[60, { kind: 'session_start', source: 'resume' }]]), 2);
  assert.equal(end([[9999, { kind: 'session_end' }]]), 2);
  assert.equal(end([[60, { kind: 'compact' }], [9999, { kind: 'session_end' }]]), 2);
});

test('turns: an interrupt ends the turn at its own time', () => {
  // Over a second after the prompt: sooner, it is taken for the Esc that came before it.
  const ev = [[0, ask('one')], [1, edit('a.js')], [2000, { kind: 'interrupt' }]];
  assert.deepEqual(brief(run(ev)), [['one', 0, 2000, 'work']]);
  assert.deepEqual(brief(run([...ev, [5000, ask('two')]]))[1], ['one', 0, 2000, 'work']);
});

test('turns: work before the first prompt is a turn with asked null', () => {
  const st = run([[5, edit('a.js')], [6, stop], [10, ask('one')]]);
  assert.deepEqual(brief(st), [['one', 10, null, ''], [null, 5, 6, 'work']]);
  assert.deepEqual(Core.turns(run([[0, stop]])), [], 'a stop alone is no turn');
});

test('turns: a prompt with nothing after it yet has no items and end null', () => {
  assert.deepEqual(brief(run([[0, ask('one')]])), [['one', 0, null, '']]);
  assert.deepEqual(Core.turns(run([])), []);
});

test('turns: when the story was capped, the oldest turn keeps what is left', () => {
  const ev = [[0, ask('one')]];
  for (let i = 1; i <= 450; i++) ev.push([i, { kind: 'compact' }]);
  ev.push([500, ask('two')]);
  const got = Core.turns(run(ev));
  assert.deepEqual(got.map(u => [u.asked, u.items.length]), [['two', 0], [null, 399]]);
});

test('turns: a mission a background agent opens after Stop does not reopen the turn', () => {
  const st = run([[0, ask('one')], [1, file('1', 'A')], [2, finish('1')], ...agent('Explore', 'Look', 'x1', true), [3000, { kind: 'stop' }],
    [4000, { kind: 'task_create', id: '2', subject: 'B', agent: 'x1' }]]);
  assert.equal(of(st, 'mission').length, 2, 'the agent opened a mission');
  assert.equal(brief(st)[0][2], 3000);
});

test('once the mission is finished its last line says so, not that it is your turn', () => {
  const done = [[0, { kind: 'prompt', text: 'Go' }], [1, file('1', 'A')], [2, go('1')], [3, finish('1')], [4, { kind: 'stop' }]];
  assert.equal(last(run(done)), 'Mission finished');
  assert.equal(last(run([...agent('Explore', 'Look', 'x1', true), ...done])), 'Claude is waiting for the Explore agent to finish');
});

// ---- v1.16.0: an agent's own report ----
const says = (id, report, more) => ({ kind: 'task_update', id, report, ...more });

test('a report is told in the agent\'s words, with its progress and doubt when it gave them', () => {
  const head = [[0, file('3', 'Build')], [1, go('3')]];
  assert.equal(last(run([...head, [2, says('3', 'Found the cause', { progress: '3/5', concern: 'not in Safari' })]])), 'Claude says: “Found the cause” 3 of 5. Unsure: not in Safari');
  assert.equal(last(run([...head, [2, says('3', 'Found the cause')]])), 'Claude says: “Found the cause”');
});

test('a report sent with the start comes after it, and the same one again is told once but renews its time', () => {
  const st = run([[0, file('3', 'Build')], [1, { ...go('3'), report: 'Starting' }], [MIN, says('3', 'Starting')]]);
  assert.deepEqual(st.story.map(i => i.kind).slice(-2), ['start', 'report']);
  assert.equal(of(st, 'report').length, 1);
  assert.equal(of(st, 'report')[0].task, '1:3');
  assert.equal(st.tasks['1:3'].report.t, T0 + MIN);
});

test('a report does not end the work item it lands in', () => {
  const st = run([[0, file('3', 'Build')], [1, go('3')], [2, bash('npm test')], [3, says('3', 'Testing')], [4, bash('npm run lint')]]);
  assert.equal(of(st, 'work').length, 1);
  assert.equal(of(st, 'work')[0].runs, 2);
});
