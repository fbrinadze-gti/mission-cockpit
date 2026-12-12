// The team board's project id: the git remote, read from the repo's config without running git
// (v1.7.0, architecture sections 9, S3 and S17). Never throws; null means "no remote", and the caller
// falls back to the folder name.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_CONFIG = 1024 * 1024;

// "https://u:p@host:443/Owner/Repo.git?x#y", "git@host:owner/repo.git" or "ssh://git@host:22/owner/repo"
// -> "host/owner/repo", lower-cased. Local paths, file:// and hosts without a dot give null.
function normalize(url) {
  if (typeof url !== 'string') return null;
  let u = url.trim().split(/[?#]/)[0];
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u);
  if (scheme) {
    if (scheme[1].toLowerCase() === 'file') return null;
    u = u.slice(scheme[0].length);
  } else {
    // scp-like "[user@]host:path"; a drive letter or a plain path is not a remote
    const scp = /^(?:[^@/]+@)?([^/:\\]+):(?!\\)(.+)$/.exec(u);
    if (!scp) return null;
    u = scp[1] + '/' + scp[2];
  }
  const slash = u.indexOf('/');
  if (slash < 0) return null;
  let host = u.slice(0, slash);
  host = host.slice(host.lastIndexOf('@') + 1).replace(/:\d*$/, '').toLowerCase();
  const p = u.slice(slash + 1).toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '').replace(/^\/+/, '');
  const id = host + '/' + p;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[a-z0-9._~-]+)+$/.test(id) ? id : null;
}

// The repo's git folder: walk up from cwd, but not into the home folder itself (a dotfiles repo there
// would make every project the same one). A .git file is followed one level (gitdir:, then commondir).
function gitDir(cwd) {
  const home = path.resolve(os.homedir());
  let dir = path.resolve(cwd);
  for (let i = 0; i < 64 && dir !== home; i++) {
    const g = path.join(dir, '.git');
    const st = fs.statSync(g, { throwIfNoEntry: false });
    if (st && st.isDirectory()) return g;
    if (st && st.isFile() && st.size < 4096) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(g, 'utf8'));
      if (!m) return null;
      const wt = path.resolve(dir, m[1]), common = path.join(wt, 'commondir');
      return fs.existsSync(common) ? path.resolve(wt, fs.readFileSync(common, 'utf8').trim()) : wt;
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

// The url of [remote "origin"], else of the first remote with one.
function remoteUrl(config) {
  let cur = null, first = null, origin = null;
  for (const line of config.split(/\r?\n/)) {
    const sec = /^\s*\[\s*remote\s+"([^"]*)"\s*\]\s*$/.exec(line);
    if (sec) { cur = sec[1]; continue; }
    if (/^\s*\[/.test(line)) { cur = null; continue; }
    const kv = cur != null && /^\s*url\s*=\s*"?([^"]*?)"?\s*$/.exec(line);
    if (kv) { if (cur === 'origin' && origin == null) origin = kv[1]; if (first == null) first = kv[1]; }
  }
  return origin != null ? origin : first;
}

function projectId(cwd) {
  try {
    const g = cwd && gitDir(cwd);
    if (!g) return null;
    const file = path.join(g, 'config');
    if (fs.statSync(file).size > MAX_CONFIG) return null;
    return normalize(remoteUrl(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    return null; // unreadable repo files (permissions, a gitdir that points nowhere): no remote id
  }
}

// The id the board groups by: the remote, else "local:<folder>". The home folder and a drive root
// are never a project (S3).
function projectFor(cwd) {
  if (!cwd || typeof cwd !== 'string') return null;
  const dir = path.resolve(cwd);
  if (dir === path.resolve(os.homedir()) || path.dirname(dir) === dir) return null;
  return projectId(dir) || 'local:' + path.basename(dir);
}

module.exports = { normalize, projectId, projectFor };
