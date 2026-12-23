// What changed in the session's folder since the commit it started on (v1.13.0, review by task).
// This runs git in a folder the user is working in, whose config and contents may be hostile: nothing
// the repository declares may run a program, and nothing here writes to it.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const LIMIT_MS = 10e3;
const CAP = 2 * 1024 * 1024;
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
  return Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' });
}

function run(git, cwd, args, ok = []) {
  return new Promise((resolve, reject) => {
    execFile(git, ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...args],
      { cwd, env: gitEnv(), timeout: LIMIT_MS, maxBuffer: CAP, windowsHide: true, encoding: 'utf8' }, (e, out) => {
        if (!e || ok.includes(e.code)) return resolve(out);
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(fail('The changes are over 2 MB, too large to show here.'));
        if (e.killed) return reject(fail('git took more than 10 seconds, so the changes were not read.'));
        reject(fail('git could not read the changes in this folder.'));
      });
  });
}

// A clean or process filter runs while git compares the working tree. One the repository's own config
// declares is switched off; the user's global ones (git-lfs) are theirs and stay.
async function noFilters(git, cwd) {
  const out = await run(git, cwd, ['config', '--show-scope', '--name-only', '-z', '--get-regexp', '^filter\\.'], [1]);
  const parts = out.split('\0'), names = new Set(), args = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] === 'local' || parts[i] === 'worktree') names.add(parts[i + 1].slice('filter.'.length, parts[i + 1].lastIndexOf('.')));
  }
  for (const n of names) {
    // -c splits at the first '=', so such a name can't be overridden: refuse rather than let it run
    if (n.includes('=')) throw fail('This repository declares a git filter that can\'t be switched off, so the changes were not read.');
    for (const [k, v] of [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']]) args.push('-c', 'filter.' + n + '.' + k + '=' + v);
  }
  return args;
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

function parse(patch) {
  const files = new Map();
  for (const section of patch.split(/^(?=diff --git )/m)) {
    if (!section.startsWith('diff --git ')) continue;
    const lines = section.split('\n').map(l => l.replace(/\r$/, ''));
    const file = headerPath(lines[0]);
    let f = files.get(file), hunk = null;
    const status = /^new file mode /m.test(section) ? 'added' : /^deleted file mode /m.test(section) ? 'deleted' : 'modified';
    if (!f) files.set(file, f = { file, status, hunks: [] });
    else f.status = 'modified'; // a type change (file to link) is a delete and an add of one path
    for (const l of lines) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (m) f.hunks.push(hunk = { header: l, oldStart: Number(m[1]), newStart: Number(m[2]), lines: [] });
      else if (hunk && /^[ +\-\\]/.test(l)) hunk.lines.push(l);
      else if (/^Binary files /.test(l)) f.binary = true;
    }
  }
  return [...files.values()];
}

// A new, untracked file as one hunk of added lines. A link, or a path that leaves the repository
// through one, is listed without its content.
function untracked(root, file, budget) {
  const f = { file, status: 'new', hunks: [] };
  try {
    const p = path.join(root, file), st = fs.lstatSync(p);
    const inside = path.relative(fs.realpathSync(root), fs.realpathSync(p));
    if (!st.isFile() || inside.startsWith('..') || path.isAbsolute(inside)) return f;
    if (st.size > budget.left) return Object.assign(f, { truncated: true });
    budget.left -= st.size;
    const text = fs.readFileSync(p, 'utf8');
    if (text.includes('\0')) return Object.assign(f, { binary: true });
    const lines = text.split(/\r?\n/);
    if (lines[lines.length - 1] === '') lines.pop();
    if (lines.length) f.hunks.push({ header: '@@ -0,0 +1,' + lines.length + ' @@', oldStart: 0, newStart: 1, lines: lines.map(l => '+' + l) });
  } catch (_) {} // gone since git listed it
  return f;
}

// -> [{ file, status: added|modified|deleted|new, hunks: [{ header, oldStart, newStart, lines }], binary?, truncated? }]
// with .root (the repository) and .base (cwd inside it, '' or ending in '/') on the list. Paths are
// relative to the root. Rejects with a plain sentence when there is nothing to compare with.
async function read(cwd, head) {
  if (!HEAD_RE.test(head || '')) throw fail('This session has no recorded starting commit, so there is nothing to compare with.');
  if (!cwd || !fs.existsSync(cwd)) throw fail('The session\'s folder no longer exists.');
  const git = findGit();
  if (!git) throw fail('git was not found on this computer.');
  const [root, base = ''] = (await run(git, cwd, ['rev-parse', '--show-toplevel', '--show-prefix'])).split('\n');
  const off = await noFilters(git, root);
  // submodules are left out: git would run a second git inside each, under that one's own config
  const patch = await run(git, root, [...off, '-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
    '--no-renames', '--no-relative', '--ignore-submodules=all', '--src-prefix=a/', '--dst-prefix=b/', head, '--']);
  const others = await run(git, root, ['ls-files', '-z', '--others', '--exclude-standard']);
  const budget = { left: CAP - Buffer.byteLength(patch) };
  const list = parse(patch).concat(others.split('\0').filter(Boolean).map(f => untracked(root, f, budget)));
  return Object.assign(list, { root, base });
}

module.exports = { read };
