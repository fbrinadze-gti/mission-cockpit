// What changed in the session's folder since the commit it started on (v1.13.0, review by task).
// This runs git in a folder the user is working in, whose config and contents may be hostile: nothing
// the repository declares may run a program, and nothing here writes to it. Only plumbing that never
// rewrites the index: a write runs hooks, and those declared in config ignore core.hooksPath.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const LIMIT_MS = 10e3;
const CAP = 2 * 1024 * 1024;
const MAX_NEW = 500;
const LFS = 'version https://git-lfs.github.com/spec/';
const HEAD_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const fail = msg => Object.assign(new Error(msg), { plain: true });

// git's full path from PATH: spawned by bare name, Windows would run a git.exe lying in the repository.
function findGit() {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  return String(process.env.PATH || '').split(path.delimiter).filter(d => path.isAbsolute(d))
    .map(d => path.join(d, name)).find(f => { try { return fs.statSync(f).isFile(); } catch (_) { return false; } });
}

function gitEnv() {
  const env = { ...process.env };
  // inherited from whatever started the server, these would point git somewhere else or name a program
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS']) delete env[k];
  // a partial clone would fetch a missing object, through whatever transport its config names
  return Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_NO_REPLACE_OBJECTS: '1' }); // a replace ref would swap the starting commit
}

// deadline: one for the whole read, not one per command.
function run(git, cwd, args, deadline, ok = [], input, encoding = 'utf8', maxBuffer = CAP) {
  return new Promise((resolve, reject) => {
    const slow = () => fail('git took more than 10 seconds, so the changes were not read.');
    const timeout = deadline - Date.now();
    if (timeout <= 0) return reject(slow());
    const child = execFile(git, ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...args],
      { cwd, env: gitEnv(), timeout, maxBuffer, windowsHide: true, encoding }, (e, out) => {
        if (!e || ok.includes(e.code)) return resolve(out);
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(fail('The changes are over 2 MB, too large to show here.'));
        if (e.killed) return reject(slow());
        reject(fail('git could not read the changes in this folder.'));
      });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); } // git may exit first; the callback reports it
  });
}

// A clean or process filter runs while git compares the working tree, and what it then does is set by
// the repository too (git-lfs runs its configured extensions and installs hooks). So every filter is
// switched off, whoever declared it. -> { args, names: the filters that would have converted a file }
async function noFilters(git, cwd, deadline) {
  const out = await run(git, cwd, ['config', '--name-only', '-z', '--get-regexp', '^filter\\.'], deadline, [1]);
  const all = new Set(), names = new Set(), args = [];
  for (const key of out.split('\0').filter(Boolean)) {
    const dot = key.lastIndexOf('.');
    if (dot < 'filter.'.length) continue; // filter.<var> with no name declares no filter
    const name = key.slice('filter.'.length, dot);
    // Only a plain name is sure to reach git again as the same bytes: any other (an '=', which -c splits
    // at, or a byte that is not UTF-8 and decodes to U+FFFD) could leave its filter switched on.
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw fail('A git filter here has a name that can\'t be switched off, so the changes were not read.');
    all.add(name);
    if (name !== 'lfs' && /\.(clean|process)$/.test(key)) names.add(name);
  }
  for (const n of all) {
    for (const [k, v] of [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']]) args.push('-c', 'filter.' + n + '.' + k + '=' + v);
  }
  return { args, names };
}

// Which of these paths are stored in head as a Git LFS pointer. Read from the stored blobs themselves:
// a patch shows none of a file that is binary now, and what the worktree says proves nothing.
async function lfsPointers(git, root, head, paths, deadline) {
  const found = new Set();
  paths = paths.filter(p => !p.includes('\n'));
  if (!paths.length) return found;
  const batch = (mode, lines) => run(git, root, ['cat-file', mode], deadline, [], lines.join('\n') + '\n', 'latin1'); // a character a byte
  const small = (await batch('--batch-check', paths.map(p => head + ':' + p))).split('\n')
    .map((l, i) => ({ path: paths[i], m: /^([0-9a-f]+) blob (\d+)$/.exec(l) })).filter(x => x.m && Number(x.m[2]) <= 1024);
  if (!small.length) return found;
  const out = await batch('--batch', small.map(x => x.m[1]));
  let at = 0;
  for (const x of small) { // each answer: a header line, the blob's bytes, a newline
    const start = out.indexOf('\n', at) + 1, blob = out.slice(start, start + Number(x.m[2]));
    at = start + blob.length + 1;
    if (blob.startsWith(LFS) && /^oid sha256:[0-9a-f]{64}$/m.test(blob)) found.add(x.path);
  }
  return found;
}

// With its filter off, such a file differs from what is stored whatever it holds: say so, show no diff.
async function hideFiltered(git, root, head, files, names, deadline) {
  if (!files.length) return;
  const out = await run(git, root, ['check-attr', '-z', '--stdin', 'filter'], deadline, [], files.map(f => f.file + '\0').join(''));
  const parts = out.split('\0'), attr = new Map();
  for (let i = 0; i + 2 < parts.length; i += 3) attr.set(parts[i], parts[i + 2]);
  const lfs = await lfsPointers(git, root, head, files.filter(f => f.status !== 'added' && attr.get(f.file) === 'lfs').map(f => f.file), deadline);
  for (const f of files) {
    if (!lfs.has(f.file) && !names.has(attr.get(f.file))) continue;
    f.hunks = [];
    delete f.binary;
    f.reason = lfs.has(f.file) ? 'Stored with Git LFS; contents not shown' : 'A git filter applies to this file and is not run here; contents not shown';
  }
}

// git quotes a path holding a quote, backslash or control character, C style.
function unquote(s) {
  const esc = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  return s.replace(/\\([0-7]{3}|.)/g, (_, c) => String.fromCharCode(c.length === 3 ? parseInt(c, 8) : esc[c] || c.charCodeAt(0)));
}

// "diff --git a/P b/P": with no renames both names are the same, so the length gives P.
function headerPath(line) {
  const rest = line.slice('diff --git '.length);
  if (rest[0] === '"') return unquote(/^"((?:\\.|[^"\\])*)"/.exec(rest)[1]).slice(2);
  return rest.slice(2, 2 + (rest.length - 5) / 2);
}

// A header is a line starting "diff --git " (content lines start with a space, + or -), and a file's
// status is read only above its first hunk. Lines end at \n alone: a lone CR, U+2028 or U+2029 is content.
function parse(patch) {
  const files = new Map();
  let f = null, hunk = null;
  for (const line of patch.split('\n')) {
    const l = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (l.startsWith('diff --git ')) {
      const file = headerPath(l);
      hunk = null;
      f = files.get(file);
      if (f) f.status = 'modified'; // a type change (file to link) is a delete and an add of one path
      else files.set(file, f = { file, status: 'modified', hunks: [] });
      continue;
    }
    if (!f) continue;
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (m) f.hunks.push(hunk = { header: l, oldStart: Number(m[1]), newStart: Number(m[2]), lines: [] });
    else if (hunk) { if (/^[ +\-\\]/.test(l)) hunk.lines.push(l); }
    else if (l.startsWith('new file mode ')) f.status = f.status === 'deleted' ? 'modified' : 'added';
    else if (l.startsWith('deleted file mode ')) f.status = 'deleted';
    else if (l.startsWith('Binary files ')) f.binary = true;
  }
  return [...files.values()];
}

// A new, untracked file as one hunk of added lines. A link, or a path that leaves the repository
// through one, is listed without its content.
async function untracked(root, realRoot, file, budget) {
  const f = { file, status: 'new', hunks: [] };
  try {
    const p = path.join(root, file), st = await fs.promises.lstat(p);
    if (!st.isFile()) return f;
    const inside = path.relative(realRoot, await fs.promises.realpath(p));
    if (inside.startsWith('..') || path.isAbsolute(inside)) return f;
    if (st.size > budget.left) return Object.assign(f, { truncated: true });
    budget.left -= st.size;
    const text = await fs.promises.readFile(p, 'utf8');
    if (text.includes('\0')) return Object.assign(f, { binary: true });
    const lines = text.split(/\r?\n/);
    if (lines[lines.length - 1] === '') lines.pop();
    if (lines.length) f.hunks.push({ header: '@@ -0,0 +1,' + lines.length + ' @@', oldStart: 0, newStart: 1, lines: lines.map(l => '+' + l) });
  } catch (_) {} // gone since git listed it
  return f;
}

// -> [{ file, status: added|modified|deleted|new, hunks: [{ header, oldStart, newStart, lines }], binary?, truncated?, reason? }]
// with .root (the repository), .base (cwd inside it, '' or ending in '/') and, when new files were left
// out, .note on the list. Paths are relative to the root. Rejects with a plain sentence when there is
// nothing to compare with.
async function read(cwd, head) {
  if (!HEAD_RE.test(head || '')) throw fail('This session has no recorded starting commit, so there is nothing to compare with.');
  if (!cwd || !fs.existsSync(cwd)) throw fail('The session\'s folder no longer exists.');
  const git = findGit();
  if (!git) throw fail('git was not found on this computer.');
  const deadline = Date.now() + LIMIT_MS;
  const [root, base = ''] = (await run(git, cwd, ['rev-parse', '--show-toplevel', '--show-prefix'], deadline)).split('\n');
  const off = await noFilters(git, root, deadline);
  // submodules are left out: git would run a second git inside each, under that one's own config
  const patch = await run(git, root, [...off.args, '-c', 'core.quotePath=false', '-c', 'diff.suppressBlankEmpty=false', 'diff-index', '-p',
    '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--no-relative', '--ignore-submodules=all',
    '--src-prefix=a/', '--dst-prefix=b/', head, '--'], deadline);
  const list = parse(patch);
  await hideFiltered(git, root, head, list, off.names, deadline);
  // assume-unchanged (a lower-case tag) and skip-worktree (S) files are never compared: say how many.
  // Every tracked file is listed, so this gets more room than a diff.
  const ignored = (await run(git, root, ['ls-files', '-v', '-z'], deadline, [], undefined, 'utf8', 32 * CAP)).split('\0').filter(l => /^[a-zS] /.test(l)).length;
  const others = (await run(git, root, ['ls-files', '-z', '--others', '--exclude-standard'], deadline)).split('\0').filter(Boolean);
  const budget = { left: CAP - Buffer.byteLength(patch) }, realRoot = await fs.promises.realpath(root);
  let n = 0;
  for (; n < others.length && n < MAX_NEW && Date.now() < deadline; n++) list.push(await untracked(root, realRoot, others[n], budget));
  const note = [ignored && 'git was told to ignore changes in ' + ignored + (ignored === 1 ? ' file.' : ' files.'),
    n < others.length && 'Only ' + n + ' of ' + others.length + ' new files are listed.'].filter(Boolean).join(' ');
  if (note) list.note = note;
  return Object.assign(list, { root, base });
}

module.exports = { read };
