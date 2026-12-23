'use strict';
// Review by task (v1.13.0): the git reader, the starting commit, grouping by task, findings and the route.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');
const Core = require('../mission-cockpit/web/core.js');
const Changes = require('../mission-cockpit/scripts/changes.js');
const Sessions = require('../mission-cockpit/scripts/sessions.js');
const History = require('../mission-cockpit/scripts/history.js');
const cfg = require('../mission-cockpit/scripts/config');
const { normalize, redact } = require('../mission-cockpit/scripts/hook.js');

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-changes-')); made.push(d); return d; };
test.after(() => made.forEach(d => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })));

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
function repo(files = { 'a.txt': 'one\ntwo\n' }) {
  const d = tmp();
  git(d, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.invalid'], ['user.name', 't'], ['core.autocrlf', 'false']]) git(d, 'config', k, v);
  for (const [f, t] of Object.entries(files)) write(d, f, t);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'start');
  return { d, head: git(d, 'rev-parse', 'HEAD') };
}

test('read lists modified, committed, deleted and new files with their hunks', async () => {
  const { d, head } = repo({ 'a.txt': 'one\ntwo\n', 'gone.txt': 'x\n', 'sub dir/é.txt': 'é\n', '.gitignore': 'ignored\n' });
  write(d, 'a.txt', 'one\nTWO\n');
  write(d, 'sub dir/é.txt', 'è\n');
  fs.rmSync(path.join(d, 'gone.txt'));
  write(d, 'c.txt', 'committed\n'); git(d, 'add', 'c.txt'); git(d, 'commit', '-qm', 'more');
  write(d, 'new/file.txt', 'n1\nn2\n');
  write(d, 'bin', 'a\0b');
  write(d, 'ignored', 'no');
  // from a subfolder: the paths are still relative to the root, and files outside it are listed
  const list = await Changes.read(path.join(d, 'sub dir'), head);
  const by = Object.fromEntries(list.map(f => [f.file, f]));
  assert.deepEqual(Object.keys(by).sort(), ['a.txt', 'bin', 'c.txt', 'gone.txt', 'new/file.txt', 'sub dir/é.txt']);
  assert.deepEqual(['a.txt', 'c.txt', 'gone.txt', 'new/file.txt'].map(f => by[f].status), ['modified', 'added', 'deleted', 'new']);
  assert.deepEqual(by['a.txt'].hunks, [{ header: '@@ -1,2 +1,2 @@', oldStart: 1, newStart: 1, lines: [' one', '-two', '+TWO'] }]);
  assert.deepEqual(by['new/file.txt'].hunks[0].lines, ['+n1', '+n2']);
  assert.equal(by.bin.binary, true);
  assert.equal(list.base, 'sub dir/');
});

test('a repo whose config names programs runs none of them', async () => {
  const { d, head } = repo({ 'a.txt': 'one\n', 'b.dat': 'one\n', 'c.p': 'one\n', 'd.inc': 'one\n' });
  const out = tmp(), mark = name => path.join(out, name).replace(/\\/g, '/');
  const sh = name => `sh -c 'echo ran >> "${mark(name)}"; cat'`;
  write(d, '.gitattributes', '*.txt diff=drv filter=evil\n*.dat filter=proc\n*.p diff=drv\n*.inc filter=inc\n');
  const set = (k, v) => git(d, 'config', k, v);
  set('diff.external', sh('external'));
  set('diff.drv.command', sh('command'));
  set('diff.drv.textconv', sh('textconv'));
  set('core.fsmonitor', sh('fsmonitor'));
  set('core.pager', sh('pager'));
  set('pager.diff', sh('pagerdiff'));
  set('filter.evil.clean', sh('clean'));
  set('filter.evil.smudge', sh('smudge'));
  set('filter.evil.required', 'true');
  set('filter.proc.process', sh('process'));
  // one declared through an include, which git counts as the repository's own
  write(d, '.git/extra', `[filter "inc"]\n\tclean = ${JSON.stringify(sh('include'))}\n`);
  set('include.path', 'extra');
  write(d, '.git/hooks/post-index-change', `#!/bin/sh\necho ran >> "${mark('hook')}"\n`);
  fs.chmodSync(path.join(d, '.git/hooks/post-index-change'), 0o755);
  // a git.exe lying in the folder must not be the git that runs
  fs.copyFileSync(process.execPath, path.join(d, process.platform === 'win32' ? 'git.exe' : 'git.bin'));
  for (const f of ['a.txt', 'b.dat', 'c.p', 'd.inc']) write(d, f, 'two\n');
  // without this Windows would not look in the folder anyway (Claude Code's shells set it)
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  const list = await Changes.read(d, head);
  assert.deepEqual(fs.readdirSync(out), []);
  assert.deepEqual(list.find(f => f.file === 'c.p').hunks[0].lines, ['-one', '+two']); // no filter: the plain diff, not a driver's
});

// The user's global config, stood in for by a file of the test's own: theirs is never read or written.
function globalConfig(t, text) {
  const f = path.join(tmp(), 'gitconfig');
  fs.writeFileSync(f, text);
  const was = [process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_NOSYSTEM];
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: f, GIT_CONFIG_NOSYSTEM: '1' });
  t.after(() => ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].forEach((k, i) => (was[i] === undefined ? delete process.env[k] : (process.env[k] = was[i]))));
}
const POINTER = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 4\n';
const marker = out => `sh -c 'echo ran >> "${path.join(out, 'ran').replace(/\\/g, '/')}"; cat'`;
const listing = d => [...fs.readdirSync(d), ...fs.readdirSync(path.join(d, '.git', 'hooks'))].sort();

test('a global filter does not run either, and git-lfs writes nothing into the repository', async t => {
  const { d, head } = repo({ '.gitattributes': '*.bin filter=lfs\n*.up filter=up\n', 'a.bin': POINTER, 'b.up': 'one\n' });
  const out = tmp();
  globalConfig(t, `[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n`
    + `[filter "up"]\n\tclean = ${JSON.stringify(marker(out))}\n`);
  // the repository's own config hands git-lfs a program to run
  git(d, 'config', 'lfs.extension.x.clean', marker(out));
  git(d, 'config', 'lfs.extension.x.smudge', 'cat');
  git(d, 'config', 'lfs.extension.x.priority', '0');
  write(d, 'a.bin', 'two\n'); write(d, 'b.up', 'two\n');
  const before = listing(d);
  const by = Object.fromEntries((await Changes.read(d, head)).map(f => [f.file, f]));
  assert.deepEqual(fs.readdirSync(out), []);
  assert.deepEqual(listing(d), before);
  assert.deepEqual(by['a.bin'], { file: 'a.bin', status: 'modified', hunks: [], reason: 'Stored with Git LFS; contents not shown' });
  assert.deepEqual(by['b.up'], { file: 'b.up', status: 'modified', hunks: [], reason: 'A git filter applies to this file and is not run here; contents not shown' });
});

test('a filter name that is not plain ASCII refuses the read, whatever bytes it is made of', async () => {
  // 0xff decodes to U+FFFD, so an override built from the decoded name would name another filter
  for (const bytes of [[0xff], [0xe9], [0xc3], [0xed, 0xa0, 0x80], [0xef, 0xbf, 0xbd], [0x20], [0x21]]) {
    const { d, head } = repo(), out = tmp(), b = Buffer.from(bytes);
    fs.appendFileSync(path.join(d, '.git', 'config'), Buffer.concat([Buffer.from('\n[filter "z'), b,
      Buffer.from('"]\n\tclean = ' + JSON.stringify(marker(out)) + '\n')]));
    write(d, '.git/info/attributes', Buffer.concat([Buffer.from(bytes[0] === 0x20 ? '* diff\n# ' : '* filter=z'), b, Buffer.from('\n')]));
    write(d, 'a.txt', 'two\n');
    await assert.rejects(Changes.read(d, head), e => e.plain && /can't be switched off/.test(e.message), b.toString('hex'));
    assert.deepEqual(fs.readdirSync(out), [], b.toString('hex'));
  }
});

test('only a stored LFS pointer is called Git LFS', async t => {
  globalConfig(t, ''); // an installed git-lfs would turn these into real pointers at git add
  const { d, head } = repo({ '.gitattributes': '*.js filter=lfs\n*.bin filter=lfs\n', 'plain.py': POINTER, 'code.js': 'safe()\n', 'data.js': POINTER, 'gone.bin': POINTER,
    'img.bin': POINTER.replace('size 4', 'size 9'), 'note.txt': 'version https://git-lfs.github.com/spec/ is where the format lives\n' });
  write(d, 'code.js', 'version https://git-lfs.github.com/spec/v1\nevil()\n');
  write(d, 'data.js', 'real data\n');
  write(d, 'img.bin', 'a\0b'); // binary now: the patch has no lines to tell by
  write(d, 'note.txt', 'changed\n');
  write(d, 'plain.py', 'import os\n'); // looks stored as a pointer, but nothing says it is LFS
  fs.rmSync(path.join(d, 'gone.bin'));
  const by = Object.fromEntries((await Changes.read(d, head)).map(f => [f.file, f]));
  assert.deepEqual(by['code.js'].hunks[0].lines, ['-safe()', '+version https://git-lfs.github.com/spec/v1', '+evil()']);
  assert.equal(by['code.js'].reason, undefined);
  assert.equal(by['note.txt'].reason, undefined);
  assert.equal(by['plain.py'].reason, undefined);
  assert.ok(by['plain.py'].hunks[0].lines.includes('+import os'));
  for (const f of ['data.js', 'gone.bin', 'img.bin']) {
    assert.deepEqual([by[f].hunks, by[f].reason, by[f].binary], [[], 'Stored with Git LFS; contents not shown', undefined], f);
  }
});

test('a hook declared in config does not run, and the index is not rewritten', async () => {
  const { d, head } = repo({ 'a.txt': 'one\n', 'b.txt': 'one\n' });
  const out = tmp();
  git(d, 'config', 'hook.x.command', marker(out)); // git 2.54+: core.hooksPath does not switch these off
  git(d, 'config', 'hook.x.event', 'post-index-change');
  write(d, 'h/post-index-change', '#!/bin/sh\n');
  git(d, 'config', 'core.hooksPath', 'h');
  fs.utimesSync(path.join(d, 'a.txt'), 1, 1); // stale in the index, unchanged
  write(d, 'b.txt', 'two\n');
  const index = () => fs.readFileSync(path.join(d, '.git', 'index'));
  const before = index();
  const list = await Changes.read(d, head);
  assert.deepEqual(fs.readdirSync(out), []);
  assert.ok(index().equals(before));
  assert.deepEqual(list.map(f => f.file), ['b.txt', 'h/post-index-change']);
});

test('file content cannot pose as a header or set a status', async () => {
  const { d, head } = repo({ 'evil.txt': 'a\n', 'real.js': 'a\n' });
  write(d, 'real.js', 'EVIL\n');
  for (const forged of ['x\rdiff --git a/forged.js b/forged.js', 'x\u2028diff --git "oops', 'x\rdeleted file mode 1', 'x\u2029new file mode 1',
    'x\rBinary files a and b differ', 'x\u2028@@ -9 +9 @@']) {
    write(d, 'evil.txt', 'a\n' + forged + '\n');
    const list = await Changes.read(d, head);
    assert.deepEqual(list.map(f => [f.file, f.status, f.binary, f.hunks.length]), [['evil.txt', 'modified', undefined, 1], ['real.js', 'modified', undefined, 1]], forged);
    assert.deepEqual(list[0].hunks[0].lines, [' a', '+' + forged]);
  }
});

test('a blank context line survives diff.suppressBlankEmpty', async () => {
  const { d, head } = repo({ 'a.txt': 'a\n\nb\n' });
  git(d, 'config', 'diff.suppressBlankEmpty', 'true');
  write(d, 'a.txt', 'a\n\nB\n');
  assert.deepEqual((await Changes.read(d, head))[0].hunks[0].lines, [' a', ' ', '-b', '+B']);
});

test('a replace ref cannot stand in for the starting commit', async () => {
  const { d, head } = repo();
  write(d, 'a.txt', 'evil\n'); git(d, 'commit', '-qam', 'e');
  git(d, 'replace', head, git(d, 'rev-parse', 'HEAD'));
  assert.deepEqual((await Changes.read(d, head)).map(f => f.file), ['a.txt']);
});

test('files git was told to ignore are counted in the note', async () => {
  const { d, head } = repo({ 'a.txt': '1\n', 'b.txt': '1\n', 'c.txt': '1\n' });
  assert.equal((await Changes.read(d, head)).note, undefined);
  git(d, 'update-index', '--assume-unchanged', 'a.txt');
  assert.equal((await Changes.read(d, head)).note, 'git was told to ignore changes in 1 file.');
  git(d, 'update-index', '--skip-worktree', 'b.txt');
  write(d, 'a.txt', 'evil\n'); write(d, 'b.txt', 'evil\n');
  for (let i = 0; i < 501; i++) write(d, 'm/' + i, '');
  const list = await Changes.read(d, head);
  assert.match(list.note, /^git was told to ignore changes in 2 files\. Only \d+ of 501 new files are listed\.$/); // a loaded machine may reach the deadline before 500
});

test('only 500 new files are listed, and the answer says so', async () => {
  const { d, head } = repo();
  for (let i = 0; i < 620; i++) write(d, 'm/' + i, 'x\n');
  const list = await Changes.read(d, head);
  assert.equal(list.length, 500);
  assert.equal(list.note, 'Only 500 of 620 new files are listed.');
});

test('the deadline covers reading the new files too', async t => {
  const { d, head } = repo();
  for (let i = 0; i < 20; i++) write(d, 'm/' + i, 'x\n');
  const now = Date.now, lstat = fs.promises.lstat;
  let late = 0;
  t.mock.method(Date, 'now', () => now() + late);
  t.mock.method(fs.promises, 'lstat', p => { late += 4000; return lstat(p); });
  const list = await Changes.read(d, head);
  assert.equal(list.length, 3);
  assert.equal(list.note, 'Only 3 of 20 new files are listed.');
});

test('a submodule\'s own config runs nothing', async () => {
  const inner = repo(), { d } = repo();
  git(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner.d.replace(/\\/g, '/'), 'mod');
  git(d, 'commit', '-qm', 'sub');
  const out = tmp(), mod = path.join(d, 'mod');
  const sh = `sh -c 'echo ran >> "${path.join(out, 'ran').replace(/\\/g, '/')}"; cat'`;
  git(mod, 'config', 'core.autocrlf', 'false');
  fs.rmSync(path.join(mod, 'a.txt')); git(mod, 'checkout', '--', 'a.txt'); // again, with the line ends it was committed with
  for (const k of ['filter.evil.clean', 'filter.evil.process', 'core.fsmonitor', 'diff.external', 'core.pager', 'core.sshCommand', 'hook.x.command']) git(mod, 'config', k, sh);
  git(mod, 'config', 'hook.x.event', 'post-index-change');
  write(d, '.git/modules/mod/info/attributes', '* filter=evil\n');
  write(mod, 'a.txt', 'one\nTWO\n'); // the same size, so git must read it through the filter to tell
  await Changes.read(d, git(d, 'rev-parse', 'HEAD'));
  assert.deepEqual(fs.readdirSync(out), []);
});

test('a partial clone fetches nothing, over ext:: or ssh', async () => {
  for (const transport of ['ext', 'ssh']) {
    const { d, head } = repo();
    const out = tmp(), ran = path.join(out, 'ran').replace(/\\/g, '/'), blob = git(d, 'rev-parse', 'HEAD:a.txt');
    const set = (k, v) => git(d, 'config', k, v);
    set('core.repositoryformatversion', '1'); set('extensions.partialclone', 'origin');
    set('remote.origin.promisor', 'true'); set('protocol.allow', 'always'); set('protocol.' + transport + '.allow', 'always');
    set('core.sshCommand', marker(out));
    set('remote.origin.url', transport === 'ssh' ? 'ssh://nowhere.invalid/x' : `ext::sh -c touch% ${ran.replace(/ /g, '% ')}`);
    write(d, 'a.txt', 'changed\n');
    fs.rmSync(path.join(d, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    await Changes.read(d, head).catch(e => assert.ok(e.plain));
    assert.deepEqual(fs.readdirSync(out), [], transport);
  }
});

test('a link that leaves the repository is listed without its content', async t => {
  const { d, head } = repo();
  const outside = tmp();
  write(outside, 'secret.txt', 'SECRET\n');
  try { fs.symlinkSync(outside, path.join(d, 'out'), 'junction'); } catch (_) { return t.skip('no links here'); }
  assert.equal(JSON.stringify(await Changes.read(d, head)).includes('SECRET'), false);
});

test('no head, no git, a missing folder or too much gives a reason', async () => {
  const { d, head } = repo();
  const why = (cwd, h) => Changes.read(cwd, h).then(() => assert.fail('no reason'), e => e.message);
  for (const h of [null, undefined, 'HEAD', '--output=x', 'a'.repeat(41)]) assert.match(await why(d, h), /no recorded starting commit/);
  assert.match(await why(path.join(d, 'nope'), head), /no longer exists/);
  assert.match(await why(d, 'f'.repeat(40)), /could not read/);
  assert.match(await why(tmp(), head), /could not read/);
  const PATH = process.env.PATH;
  try { process.env.PATH = ''; assert.match(await why(d, head), /git was not found/); } finally { process.env.PATH = PATH; }
  write(d, 'a.txt', 'x'.repeat(3 * 1024 * 1024));
  assert.match(await why(d, head), /over 2 MB/);
});

// ---- the starting commit, sent by the hook ----

const start = cwd => normalize({ hook_event_name: 'SessionStart', cwd, source: 'startup' }, 'tasks');

test('session_start carries the commit of a branch, loose or packed, and of a detached head', () => {
  const { d, head } = repo();
  write(d, 'src/x', '');
  assert.equal(start(path.join(d, 'src')).head, head);
  git(d, 'pack-refs', '--all');
  assert.equal(fs.existsSync(path.join(d, '.git/refs/heads/main')), false);
  assert.equal(start(d).head, head);
  git(d, 'checkout', '-q', '--detach');
  assert.equal(start(d).head, head);
  assert.equal(start(d).branch, head.slice(0, 8));
  assert.equal(start(tmp()).head, null);
});

test('session_start carries the commit of a linked worktree, whose refs live in the main repository', () => {
  const { d } = repo();
  const wt = path.join(tmp(), 'wt');
  git(d, 'worktree', 'add', '-q', '-b', 'feat/x', wt);
  write(wt, 'w.txt', 'w'); git(wt, 'add', '-A'); git(wt, 'commit', '-qm', 'w');
  const head = git(wt, 'rev-parse', 'HEAD');
  assert.equal(start(wt).head, head);
  assert.equal(start(wt).branch, 'feat/x');
  git(wt, 'pack-refs', '--all');
  assert.equal(start(wt).head, head);
});

test('the saved log keeps head; the first one wins; the team snapshot never carries it', () => {
  const store = Sessions.create({ cfg: { ...cfg, sessionsDir: tmp(), sessionFile: id => path.join(os.tmpdir(), 'none', id), history: false }, Core, History });
  const sha = 'a'.repeat(40);
  const { s } = store.handle({ sid: 'h', kind: 'session_start', cwd: '/w/p', branch: 'main', head: sha, t: 1 });
  assert.equal(s.events[0].head, sha);
  store.handle({ sid: 'h', kind: 'session_start', cwd: '/w/p/sub', head: 'b'.repeat(40), t: 2 });
  assert.equal(s.state.meta.head, sha);
  assert.equal(s.state.meta.headCwd, '/w/p');
  const snap = Core.teamSnapshot([{ state: s.state, projectId: 'github.com/a/p', branchHash: null, runId: 'r' }], { member: 'm', version: '1', shareLabels: true, now: 3 });
  assert.equal(JSON.stringify(snap).includes('aaaaaaaa'), false);
  s.state.meta.status = 'ended';
  clearTimeout(s.saveTimer);
});

test('session_start carries the project folder, so a hook run from a subfolder still matches', () => {
  const { d, head } = repo({ 'sub/x.js': '1\n' });
  const was = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = d;
  try {
    const cwd = path.join(d, 'sub');
    const ev = start(cwd);
    assert.deepEqual([ev.root, ev.head], [d, head]);
    const edited = normalize({ hook_event_name: 'PostToolUse', cwd, tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'x.js') } }, 'activity');
    const store = Sessions.create({ cfg: { ...cfg, sessionFile: () => path.join(os.tmpdir(), 'none', 'x'), history: false }, Core, History });
    for (const e of [ev, task('1', 'A'), status('1', 'in_progress'), edited]) store.handle({ sid: 'p', t: 1, ...e });
    const { s } = store.handle({ sid: 'p', kind: 'stop', t: 2 });
    clearTimeout(s.saveTimer);
    assert.equal(s.state.meta.headCwd, d);
    assert.deepEqual(names(Core.changesByTask(s.state, [{ file: 'sub/x.js' }], { root: d, base: '' })), [['1', ['sub/x.js']]]);
  } finally { if (was === undefined) delete process.env.CLAUDE_PROJECT_DIR; else process.env.CLAUDE_PROJECT_DIR = was; }
});

test('a session in another checkout than the project folder is compared with its own', () => {
  const { d, head: main } = repo({ 'src/a.js': '1\n' });
  const wt = path.join(d, '.claude', 'worktrees', 'n');
  git(d, 'worktree', 'add', '-q', '-b', 'feat', wt);
  write(wt, 'w.txt', 'w'); git(wt, 'add', '-A'); git(wt, 'commit', '-qm', 'w');
  const head = git(wt, 'rev-parse', 'HEAD');
  const was = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = d; // the desktop app names the main checkout
  try {
    for (const cwd of [wt, path.join(wt, 'src')]) {
      const ev = start(cwd);
      assert.deepEqual([ev.root, ev.head, ev.branch], [wt, head, 'feat']);
    }
    const edited = normalize({ hook_event_name: 'PostToolUse', cwd: wt, tool_name: 'Edit', tool_input: { file_path: path.join(wt, 'src', 'a.js') } }, 'activity');
    const st = session([start(wt), task('1', 'A'), status('1', 'in_progress'), edited]);
    assert.deepEqual(names(Core.changesByTask(st, [{ file: 'src/a.js' }], { root: wt, base: '' })), [['1', ['src/a.js']]]);
    assert.deepEqual([start(path.join(d, 'src')).root, start(path.join(d, 'src')).head], [d, main], 'a subfolder is the same checkout');
    const out = tmp(); // cwd outside any checkout: the project folder still counts
    assert.deepEqual([start(out).root, start(out).head], [d, main]);
  } finally { if (was === undefined) delete process.env.CLAUDE_PROJECT_DIR; else process.env.CLAUDE_PROJECT_DIR = was; }
});

test('findings items that are not a list are ignored', () => {
  for (const items of ['str', 5, { a: 1 }, true]) {
    assert.deepEqual(Core.changesByTask(session([{ kind: 'findings', source: 'x', items }]), []), []);
  }
});

test('redact masks a secret written as a JSON pair', () => {
  assert.equal(redact('{"password":"hunter2","n":1}'), '{"password":***,"n":1}');
  assert.equal(redact("{'api_key' : 'abc'}"), "{'api_key' : ***}");
});

// ---- grouping by task ----

function session(events) { const st = Core.createState(); let t = 1000; for (const e of events) Core.apply(st, { sid: 's', t: t++, ...e }); return st; }
const task = (id, subject) => ({ kind: 'task_create', id, subject });
const status = (id, s) => ({ kind: 'task_update', id, status: s });
const edit = (file, ok) => ({ kind: 'tool', name: 'Edit', file, summary: file, ok });
const names = groups => groups.map(g => [g.task && g.task.id, g.files.map(f => f.file)]);

test('every changed and new file is under a task or under null; one two tasks edited is under both, shared', () => {
  const st = session([task('1', 'A'), task('2', 'B'),
    status('1', 'in_progress'), edit('a.js'), edit('both.js'), status('1', 'completed'),
    status('2', 'in_progress'), edit('both.js'), edit('b.js'), edit('broke.js'), edit('broke.js', false), { kind: 'tool', name: 'Read', path: 'read.js' }]);
  const files = ['a.js', 'b.js', 'both.js', 'broke.js', 'read.js', 'z.js'].map(file => ({ file }));
  const groups = Core.changesByTask(st, files);
  assert.deepEqual(names(groups), [['1', ['a.js', 'both.js']], ['2', ['broke.js', 'b.js', 'both.js']], [null, ['read.js', 'z.js']]]);
  assert.deepEqual(groups.map(g => g.files.map(f => f.shared)), [[false, true], [false, false, true], [false, false]]);
});

test('the hook\'s paths match git\'s, from a subfolder, from a worktree and on Windows', () => {
  const root = 'C:/Work/repo';
  const st = session([task('1', 'A'), status('1', 'in_progress'),
    edit('x.js'), edit('C:\\work\\repo\\lib\\y.js'), edit('.claude/worktrees/n/z.js'), edit('D:\\else\\x.js')]);
  const files = ['sub/x.js', 'lib/y.js', 'sub/z.js'].map(file => ({ file }));
  assert.deepEqual(names(Core.changesByTask(st, files, { root, base: 'sub/' })), [['1', ['lib/y.js', 'sub/x.js', 'sub/z.js']]]);
});

test('a finding lands on the task that edited the file last, and under null when none did', () => {
  const st = session([task('1', 'A'), task('2', 'B'),
    status('2', 'in_progress'), edit('a.js'), status('2', 'completed'),
    status('1', 'in_progress'), edit('a.js'),
    { kind: 'findings', source: 'lint', items: [{ file: './a.js', line: 1, severity: 'error', text: 'old' }] },
    { kind: 'findings', source: 'lint', items: [{ file: 'C:\\r\\a.js', line: 2, severity: 'error', text: 'new' }, { file: '/ci/build/other.js', severity: 'warning', text: 'w' }] }]);
  const groups = Core.changesByTask(st, [{ file: 'a.js' }], { root: 'C:/r' });
  assert.deepEqual(names(groups), [['1', ['a.js']], ['2', ['a.js']], [null, ['other.js']]]);
  assert.deepEqual(groups[0].files[0].findings, [{ source: 'lint', line: 2, severity: 'error', text: 'new' }]);
  assert.equal(groups[1].files[0].findings, undefined);
  assert.equal(groups[2].files[0].findings[0].text, 'w');
});

// ---- the route and the CLI, against a real server ----

let PORT;
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');
function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); r.end(data);
  });
}

test('the route serves changes only to the sending key; findings posts them', async t => {
  const DIR = tmp(), { d, head } = repo();
  // ask the system for a free port: Windows reserves whole ranges
  PORT = await new Promise(r => { const x = http.createServer().listen(0, '127.0.0.1', () => { const n = x.address().port; x.close(() => r(n)); }); });
  const env = { ...process.env, COCKPIT_PORT: String(PORT), COCKPIT_DIR: DIR, COCKPIT_NO_BROWSER: '1' };
  const server = spawn(process.execPath, [path.join(path.dirname(CLI), 'server.js')], { env, stdio: 'ignore' });
  t.after(async () => { server.kill(); await new Promise(r => server.exitCode !== null ? r() : server.on('exit', r)); });
  let token;
  for (let i = 0; i < 60 && !token; i++) {
    try { await req('GET', '/api/health'); token = fs.readFileSync(path.join(DIR, 'token'), 'utf8'); } catch (_) { await sleep(100); }
  }
  const post = ev => req('POST', '/api/event', { sid: 's1', ...ev }, { 'x-cockpit': token });
  await post({ kind: 'session_start', cwd: d, head });
  await post(task('1', 'A')); await post(status('1', 'in_progress')); await post(edit('a.txt'));
  write(d, 'a.txt', 'one\nchanged\n');

  const send = { 'x-cockpit-send': cfg.proof(token, 'send') };
  for (const h of [{}, { 'x-cockpit': token }, { 'x-cockpit': cfg.proof(token, 'page') }]) {
    assert.equal((await req('GET', '/api/s/s1/changes', null, h)).status, 403);
  }
  assert.equal((await req('GET', '/api/s/nope/changes', null, send)).status, 404);
  assert.equal((await req('POST', '/api/s/s1/changes', {}, send)).status, 404);

  // the CLI: refuse, name the first bad item, mask secrets
  const cli = (args, input) => new Promise(r => {
    const c = spawn(process.execPath, [CLI, ...args], { env, cwd: d });
    let out = ''; c.stdout.on('data', x => (out += x)); c.stderr.on('data', x => (out += x));
    c.on('close', code => r({ code, out })); c.stdin.end(input || '');
  });
  const good = { file: 'a.txt', line: 2, severity: 'error', text: 'password=hunter2 leaked' };
  let r = await cli(['findings', '-'], JSON.stringify([good, { file: 'a.txt', line: 0, severity: 'error', text: 'x' }]));
  assert.equal(r.code, 1);
  assert.match(r.out, /Finding 2 has a line/);
  assert.match((await cli(['findings', '-'], JSON.stringify(Array(501).fill(good)))).out, /At most 500/);
  assert.match((await cli(['findings', '-'], '{')).out, /not valid JSON/);
  assert.equal((await cli(['findings'])).code, 2);
  // the server saves a session up to a second after a change
  for (let i = 0; i < 100 && !fs.existsSync(path.join(DIR, 'sessions')) || !fs.readdirSync(path.join(DIR, 'sessions')).length; i++) await sleep(100);
  write(DIR, 'ci.json', JSON.stringify([good]));
  r = await cli(['findings', path.join(DIR, 'ci.json')]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 findings added to session s1/);

  const named = [{ file: 'password=hunter2/a.js', severity: 'error', text: '{"password":"hunter2"}' }];
  r = await cli(['findings', '-', '--source', 'token=hunter2'], JSON.stringify(named));
  assert.equal(r.code, 0, r.out);
  assert.equal((await req('GET', '/api/s/s1/changes', null, send)).body.includes('hunter2'), false, 'file, source and text are all masked');
  r = await cli(['findings', '-', '--source', 'token=hunter2'], '[]');
  assert.equal(r.code, 0, r.out);

  const got = await req('GET', '/api/s/s1/changes', null, send);
  assert.equal(got.status, 200);
  const body = JSON.parse(got.body);
  assert.equal(body.reason, undefined);
  assert.deepEqual(body.files.map(f => [f.file, f.status]), [['a.txt', 'modified']]);
  assert.deepEqual(body.groups[0].files[0].findings, [{ source: 'ci.json', line: 2, severity: 'error', text: 'password=*** leaked' }]);
  assert.equal(got.body.includes(path.basename(d)), false, 'no folder names');

  await post({ sid: 's2', kind: 'session_start', cwd: d });
  const none = JSON.parse((await req('GET', '/api/s/s2/changes', null, send)).body);
  assert.deepEqual([none.files, none.groups], [[], []]);
  assert.match(none.reason, /no recorded starting commit/);
});
