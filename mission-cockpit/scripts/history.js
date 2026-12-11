// Local history of task durations (#15), behind the first ETA of a new session.
// One record per completed task: {day, project, agent, ms}. Nothing else: no subjects, prompts,
// paths or session ids. Stays in the cockpit folder.
'use strict';
const fs = require('fs');

const CAP = 5000;

// A missing, unreadable or malformed file is an empty history; the next save replaces it.
function load(file) {
  try { const a = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(a) ? a : []; }
  catch (_) { return []; }
}

function save(file, records) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(records));
  fs.renameSync(file + '.tmp', file);
}

// rec: {t, project, agent, ms}. Drops records older than `days` and keeps the newest `cap`.
function add(records, rec, now, days, cap = CAP) {
  const cutoff = new Date(now - days * 864e5).toISOString().slice(0, 10);
  const out = records.filter(r => r && r.day >= cutoff);
  out.push({ day: new Date(rec.t).toISOString().slice(0, 10), project: String(rec.project), agent: String(rec.agent), ms: Math.round(rec.ms) });
  return out.slice(-cap);
}

function median(a) { a = a.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; }

// Typical task time per agent type for one project: {type: ms, '*': ms}, each from at least `min`
// runs; null when there's nothing to go on.
function prior(records, project, min = 3) {
  const by = {}, all = [];
  for (const r of records) {
    if (!r || r.project !== project || !(r.ms > 0)) continue;
    (by[r.agent] = by[r.agent] || []).push(r.ms); all.push(r.ms);
  }
  if (all.length < min) return null;
  const out = { '*': median(all) };
  for (const k in by) if (by[k].length >= min) out[k] = median(by[k]);
  return out;
}

module.exports = { load, save, add, prior, CAP };
