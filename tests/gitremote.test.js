'use strict';
// The team board's project id from the git remote (v1.7.0, architecture sections 9, S3 and S17).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../mission-cockpit/scripts/gitremote.js');

function repo(config, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-git-'));
  const work = path.join(root, 'work', 'sub');
  fs.mkdirSync(work, { recursive: true });
  if (config != null) { fs.mkdirSync(path.join(root, 'work', '.git')); fs.writeFileSync(path.join(root, 'work', '.git', 'config'), config); }
  return { root, work };
}
const remote = (name, url) => `[core]\n\tbare = false\n[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${name}/*\n`;

test('normalize: each remote URL form gives host/owner/repo or null', () => {
  const cases = [
    ['https://u:p@ss@github.com/Acme/Portal.git?token=x#f', 'github.com/acme/portal'],
    ['git@github.com:acme/portal.git', 'github.com/acme/portal'],
    ['ssh://git@github.com:2222/acme/portal', 'github.com/acme/portal'],
    ['https://gitlab.example.com/group/sub/repo/', 'gitlab.example.com/group/sub/repo'],
    ['/srv/git/r', null], ['C:\\r', null], ['file:///r', null], ['localhost/r', null],
    ['https://github.com', null], ['', null], [null, null], ['https://github.com/a b/c', null],
  ];
  for (const [url, want] of cases) assert.equal(G.normalize(url), want, String(url));
});

test('projectId reads origin from a parent folder', () => {
  const { work } = repo(remote('upstream', 'https://github.com/x/up') + remote('origin', 'git@github.com:Acme/Portal.git'));
  assert.equal(G.projectId(work), 'github.com/acme/portal');
});
test('no origin: the first remote; no remote: null', () => {
  assert.equal(G.projectId(repo(remote('upstream', 'https://github.com/x/up')).work), 'github.com/x/up');
  assert.equal(G.projectId(repo('[core]\n\tbare = false\n').work), null);
  assert.equal(G.projectId(repo(null).work), null);
});
test('a worktree .git file follows gitdir and commondir to the main repo', () => {
  const main = repo(remote('origin', 'https://github.com/acme/portal.git'));
  const wtGit = path.join(main.root, 'work', '.git', 'worktrees', 'wt');
  fs.mkdirSync(wtGit, { recursive: true });
  fs.writeFileSync(path.join(wtGit, 'commondir'), '../..\n');
  const wt = path.join(main.root, 'wt');
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: ' + wtGit + '\n');
  assert.equal(G.projectId(wt), 'github.com/acme/portal');
});
test('a 2 MB config, a gitdir loop and a malformed config give null', () => {
  assert.equal(G.projectId(repo(remote('origin', 'https://github.com/a/b') + '#'.repeat(2 * 1024 * 1024)).work), null);
  const loop = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-git-'));
  fs.writeFileSync(path.join(loop, '.git'), 'gitdir: ' + path.join(loop, '.git') + '\n');
  assert.equal(G.projectId(loop), null);
  assert.equal(G.projectId(repo('[remote "origin"\n\turl\n=\n\x00\xff').work), null);
});
test('projectFor: the remote, else local:<folder>; the home folder or a drive root gives none (S3)', () => {
  const { work } = repo(remote('origin', 'https://github.com/acme/portal'));
  assert.equal(G.projectFor(work), 'github.com/acme/portal');
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-nogit-'));
  assert.equal(G.projectFor(bare), 'local:' + path.basename(bare));
  assert.equal(G.projectFor(os.homedir()), null);
  assert.equal(G.projectFor(path.parse(process.cwd()).root), null);
  assert.equal(G.projectFor(''), null);
  assert.equal(G.projectFor(undefined), null);
});
