// Local history of task durations (#15), behind the first ETA of a new session.
// One record per completed task: {day, project, agent, ms}. Nothing else: no subjects, prompts,
// paths or session ids. Stays in the cockpit folder.
'use strict';
const fs = require('fs');

const CAP = 5000;
const MAX_MS = 12 * 3600e3; // a task open longer than this is not a typical duration

// A missing or malformed file is an empty history; the next save replaces it. One that exists but
// can't be read right now (locked by a virus scanner, say) is null, so nothing overwrites it.
function load(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? [] : null; }
  try { const a = JSON.parse(text); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}

function save(file, records) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(records));
  fs.renameSync(file + '.tmp', file);
}

// rec: {t, project, agent, ms}. Drops records older than `days` and keeps the newest `cap`.
function add(records, rec, now, days, cap = CAP) {
  days = Number(days);
  if (!(days > 0 && days <= 36500)) days = 90; // a bad historyDays setting keeps the default
  const cutoff = new Date(now - days * 864e5).toISOString().slice(0, 10);
  const out = records.filter(r => r && r.day >= cutoff);
  if (!(rec.ms > 0 && rec.ms <= MAX_MS)) return out;
  out.push({ day: new Date(rec.t).toISOString().slice(0, 10), project: String(rec.project), agent: String(rec.agent), ms: Math.round(rec.ms) });
  return out.slice(-cap);
}

function median(a) { a = a.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; }

// Typical task time per agent type for one project: {type: ms, '*': ms}, each from at least `min`
// runs; null when there's nothing to go on.
function prior(records, project, min = 3) {
  const by = new Map(), all = [];
  for (const r of records) {
    if (!r || r.project !== project || !(r.ms > 0)) continue;
    if (!by.has(r.agent)) by.set(r.agent, []);
    by.get(r.agent).push(r.ms); all.push(r.ms);
  }
  if (all.length < min) return null;
  const out = Object.create(null);
  out['*'] = median(all);
  for (const [k, v] of by) if (v.length >= min) out[k] = median(v);
  return out;
}

module.exports = { load, save, add, prior, CAP };
