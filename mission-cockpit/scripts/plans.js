// The versions of each session's plans (v1.13.0): one masked file per version, deleted with the session.
'use strict';
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const { redact } = require('./hook'); // requiring it does nothing: the hook only runs as the entry script

const MAX = 256 * 1024; // bytes

function versions(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return names.filter(f => /^\d+\.md$/.test(f)).map(f => parseInt(f, 10)).sort((a, b) => a - b);
}
const read = (dir, n) => fs.readFileSync(path.join(dir, n + '.md'), 'utf8');

// Masked, then capped, so a secret cut in half can't slip through. The same text as the latest version is that version.
function save(sid, text) {
  const buf = Buffer.from(redact(text));
  let end = Math.min(buf.length, MAX);
  while (end < buf.length && (buf[end] & 0xc0) === 0x80) end--; // never half a character
  const out = buf.toString('utf8', 0, end);
  const dir = cfg.plansDir(sid), last = versions(dir).pop() || 0;
  if (last && read(dir, last) === out) return last;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, (last + 1) + '.md');
  fs.writeFileSync(file + '.tmp', out, { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return last + 1;
}

// [{version, text}], oldest first; empty for a session with no plans.
function list(sid) {
  const dir = cfg.plansDir(sid);
  return versions(dir).map(n => ({ version: n, text: read(dir, n) }));
}

module.exports = { save, list };
