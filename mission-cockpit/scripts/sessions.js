// The cockpit's session store: intake, the saved logs, the duration history (moved out of server.js in
// v1.7.0). The server owns HTTP and the pages; the team publisher subscribes with onChange.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TOOLS } = require('./replies');

// cardOf(sid, state): the session's open question or plan card, or null; the server has them.
// isOver(wait): that wait's prompt is known to be closed, though no event has said so.
function create({ cfg, Core, History, cardOf = () => null, isOver = () => false }) {
  const sessions = new Map(); // id -> {id, events, state, clients:Set, openedAt}
  const listeners = [];

  function newSession(id) {
    const s = { id, events: [], state: Core.createState(cfg.coreOpts), clients: new Set(), openedAt: 0, saveTimer: null };
    sessions.set(id, s);
    return s;
  }

  // History loads after the port opens (#36), so a session asked for early is loaded from its file
  // first. Otherwise a new event would start an empty log that replaces the saved one on the next save.
  function find(id) { return sessions.get(id) || loadFile(cfg.sessionFile(id)); }
  function get(id) { return find(id) || newSession(id); }
  // A page can open a session before its first event, or one that never existed: don't keep those once nobody watches.
  function dropEmpty(s) { if (!s.events.length && !s.clients.size && sessions.get(s.id) === s) sessions.delete(s.id); }

  // The state without the waits that are over though no event has said so.
  function still(st) {
    const covered = Core.openWaits(st).filter(w => !isOver(w));
    return { ...st, waiting: covered.pop() || null, covered };
  }
  // The session's one state.
  function view(s, now = Date.now()) {
    const st = still(s.state);
    return Core.sessionView(st, now, cardOf(s.id, st));
  }
  function info(s) {
    const st = s.state;
    const sum = Core.summary(st);
    const mission = st.missions[st.missions.length - 1];
    const now = Date.now(), ln = Core.lane(st, now);
    return { id: s.id, label: (mission && mission.label) || st.meta.label, project: st.meta.project, branch: st.meta.branch,
      started: st.meta.started, last: st.meta.last, status: Core.statusAt(st, Date.now()), mission: st.mission, watching: s.clients.size, lane: ln.lane, laneSince: ln.since, waiting: still(st).waiting, view: view(s, now), ...sum };
  }

  function list() {
    return [...sessions.values()].filter(s => s.events.length).map(info).sort((a, b) => (b.last || 0) - (a.last || 0));
  }
  // Sessions with activity in the last 24 hours: what the team publisher shares.
  function all(now = Date.now()) {
    return [...sessions.values()].filter(s => s.events.length && (s.state.meta.last || 0) >= now - 864e5);
  }

  // Written at most a second after a change, so a session that never goes quiet is still saved.
  function save(s) {
    if (!s.saveTimer) s.saveTimer = setTimeout(write, 1000, s);
  }
  // Temp file and rename (history.js's save), so a crash leaves the old log whole. Synchronous, so a
  // flush on exit can't race a half-done write. A failed save is logged once and tried again.
  function write(s) {
    clearTimeout(s.saveTimer);
    s.saveTimer = null;
    try {
      History.save(cfg.sessionFile(s.id), { id: s.id, events: s.events });
      s.saveFailed = false;
    } catch (e) {
      if (!s.saveFailed) console.error(new Date().toISOString(), 'session not saved, will retry', e.message);
      s.saveFailed = true;
      save(s);
    }
  }
  // Write every pending save now: the server is about to exit.
  function flush() { for (const s of sessions.values()) if (s.saveTimer) write(s); }

  // The server's own 'prior' event (#15) is not in clean()'s allowlist, so a hook can't post one; a saved one
  // is kept on reload with only its finite-number durations, or the history forecast is lost on restart.
  function savedPrior(ev) {
    const d = ev.durations;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    return { sid: ev.sid, kind: 'prior', t: ev.t, durations: Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v === 'number' && isFinite(v))) };
  }

  // Replay one saved session into memory; a file past the retention window is deleted instead.
  // Returns the session, or undefined when there's none to load.
  function loadFile(p, cutoff = Date.now() - cfg.retentionDays * 864e5) {
    try {
      // The file name is the id (a file can't claim another session's id), and each event is filtered
      // like a live one (#45).
      const id = path.basename(p, '.json');
      if (sessions.has(id)) return sessions.get(id);
      if (fs.statSync(p).mtimeMs < cutoff) {
        fs.unlinkSync(p);
        try { fs.unlinkSync(cfg.usageFile(id)); } catch (e) { /* no cache */ }
        try { fs.rmSync(cfg.plansDir(id), { recursive: true, force: true }); } catch (e) { console.error(new Date().toISOString(), 'plans not deleted', e.message); }
        return;
      }
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      const s = newSession(id);
      for (const raw of data.events) {
        const ev = raw && raw.kind === 'prior' ? savedPrior(raw) : clean(raw);
        if (ev) { ev.sid = id; s.events.push(ev); Core.apply(s.state, ev); }
      }
      return s;
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(new Date().toISOString(), 'skipped unreadable session file', p, e.message);
    }
  }

  // Once the port is open, load the rest of the saved sessions one file per turn of the event loop,
  // so the event that started the server and any open page are served meanwhile (#36).
  function loadAll(done) {
    const cutoff = Date.now() - cfg.retentionDays * 864e5;
    const files = fs.readdirSync(cfg.sessionsDir).filter(f => f.endsWith('.json'));
    (function next() {
      const f = files.shift();
      if (!f) return done && done();
      if (!sessions.has(f.slice(0, -5))) loadFile(path.join(cfg.sessionsDir, f), cutoff); // skip one loaded on demand
      setImmediate(next);
    })();
  }

  const KINDS = new Set(Core.KINDS);
  const LISTS = new Set(['todos', 'addBlockedBy', 'addBlocks', 'agents', 'unpriced', 'items']);

  // Keep scalar fields; keep arrays only where an event carries a list (items are flat objects of strings/numbers).
  function clean(ev) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
    if (typeof ev.sid !== 'string' || !KINDS.has(ev.kind)) return null;
    // A plan event is version, decision and time, nothing else: plan text never reaches the event log.
    if (ev.kind === 'plan') {
      if (!Number.isInteger(ev.version) || ev.version < 1 || !Core.PLAN_DECISIONS.hasOwnProperty(ev.decision)) return null;
      return { sid: ev.sid, kind: 'plan', version: ev.version, decision: ev.decision, ...(typeof ev.t === 'number' && { t: ev.t }) };
    }
    // Both can hold a question's or a plan's text, live and in a log an older version saved.
    if (ev.kind === 'tool' && TOOLS.has(ev.name)) ev = { ...ev, summary: null, error: null };
    const out = {};
    for (const [k, v] of Object.entries(ev)) {
      if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
      else if (LISTS.has(k) && Array.isArray(v)) {
        out[k] = v.filter(x => typeof x === 'string' || (x && typeof x === 'object' && !Array.isArray(x)))
          .map(x => typeof x === 'string' ? x : Object.fromEntries(Object.entries(x).filter(([, y]) => y === null || typeof y === 'string' || (typeof y === 'number' && isFinite(y)))));
      }
    }
    return out;
  }

  // Store an event, apply it, tell the listeners (the pages' streams, the publisher) and save the log.
  function record(s, ev) {
    ev.t = ev.t || Date.now();
    s.events.push(ev);
    Core.apply(s.state, ev);
    if (s.events.length > 20000) {
      // Keep every task/agent event, and every answer from the user; thin out the oldest tool events.
      let drop = 5000;
      s.events = s.events.filter(e => !(((e.kind === 'tool' && !TOOLS.has(e.name)) || e.kind === 'tool_start') && drop-- > 0));
    }
    for (const fn of listeners) fn(s, ev);
    save(s);
  }

  // The history's project: the folder name plus a short hash of its full path, so two repos that
  // share a folder name keep separate histories, and the path itself is never stored.
  function historyProject(st) {
    if (!st.meta.project) return null;
    return st.meta.cwd ? st.meta.project + '#' + crypto.createHash('sha256').update(st.meta.cwd).digest('hex').slice(0, 8) : st.meta.project;
  }

  // Completed tasks go to the duration history (#15): durations only.
  function remember(s, finished, t) {
    const project = historyProject(s.state);
    if (!cfg.history || !finished.length || !project) return;
    let hist = History.load(cfg.historyFile);
    if (!hist) { console.error('cockpit: history.json could not be read; not overwriting it'); return; }
    for (const f of finished) hist = History.add(hist, { t, project, agent: f.agent, ms: f.ms }, Date.now(), cfg.historyDays);
    try { History.save(cfg.historyFile, hist); } catch (e) { console.error('cockpit: history not saved: ' + e.message); }
  }

  // One hook event: clean it, record it with the history prior before it.
  // Returns null for a malformed event, else { s, before (the mission before it), planned (this event
  // filed the mission's first task) }.
  function handle(raw) {
    const ev = clean(raw);
    if (!ev) return null;
    const s = get(ev.sid);
    const before = s.state.mission;
    const tasksBefore = Core.missionTasks(s.state, before).length;
    // The session's first mission forecasts from this project's history (#15). Recorded just before
    // the event that can start it, so even a todo list that starts a task at once uses it, and in the
    // session's log, so a replay forecasts as the live page did.
    if (before === 0 && (ev.kind === 'task_create' || ev.kind === 'todo_write') && cfg.history && historyProject(s.state) && !s.state.prior) {
      const hist = History.load(cfg.historyFile);
      const durations = hist && History.prior(hist, historyProject(s.state));
      if (durations) record(s, { sid: s.id, kind: 'prior', durations, t: ev.t });
    }
    record(s, ev);
    remember(s, s.state.finished, ev.t);
    const tasksNow = Core.missionTasks(s.state, s.state.mission).length;
    const planned = tasksNow > 0 && (s.state.mission > before || tasksBefore === 0);
    return { s, before, planned };
  }

  return { get, find, dropEmpty, info, view, list, all, record, handle, loadAll, flush, size: () => sessions.size, values: () => sessions.values(),
    onChange: fn => { listeners.push(fn); } };
}

module.exports = { create };
