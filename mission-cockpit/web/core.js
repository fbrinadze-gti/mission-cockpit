/*
 * Claude Cockpit — shared state core.
 * Turns the normalized event stream (from hooks/hook.js) into dashboard state.
 * Runs in Node (server.js) and in the browser (index.html), so both always agree.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CockpitCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LOG_CAP = 600;
  var LOOP_DEFAULTS = { edits: 6, editMinutes: 10, fails: 3, repeats: 4 };
  var LOOP_WINDOW = 30;

  // opts: {loop: thresholds overriding LOOP_DEFAULTS}, from the
  // server's settings; the page and cli pass what the server sent, so every copy agrees.
  function createState(opts) {
    opts = opts || {};
    var loop = {};
    for (var k in LOOP_DEFAULTS) { var v = opts.loop && opts.loop[k]; loop[k] = typeof v === 'number' && v > 0 ? v : LOOP_DEFAULTS[k]; }
    return {
      opts: { loop: loop, idleMs: typeof opts.idleMs === 'number' && opts.idleMs > 0 ? opts.idleMs : IDLE_MS },
      busy: {},            // agent key -> {iv: [[start, end]], dropped: ms}: when it was making tool calls (#14)
      loops: {},           // agent key -> {kind:'edits'|'fails'|'repeats', text, since} while it goes in circles (#13)
      loopWin: {},         // agent key -> its last LOOP_WINDOW tool calls
      mission: 0,          // current mission (feature) number; 0 = nothing built yet
      missions: [],        // [{n, started, label}]
      tasks: {},           // key "m:id" -> task
      order: [],           // task keys in creation order
      agents: {},          // key -> agent
      agentOrder: [],
      realIds: {},         // Claude Code agent_id -> our agent key
      sent: {},            // agent_id -> 1: its launch result said it runs in the background
      log: [],
      answers: [],         // [{t, task, mission}]: the user answered a question, or approved or sent back a plan
      story: [],           // what happened, for people: see storyAdd
      storyId: 0,
      storyOpen: {},       // 'kind:who' -> its item still going on
      storySeen: {},       // agent key -> {file: 1}: files counted in its open work item
      meta: { label: null, cwd: null, project: null, branch: null, app: null, started: null, last: null, status: 'active' },
      lastPrompt: null,
      tools: 0,
      files: {},
      findings: Object.create(null), // source -> items from `cli.js findings`; a new post replaces its source's
      trouble: {},         // file -> 1 after a failed edit or an edit loop: listed first in a review
      nextAuto: 1,
      marks: [],           // [{t, kind:'err'|'compact', text}] drawn on the Gantt time axis
      waiting: null,       // {t, text, agent} while Claude waits on the operator: the newest wait still open
      covered: [],         // older ones still open under it, oldest first: one at most for main and each known agent
      usage: null,         // session totals so far: {input, output, cacheRead, cacheWrite, cost}
      mainLastAt: null,    // last tool call by the main agent
      openTools: {},       // tool_use_id -> {t, who, agent}: calls started and not yet finished
      doneTools: {},       // tool_use_id -> 1: finished before its start arrived (async hooks race)
      prior: null,         // {agentType: ms, '*': ms}: typical task time from this project's history (#15)
      backAt: 0,           // when the user last sent a prompt or ended a wait
      nudge: null,         // the reminder the last event calls for: {id, agent, min}, see nudgeTrack
      finished: [],        // tasks completed by the last event: [{agent, ms}], for the server's history
      plan: null           // {version, decision, t}: the latest plan; its text is only on the server (plans.js)
    };
  }

  // ---- busy time per agent (#14): tool calls, with gaps under idleMs merged ----
  var IDLE_MS = 60e3, BUSY_CAP = 400;
  function busyAdd(st, who, s, e) {
    var b = st.busy[who] = st.busy[who] || { iv: [], dropped: 0 }, last = b.iv[b.iv.length - 1];
    if (last && s - last[1] < st.opts.idleMs) { last[0] = Math.min(last[0], s); last[1] = Math.max(last[1], e); return; }
    b.iv.push([s, e]);
    if (b.iv.length > BUSY_CAP) { // oldest dropped: its time and span are kept
      var o = b.iv.shift(); b.dropped += o[1] - o[0];
      if (b.droppedFrom == null) b.droppedFrom = o[0];
      b.droppedTo = o[1];
    }
  }

  // Busy time, % and idle gaps (at least idleMs) of one agent inside [from, to].
  function busyStats(st, key, from, to) {
    // ponytail: dropped time counts only in a window covering all of it; a window that cuts through
    // it leaves it out (per-interval history would cost the memory BUSY_CAP saves)
    var b = st.busy[key] || { iv: [], dropped: 0 }, idle = [], cur = from;
    var busyMs = b.dropped && from <= b.droppedFrom && to >= b.droppedTo ? b.dropped : 0;
    b.iv.forEach(function (x) {
      var s = Math.max(x[0], from), e = Math.min(x[1], to);
      if (e < s) return;
      if (s - cur >= st.opts.idleMs) idle.push([cur, s]);
      busyMs += e - s; cur = Math.max(cur, e);
    });
    if (to - cur >= st.opts.idleMs) idle.push([cur, to]);
    busyMs = Math.min(busyMs, Math.max(0, to - from));
    return { busyMs: busyMs, pct: to > from ? Math.round(busyMs / (to - from) * 100) : 0, idle: idle };
  }

  // How many of these agents were busy at each moment: [[t, n]] steps and the peak {n, t}.
  function busyAtOnce(st, keys, from, to) {
    var ev = [];
    keys.forEach(function (k) {
      ((st.busy[k] || {}).iv || []).forEach(function (x) {
        var s = Math.max(x[0], from), e = Math.min(x[1], to);
        if (e > s) ev.push([s, 1], [e, -1]);
      });
    });
    ev.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var n = 0, steps = [], peak = { n: 0, t: from };
    ev.forEach(function (x) {
      n += x[1];
      if (steps.length && steps[steps.length - 1][0] === x[0]) steps[steps.length - 1][1] = n; else steps.push([x[0], n]);
      if (n > peak.n) peak = { n: n, t: x[0] };
    });
    return { steps: steps, peak: peak };
  }

  var MARK_CAP = 300;
  // agent: 'main' or the key of the agent that caused it (#14); marks from older logs have none.
  function pushMark(st, t, kind, text, level, agent) {
    var m = { t: t, kind: kind, text: text };
    if (level) m.level = level;
    if (agent) m.agent = agent;
    st.marks.push(m);
    if (st.marks.length > MARK_CAP) st.marks.splice(0, st.marks.length - MARK_CAP);
  }

  function trunc(s, n) {
    if (s == null) return '';
    s = String(s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  function pushLog(st, t, who, kind, text) {
    st.log.push({ t: t, who: who || 'main', kind: kind, text: text });
    if (st.log.length > LOG_CAP) st.log.splice(0, st.log.length - LOG_CAP);
  }

  var SHELLS = { Bash: 1, PowerShell: 1 };
  // The tools a session can come from, as the page names them. Without a word from the hook it is Claude.
  var APPS = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini', kiro: 'Kiro' };
  function appName(st) { return APPS[st.meta.app] || APPS.claude; }

  // ---- loops (#13): an agent going in circles, read from its last LOOP_WINDOW tool calls ----
  // First match wins: one file edited over and over with no passing run in between; the same
  // command failing run after run (other calls in between are allowed: that is the thrash);
  // the very same call, with the same outcome, again and again.
  function loopCheck(st, w) {
    var L = st.opts.loop, last = w[w.length - 1], i, f;
    var counts = Object.create(null), since = last.t - L.editMinutes * 60000;
    for (i = w.length - 1; i >= 0 && !(SHELLS[w[i].name] && w[i].ok); i--) {
      if (w[i].file && w[i].t >= since) counts[w[i].file] = (counts[w[i].file] || 0) + 1;
    }
    for (f in counts) if (counts[f] >= L.edits) return { kind: 'edits', file: f, text: 'edited ' + f + ' ' + counts[f] + ' times in ' + L.editMinutes + ' min' };
    var nb = null, n = 0;
    for (i = w.length - 1; i >= 0 && !nb; i--) if (SHELLS[w[i].name] && !w[i].ok) nb = w[i];
    if (nb) {
      for (i = w.length - 1; i >= 0; i--) if (SHELLS[w[i].name] && w[i].key === nb.key) { if (w[i].ok) break; n++; }
      if (n >= L.fails) return { kind: 'fails', text: '‘' + trunc(nb.summary, 80) + '’ failed ' + n + ' times in a row' };
    }
    if (w.length < L.repeats || last.file) return null; // edits have their own signal above
    for (i = w.length - L.repeats; i < w.length; i++) if (w[i].name !== last.name || w[i].key !== last.key || w[i].ok !== last.ok) return null;
    return { kind: 'repeats', text: trunc(last.name + ' ' + last.summary, 80) + ' ' + L.repeats + ' times in a row' };
  }

  function loopTrack(st, t, ev, who) {
    if (ev.agent && !agentKeyFor(st, ev.agent)) return; // an unpaired sub-agent's calls are not main's
    var w = st.loopWin[who] = st.loopWin[who] || [];
    w.push({ name: ev.name || 'tool', key: ev.fp || (ev.name + ' ' + (ev.summary || '')), summary: ev.summary || '',
      file: ev.file && ev.ok !== false ? ev.file : null, ok: ev.ok !== false, t: ev.t0 || t }); // t0: a replay's recorded time
    if (w.length > LOOP_WINDOW) w.shift();
    var r = loopCheck(st, w), cur = st.loops[who];
    if (r && r.file) st.trouble[r.file] = 1;
    if (r && (!cur || cur.kind !== r.kind)) {
      st.loops[who] = { kind: r.kind, text: r.text, since: t };
      pushLog(st, t, who, 'warn', 'LOOPING — ' + r.text);
      pushMark(st, t, 'loop', (who === 'main' ? '' : st.agents[who].type + ': ') + 'looping — ' + r.text, null, who);
    } else if (r) cur.text = r.text;
    else if (cur) loopReset(st, t, who, true);
  }

  // A task status change, the agent stopping or the session ending starts its count again.
  function loopReset(st, t, who, keepWindow) {
    if (!keepWindow) delete st.loopWin[who];
    if (st.loops[who]) { delete st.loops[who]; pushLog(st, t, who, 'sys', 'LOOP CLEARED'); }
  }

  function missionTasks(st, m) {
    var out = [];
    for (var i = 0; i < st.order.length; i++) {
      var tk = st.tasks[st.order[i]];
      if (tk && tk.mission === m && !tk.deleted) out.push(tk);
    }
    return out;
  }

  function startMission(st, t) {
    // asked: when the request behind it was sent. One sent before the last mission was over began that one, or came mid-work.
    var over = missionTasks(st, st.mission).reduce(function (a, tk) { return Math.max(a, tk.done || 0); }, 0), sent = st.meta.promptAt;
    st.mission += 1;
    st.missions.push({ n: st.mission, started: t, asked: sent > over && sent <= t ? sent : t, label: st.lastPrompt || st.meta.label || ('Mission ' + st.mission), usageAtStart: st.usage });
    pushLog(st, t, 'main', 'mission', 'MISSION ' + st.mission + ' START — ' + trunc(st.missions[st.missions.length - 1].label, 90));
  }

  // 'done' once every task of mission n is complete; 'live' for the newest mission while the
  // session can still work on it; '' for an earlier mission left unfinished.
  function missionState(st, n) {
    var ts = missionTasks(st, n);
    if (ts.length && ts.every(function (x) { return x.status === 'completed'; })) return 'done';
    return n === st.mission && st.meta.status !== 'ended' ? 'live' : '';
  }

  // Mission tabs for a long session (#96): up to 3 stay inline; past that, finished ones go on a shelf, newest first.
  function missionTabs(st) {
    var all = st.missions.map(function (m) { return m.n; });
    if (all.length <= 3) return { inline: all, shelf: [] };
    var done = all.filter(function (n) { return missionState(st, n) === 'done'; });
    return { inline: all.filter(function (n) { return done.indexOf(n) < 0; }), shelf: done.reverse() };
  }

  // The tab icon's status dot: waiting on you, or the mission done.
  function iconState(st) {
    if (st.waiting) return 'waiting';
    return st.mission && missionState(st, st.mission) === 'done' ? 'done' : null;
  }

  // Which lane a session sits in on ALL SESSIONS (#75), and since when (ms). Exactly one of
  // needs / done / working / idle, checked in that order; a session with no tasks is idle.
  function lane(st, now) {
    var last = st.meta.last || 0, done = st.mission && missionState(st, st.mission) === 'done';
    if (st.waiting) return { lane: 'needs', since: st.waiting.t };
    if (st.meta.status === 'ended' || done) {
      var end = done ? missionTasks(st, st.mission).reduce(function (a, tk) { return Math.max(a, tk.done || 0); }, 0) : 0;
      return { lane: 'done', since: end || last };
    }
    if (statusAt(st, now) === 'active') {
      var since = last;
      for (var k in st.agents) if (st.agents[k].status === 'running' && st.agents[k].started < since) since = st.agents[k].started;
      return { lane: 'working', since: since };
    }
    return { lane: 'idle', since: last };
  }

  // ---- one state per session (v1.14.0): the session list, the shared clock and phone alerts read this ----
  var WAIT_GONE_MS = 2 * 3600e3, LINE_MAX = 140;
  var ASK_LINE = { question: ' asked you a question', plan: ' wants you to review a plan', permission: ' asked for your permission' };
  var LOOP_LINE = { fails: 'The same command has failed # times', edits: 'The same file was edited # times in @ minutes', repeats: 'The same call was made # times in a row' };

  // {state: question|plan|permission|stuck|working|turn|done, line, since, holds, start, finish}. card: the open
  // question or plan card, or null. line is a task's subject or a fixed sentence, never a prompt (so no
  // session or mission label), question, path or command: /api/v1 returns it. A false "needs you" or "stuck"
  // is the worst failure, so whatever is in doubt reads "turn". "turn" therefore does not mean Claude finished.
  function sessionView(st, now, card) {
    // A wait nobody can answer from here may be long gone: a prompt closed with Esc, a computer that slept. It hides
    // neither a younger one nor the work that went on after it.
    var w = card ? st.waiting : openWaits(st).filter(function (x) { return now - x.t < WAIT_GONE_MS; }).pop();
    if (!card && !w && st.waiting) st = Object.assign({}, st, { waiting: null, covered: [], meta: Object.assign({}, st.meta, { status: 'active' }) });
    var last = st.meta.last || 0, eta = st.meta.status === 'ended' ? null : forecast(st, st.mission, now).eta;
    function view(state, since, line, holds) {
      line = visible(String(line).replace(/[\t\r\n ]+/g, ' ').trim());
      return { state: state, line: trunc(line, LINE_MAX), since: since, holds: holds || 0, start: st.meta.started, finish: eta };
    }
    if (card || w) {
      var kind = card ? (card.tool === 'ExitPlanMode' ? 'plan' : 'question') : asks({ waiting: w }) || 'permission';
      var since = card && (!w || (card.agent || null) !== (w.agent || null)) ? card.t : w.t;
      return view(kind, since, storyWho(st, 'main') + ASK_LINE[kind], heldUp(st, taskOf(card || w, st)));
    }
    var ln = lane(st, now);
    if (st.meta.status === 'ended') return view('done', ln.since, 'Session ended');

    var open = missionTasks(st, st.mission).filter(function (tk) { return tk.status === 'in_progress'; })
      .sort(function (a, b) { return b.started - a.started; });
    // A session only just opened, resumed or compacted by hand has nothing going on until something happens.
    var live = statusAt(st, now) === 'active' && !st.meta.fresh;
    // Agents in the background keep working after Claude's own turn ends: only ones that really started (a
    // denied launch never did).
    var agents = now - last > HUNG_MS ? [] : st.agentOrder.map(function (k) { return st.agents[k]; })
      .filter(function (a) { return a.realId && background(st, a); });
    if (live) {
      // Only a real loop is "stuck". A sub-agent's counts while it is running and was heard from lately.
      var who = Object.keys(st.loops).filter(function (k) {
        var a = st.agents[k];
        return k === 'main' || (a.status === 'running' && now - (a.lastAt || a.started) <= HUNG_MS);
      })[0];
      if (who) {
        var loop = st.loops[who], n = /^.* (\d+) times in /.exec(loop.text); // the last one: a command can hold such words itself
        return view('stuck', loop.since, LOOP_LINE[loop.kind].replace('#', n ? n[1] : 'several').replace('@', st.opts.loop.editMinutes));
      }
      // Silence alone proves nothing: with no call open and no agent running, in front of Claude or behind it, it is
      // your turn, or the mission is finished and its Stop never came.
      var busy = st.agentOrder.some(function (k) { return st.agents[k].realId && st.agents[k].status === 'running'; });
      var called = Object.keys(st.openTools).some(function (id) { return now - st.openTools[id].t <= HUNG_MS; });
      if (!busy && !called && now - last >= STALL_MS) return ln.lane === 'done' ? view('done', ln.since, 'Mission finished') : view('turn', last, 'Nothing has happened for 5 minutes');
    }
    if (live || agents.length) {
      var began = agents.reduce(function (a, ag) { return Math.min(a, ag.started); }, ln.lane === 'working' ? ln.since : last);
      return view('working', began, (open[0] && open[0].subject) || storyWho(st, 'main') + ' is working');
    }
    return ln.lane === 'done' ? view('done', ln.since, 'Mission finished') : view('turn', last, 'Your turn');
  }

  // Every wait still open, the newest last.
  function openWaits(st) { return st.waiting ? st.covered.concat(st.waiting) : []; }
  // Ends the waits that match; the newest one left shows again.
  function endWaits(st, over) {
    st.covered = openWaits(st).filter(function (w) { return !over(w); });
    st.waiting = st.covered.pop() || null;
  }
  // A wait, the newest unless w names one, is over though no event has said so, as after Esc on a question: the server
  // knows by its card, and its list tells the page. Nothing happens when w is not open any more.
  function dropWait(st, t, w) {
    var had = openWaits(st);
    w = w || st.waiting;
    if (had.indexOf(w) < 0) return;
    endWaits(st, function (x) { return x === w; });
    if (st.meta.status === 'waiting' && !st.waiting) st.meta.status = 'idle';
    storyWaits(st, t, had);
  }

  // Running apart from Claude's own turn: a background agent, or one that such an agent launched.
  function background(st, ag) { return !!ag && ag.status === 'running' && (ag.bg || background(st, st.agents[ag.parent])); }
  // At the end of a turn only a background agent's calls are still running, plus those keep() names.
  function dropCalls(st, keep) {
    for (var id in st.openTools) {
      var o = st.openTools[id];
      if (!keep(o) && !background(st, st.agents[agentKeyFor(st, o.agent)])) delete st.openTools[id];
    }
  }
  // Agents that can no longer be running, without the "finished" line of one that returned.
  function retire(st, t, keep) {
    st.agentOrder.forEach(function (k) {
      var ag = st.agents[k];
      if (ag.status !== 'running' || keep(ag)) return;
      ag.status = 'done'; ag.stopped = ag.quit = t; ag.retired = true;
      storyClose(st, t, 'work', k);
      loopReset(st, t, k);
    });
  }

  // How many unfinished tasks wait, directly or not, on this one.
  function heldUp(st, key) {
    var seen = Object.create(null), n = 0, todo = [key], tk;
    seen[key] = 1;
    while ((tk = st && st.tasks && st.tasks[todo.pop()])) {
      (tk.blocks || []).forEach(function (k) {
        var b = st.tasks[k];
        if (seen[k] || !b || b.deleted || b.status === 'completed') return;
        seen[k] = 1; n++; todo.push(k);
      });
    }
    return n;
  }
  // The task the asking agent is on: its newest one in progress, or an agent's only task. null when unknown.
  function taskOf(card, st) {
    if (!card || !st || !st.tasks) return null;
    var who = card.agent ? st.realIds[card.agent] : 'main', ag = st.agents[who], best = null;
    if (!who) return null;
    st.order.forEach(function (k) {
      var tk = st.tasks[k], on = st.agents[tk.agentKey];
      if (tk.deleted || tk.status !== 'in_progress' || (on && on.status === 'running' ? on.key : 'main') !== who) return;
      if (!best || tk.started >= best.started) best = tk;
    });
    return best ? best.key : ag && ag.tasks.length === 1 ? ag.tasks[0] : null;
  }
  // What a state's "waiting on you" is about, when it is something this page could answer. A permission never is.
  function asks(st) {
    var text = st && st.waiting && st.waiting.text || '';
    if (text === 'Claude asked you a question' || /permission to use AskUserQuestion\b/.test(text)) return 'question';
    return text === 'Claude wants you to review a plan' || /permission to use ExitPlanMode\b/.test(text) ? 'plan' : null;
  }
  // Desktop notifications (#60): what is worth interrupting the operator for, keyed so each is sent once.
  function alertsFor(st) {
    var out = [];
    if (st.waiting) out.push({ key: 'w:' + st.waiting.t, title: 'Claude needs you', body: st.waiting.text });
    st.marks.forEach(function (k) { if (k.kind === 'loop') out.push({ key: 'l:' + k.t, title: 'Agent looping', body: k.text }); });
    st.missions.forEach(function (m) { if (missionState(st, m.n) === 'done') out.push({ key: 'd:' + m.n, title: 'Mission done', body: m.label }); });
    return out;
  }

  // A new mission (feature) begins when tasks are created after every task of the
  // current mission is finished. The very first task or agent starts mission 1.
  function maybeStartMission(st, t, kind) {
    if (st.mission === 0) return startMission(st, t);
    if ((kind === 'task_create' || kind === 'todo_write') && missionState(st, st.mission) === 'done') startMission(st, t);
  }

  function findTask(st, id) {
    id = String(id);
    for (var m = st.mission; m >= 1; m--) {
      var k = m + ':' + id;
      if (st.tasks[k]) return st.tasks[k];
    }
    return null;
  }

  function newTask(st, id, t, subject) {
    var m = st.mission || 1;
    if (!st.mission) startMission(st, t);
    var key = m + ':' + id;
    var tk = {
      key: key, id: String(id), mission: m, subject: subject || ('Task #' + id), description: '', activeForm: '',
      status: 'pending', created: t, started: null, done: null, blockedBy: [], blocks: [], owner: null, agentKey: null, deleted: false,
      report: null // what its agent says about it: { text, progress: [3, 5] | null, concern | null, t, who }
    };
    st.tasks[key] = tk;
    st.order.push(key);
    var n = parseInt(id, 10);
    if (!isNaN(n) && n >= st.nextAuto) st.nextAuto = n + 1;
    return tk;
  }

  function link(st, blocker, blocked) {
    if (!blocker || !blocked || blocker === blocked) return;
    if (blocked.blockedBy.indexOf(blocker.key) < 0) blocked.blockedBy.push(blocker.key);
    if (blocker.blocks.indexOf(blocked.key) < 0) blocker.blocks.push(blocked.key);
  }

  function setStatus(st, tk, status, t, who) {
    if (!status || status === tk.status) return;
    loopReset(st, t, who || 'main');
    if (status === 'deleted') { tk.deleted = true; pushLog(st, t, who, 'task', 'TASK #' + tk.id + ' REMOVED'); return; }
    if (tk.status === 'completed') tk.report = null; // reopened: what was said about it is over
    if (status === 'in_progress') { tk.started = tk.started || t; tk.done = null; }
    if (status === 'completed') {
      if (!tk.recorded && tk.started && t > tk.started) { tk.recorded = true; st.finished.push({ agent: taskAgentType(st, tk), ms: t - tk.started }); }
      tk.started = tk.started || t; tk.done = t;
    }
    if (status === 'pending') { tk.done = null; }
    tk.status = status;
    // Plan vs. actual (#15): the forecast is frozen when a task first starts, the mission's ETA when its first task does.
    if (status === 'in_progress' && tk.predicted == null) {
      var ei = estimateInfo(st, tk.mission, t, tk), ms = st.missions[tk.mission - 1];
      tk.predicted = ei.ms; tk.basis = ei.basis;
      if (ms && ms.etaAtStart == null) { ms.firstStart = t; ms.etaAtStart = forecast(st, tk.mission, t).eta; }
    }
    pushLog(st, t, who, 'task', 'TASK #' + tk.id + ' → ' + status.replace('_', ' ').toUpperCase() + '  ' + trunc(tk.subject, 70));
  }

  // The agent's own words on its task. A new report replaces all of the last one; progress or a concern alone changes only itself.
  function takeReport(st, tk, ev, t, who) {
    if (typeof ev.report === 'string' && ev.report) {
      tk.report = { text: ev.report, progress: null, concern: null, t: t, who: who };
      pushLog(st, t, who, 'task', 'TASK #' + tk.id + ' REPORT  “' + ev.report + '”');
    }
    if (!tk.report) return;
    var p = /^(\d+)\/(\d+)$/.exec(ev.progress);
    if (p) tk.report.progress = [+p[1], +p[2]];
    if (typeof ev.concern === 'string') tk.report.concern = ev.concern || null;
  }
  // An agent at work whose task has gone without a TaskUpdate for NUDGE_MS and NUDGE_CALLS of its own calls is
  // reminded, once per update. Calls count too, so that one long build is not taken for neglect.
  var NUDGE_MS = 10 * 60e3, NUDGE_CALLS = 5;
  function nudgeTrack(st, t, who, looped) {
    var tk = st.tasks[storyTask(st, who)], told = tk && tk.status === 'in_progress' && tk.told; // no told: a todo list or a plan
    if (!told || ownerKey(st, tk) !== who) return; // storyTask also gives a reviewer the task its launch text names
    // ponytail: one clock for all agents, so an answer to one gives the others a new 10 minutes too.
    var from = Math.max(told.t, st.backAt); // time spent waiting for the user is not neglect
    told.calls += 1;
    if (told.nudged || looped || told.calls < NUDGE_CALLS || t - from < NUDGE_MS) return; // a loop warning goes first
    told.nudged = true;
    st.nudge = { id: tk.id, agent: who === 'main' ? who : st.agents[who].type, min: Math.floor((t - from) / 60e3) };
  }
  // The same report again is not news.
  function sameReport(a, b) { return !!a && a.text === b.text && a.concern === b.concern && String(a.progress) === String(b.progress); }

  function agentKeyFor(st, realId) {
    return realId ? (st.realIds[realId] || null) : null;
  }

  function linkAgentTask(st, ag, tk) {
    if (!ag || !tk) return;
    if (ag.tasks.indexOf(tk.key) < 0) ag.tasks.push(tk.key);
    if (!tk.agentKey) tk.agentKey = ag.key;
  }

  function newAgent(st, t, type, desc, parent) {
    var idx = st.agentOrder.length, key = 'A' + (idx + 1);
    var ag = { key: key, realId: null, type: type || 'agent', desc: desc || type || 'agent', status: 'running', launched: t, started: t, stopped: null,
      tools: 0, lastTool: null, tasks: [], parent: parent || 'main', bg: false, idx: idx };
    st.agents[key] = ag;
    st.agentOrder.push(key);
    return ag;
  }

  // An agent finishing: its status, end time and a Comms line; a failure is marked on the time axis too.
  function endAgent(st, t, ag, failed, error) {
    ag.status = failed ? 'failed' : 'done'; ag.stopped = t;
    if (!failed) return pushLog(st, t, ag.key, 'agent', 'RETURN ' + ag.type.toUpperCase() + ' — ' + trunc(ag.desc, 80));
    pushLog(st, t, ag.key, 'err', 'FAILED ' + ag.type.toUpperCase() + ' — ' + trunc(error || ag.desc, 100));
    pushMark(st, t, 'err', ag.type + ' failed: ' + trunc(error || ag.desc, 100), null, ag.key);
  }

  // The folder's name, except that <repo>/.claude/worktrees/<name>[/...] (a worktree session or a
  // sub-agent's worktree) is named after <repo>: a session started there, or compacted while Claude
  // worked there, would otherwise be listed under the worktree (#29).
  function projectName(cwd) {
    var parts = String(cwd).split(/[\\/]/).filter(Boolean);
    for (var i = 1; i < parts.length - 2; i++) if (parts[i] === '.claude' && parts[i + 1] === 'worktrees') { parts = parts.slice(0, i); break; }
    return parts.pop() || String(cwd);
  }

  // An edited file as a PR reader sees it: a worktree path (.claude/worktrees/<name>/...) becomes
  // repo-relative, and a file outside the project (the hook keeps those absolute) is null, so the
  // summary counts it instead of naming a local folder (#31).
  function repoPath(f) {
    f = String(f).replace(/\\/g, '/');
    return /^([a-z]:)?\//i.test(f) ? null : f.replace(/^\.claude\/worktrees\/[^/]+\//, '');
  }

  // Changed files under the task that edited them, for review (v1.13.0). files: [{ file }] relative to
  // the repository root; where: {root, base} from changes.read, to bring the hook's paths (relative to
  // the session's folder, or absolute outside it) to the same form.
  // -> [{ task: {key, id, mission, subject} | null, files: [{ file, shared, findings? }] }], null last.
  function changesByTask(st, files, where) {
    where = where || {};
    var root = String(where.root || '').replace(/\\/g, '/').replace(/\/$/, ''), win = /^[a-z]:/i.test(root);
    var fold = function (p) { return win ? p.toLowerCase() : p; };
    // null for an absolute path outside the repository
    function inRepo(p, base) {
      p = String(p).replace(/\\/g, '/').replace(/^(\.\/)+/, '');
      if (/^([a-z]:)?\//i.test(p)) {
        if (!root || fold(p).indexOf(fold(root) + '/') !== 0) return null;
        p = p.slice(root.length + 1); base = '';
      }
      return (base || '') + p.replace(/^\.claude\/worktrees\/[^/]+\//, '');
    }
    var rows = Object.create(null), list = [];
    function row(name) {
      var k = fold(name);
      if (!rows[k]) list.push(rows[k] = { file: name, editors: [], findings: [], trouble: false });
      return rows[k];
    }
    files.forEach(function (f) { row(f.file); });
    Object.keys(st.findings).forEach(function (src) {
      st.findings[src].forEach(function (x) {
        var r = row(inRepo(x.file, '') || String(x.file).split(/[\\/]/).pop());
        r.findings.push({ source: src, line: x.line, severity: x.severity, text: x.text });
        r.trouble = true;
      });
    });
    st.order.forEach(function (key) {
      var tk = st.tasks[key];
      if (!tk || tk.deleted) return;
      Object.keys(tk.touched || {}).forEach(function (p) {
        var name = inRepo(p, where.base), r = name && rows[fold(name)];
        if (!r || !tk.touched[p].edits) return;
        var e = r.editors.filter(function (x) { return x.tk === tk; })[0];
        if (!e) r.editors.push({ tk: tk, last: tk.touched[p].last });
        else e.last = Math.max(e.last, tk.touched[p].last);
      });
    });
    Object.keys(st.trouble).forEach(function (p) { var name = inRepo(p, where.base), r = name && rows[fold(name)]; if (r) r.trouble = true; });
    list.sort(function (a, b) { return (b.trouble - a.trouble) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0); });
    var groups = st.order.map(function (key) { return { key: key, files: [] }; }), none = [], by = Object.create(null);
    groups.forEach(function (g) { by[g.key] = g; });
    list.forEach(function (r) {
      var last = r.editors.reduce(function (a, e) { return !a || e.last >= a.last ? e : a; }, null);
      function entry(mine) {
        var out = { file: r.file, shared: r.editors.length > 1 };
        if (mine && r.findings.length) out.findings = r.findings;
        return out;
      }
      if (!last) none.push(entry(true));
      r.editors.forEach(function (e) { by[e.tk.key].files.push(entry(e === last)); });
    });
    var out = groups.filter(function (g) { return g.files.length; }).map(function (g) {
      var tk = st.tasks[g.key];
      return { task: { key: tk.key, id: tk.id, mission: tk.mission, subject: tk.subject }, files: g.files };
    });
    if (none.length) out.push({ task: null, files: none });
    return out;
  }

  // A started agent takes the first unpaired running launch of its type, else of any type, else a row of its own.
  function claim(st, t, id, type) {
    var free = st.agentOrder.map(function (k) { return st.agents[k]; }).filter(function (a) { return !a.realId && a.status === 'running'; });
    var match = free.filter(function (a) { return !type || a.type === type; })[0] || free[0];
    if (!match) match = newAgent(st, t, type, type, 'main');
    match.realId = id;
    if (id) st.realIds[id] = match.key;
    if (st.sent[id]) match.bg = true; // its launch result came first
  }

  // The launch result names its agent, which beats pairing by start order: give that id to
  // the launch, take it from any row that guessed it, and re-pair the id the launch held.
  function bindLaunch(st, t, desc, id) {
    var row = null;
    for (var i = 0; i < st.agentOrder.length && !row; i++) {
      var a = st.agents[st.agentOrder[i]];
      if (a.desc === desc && a.status === 'running' && !a.bound) row = a;
    }
    if (!row) return;
    row.bound = true;
    if (row.realId === id) return;
    var prev = row.realId, holder = st.agents[st.realIds[id]];
    if (holder) holder.realId = null;
    row.realId = id;
    st.realIds[id] = row.key;
    if (prev) claim(st, t, prev, row.type);
  }

  // Every event kind the server takes from the hook or the page; it refuses anything else. A stored
  // log also holds 'prior', which only the server records (#15).
  var KINDS = ['session_start', 'prompt', 'agent_launch', 'task_create', 'task_update', 'todo_write',
    'agent_result', 'agent_start', 'agent_stop', 'tool', 'stop', 'interrupt', 'session_end', 'waiting', 'compact', 'usage', 'tool_start', 'plan', 'findings'];
  var PLAN_DECISIONS = { shown: 'Claude showed plan version ', approved: 'You approved plan version ', sentback: 'You sent back plan version ' };
  var PASSIVE = { findings: 1, stop: 1, interrupt: 1, session_end: 1, usage: 1, waiting: 1, tool_start: 1, prior: 1, plan: 1 };
  var TASK_REF = /\b(?:task|tasks)\s*#?\s*(\d+)\b|#(\d+)\b/gi;

  function apply(st, ev) {
    var t = ev.t || Date.now();
    var who = agentKeyFor(st, ev.agent) || 'main';
    if (ev.kind === 'budget') return; // budgets were removed (#72); an older saved log may still hold one
    st.finished = [];
    st.nudge = null;
    if (ev.kind === 'waiting' && st.meta.status === 'ended') return st; // a notice that lands late: nobody is left to answer
    st.meta.started = st.meta.started || t;
    st.meta.last = t;
    var before = storyBefore(st, ev, t);
    // Claude Code's own helper agents report a stop we never saw start, also after the turn is over.
    var ended = ev.kind === 'agent_stop' && st.agents[agentKeyFor(st, ev.agent_id)];
    // A call reported late, from before the turn ended, says nothing about now.
    var old = (ev.kind === 'tool' || ev.kind === 'tool_start') && t < st.meta.overAt && !background(st, st.agents[who]);
    var stray = old || (ev.kind === 'agent_stop' && (!ended || !!ended.retired));
    // A sign of work from whoever asked clears "waiting on you". Usage arrives with Stop, so it leaves the status alone.
    if (!PASSIVE[ev.kind] && !old && st.meta.status !== 'ended') {
      // Start and stop name their agent agent_id; on agent_result that is the child, and main is the one moving.
      var actor = ev.agent || ((ev.kind === 'agent_start' || ev.kind === 'agent_stop') && ev.agent_id) || null;
      endWaits(st, function (w) { return actor === w.agent || ev.kind === 'prompt'; }); // a prompt: the user is back
      if (ev.kind === 'prompt' || openWaits(st).length < before.waits.length) st.backAt = t;
      if (!st.waiting && (!stray || st.meta.status === 'waiting')) st.meta.status = 'active';
    }
    // Opened, resumed or compacted by hand, and nothing since: see sessionView. An automatic compaction is mid-turn.
    if (!PASSIVE[ev.kind] && !stray) st.meta.fresh = ev.kind === 'session_start' ? ev.source !== 'compact' || !!st.meta.fresh
      : ev.kind === 'compact' && ev.trigger === 'manual';

    switch (ev.kind) {
      case 'prior': { // recorded by the server, never posted by the hook (not in KINDS)
        if (ev.durations && typeof ev.durations === 'object' && !Array.isArray(ev.durations)) st.prior = ev.durations;
        break;
      }
      case 'session_start': {
        if (ev.cwd) { st.meta.cwd = ev.cwd; st.meta.project = projectName(ev.cwd); }
        if (ev.branch) st.meta.branch = ev.branch;
        if (typeof ev.app === 'string' && Object.prototype.hasOwnProperty.call(APPS, ev.app)) st.meta.app = ev.app;
        // The first start wins: a resume or compaction later reports a newer commit and maybe another folder.
        if (ev.head && !st.meta.head) { st.meta.head = ev.head; st.meta.headCwd = ev.root || ev.cwd; }
        // A new start (e.g. a resumed session) lifts "ended"; isActive would otherwise refuse it for good.
        st.meta.status = 'active';
        // A resume runs in a new process: nothing that was asked or running before it still is.
        if (ev.source === 'resume') {
          st.waiting = null; st.covered = [];
          st.openTools = {};
          loopReset(st, t, 'main');
          retire(st, t, function () { return false; });
        }
        pushLog(st, t, 'main', 'sys', 'SESSION ' + (ev.source || 'start').toUpperCase() + (st.meta.project ? ' — ' + st.meta.project : '') + (ev.branch ? ' @ ' + ev.branch : ''));
        break;
      }
      case 'prompt': {
        st.lastPrompt = trunc(ev.text, 200);
        st.meta.promptAt = t;
        // Every loop starts its count again: an interrupted one is over. No agent is retired: a message sent mid-work
        // arrives here too, while they run.
        Object.keys(st.loops).forEach(function (k) { loopReset(st, t, k); });
        if (!st.meta.label) st.meta.label = st.lastPrompt;
        pushLog(st, t, 'user', 'prompt', '» ' + trunc(ev.text, 160));
        break;
      }
      case 'task_create': {
        maybeStartMission(st, t, 'task_create');
        var id = ev.id != null && ev.id !== '' ? String(ev.id) : String(st.nextAuto);
        var tk = st.tasks[st.mission + ':' + id] || newTask(st, id, t, ev.subject);
        tk.subject = ev.subject || tk.subject;
        tk.description = ev.description || tk.description;
        tk.activeForm = ev.activeForm || tk.activeForm;
        if (ev.agent && agentKeyFor(st, ev.agent)) tk.owner = tk.owner || st.agents[agentKeyFor(st, ev.agent)].desc;
        pushLog(st, t, who, 'task', 'TASK #' + tk.id + ' FILED  ' + trunc(tk.subject, 80));
        break;
      }
      case 'task_update': {
        if (ev.id == null) break;
        var tu = findTask(st, ev.id) || newTask(st, String(ev.id), t, ev.subject);
        if (ev.subject) tu.subject = ev.subject;
        if (ev.description) tu.description = ev.description;
        if (ev.activeForm) tu.activeForm = ev.activeForm;
        if (ev.owner) tu.owner = ev.owner;
        (ev.addBlockedBy || []).forEach(function (b) { link(st, findTask(st, b) || newTask(st, String(b), t), tu); });
        (ev.addBlocks || []).forEach(function (b) { link(st, tu, findTask(st, b) || newTask(st, String(b), t)); });
        var ak = agentKeyFor(st, ev.agent);
        if (ak && ev.status === 'in_progress') linkAgentTask(st, st.agents[ak], tu);
        setStatus(st, tu, ev.status, t, who);
        takeReport(st, tu, ev, t, who);
        tu.told = { t: t, calls: 0, nudged: false };
        if ((ev.addBlockedBy || []).length) pushLog(st, t, who, 'dep', 'TASK #' + tu.id + ' WAITS ON #' + ev.addBlockedBy.join(', #'));
        if ((ev.addBlocks || []).length) pushLog(st, t, who, 'dep', 'TASK #' + tu.id + ' BLOCKS #' + ev.addBlocks.join(', #'));
        break;
      }
      case 'todo_write': {
        var todos = ev.todos || [];
        var cur = missionTasks(st, st.mission);
        var known = cur.some(function (x) { return todos.some(function (td) { return td.content === x.subject; }); });
        if (!known) maybeStartMission(st, t, 'todo_write');
        cur = missionTasks(st, st.mission);
        var seen = {};
        todos.forEach(function (td, i) {
          var ex = null;
          for (var j = 0; j < cur.length; j++) if (cur[j].subject === td.content) { ex = cur[j]; break; }
          if (!ex) { ex = newTask(st, 'T' + (st.order.length + 1), t, td.content); pushLog(st, t, who, 'task', 'TODO FILED  ' + trunc(td.content, 80)); }
          ex.activeForm = td.activeForm || ex.activeForm;
          seen[ex.key] = 1;
          setStatus(st, ex, td.status, t, who);
        });
        cur.forEach(function (x) { if (!seen[x.key] && x.status !== 'completed') x.deleted = true; });
        break;
      }
      case 'agent_launch': {
        if (st.mission === 0) startMission(st, t);
        var ag = newAgent(st, t, ev.type, ev.desc, who);
        ag.bg = !!ev.bg;
        var text = (ev.desc || '') + ' ' + (ev.prompt || '');
        var mt; TASK_REF.lastIndex = 0;
        while ((mt = TASK_REF.exec(text))) {
          var ref = st.tasks[st.mission + ':' + (mt[1] || mt[2])]; // this mission only: an old #N is someone else's work (#96)
          if (ref) linkAgentTask(st, ag, ref);
        }
        pushLog(st, t, who, 'agent', 'LAUNCH ' + ag.type.toUpperCase() + ' — ' + trunc(ag.desc, 80) + (ag.tasks.length ? '  [#' + ag.tasks.map(function (k) { return st.tasks[k].id; }).join(' #') + ']' : ''));
        break;
      }
      case 'agent_start':
        if (!(ev.agent_id && st.realIds[ev.agent_id])) claim(st, t, ev.agent_id, ev.agent_type); // a launch result may have paired it already
        break;
      case 'agent_stop': {
        var sk = agentKeyFor(st, ev.agent_id);
        for (var oid in st.openTools) { var ot = st.openTools[oid]; if ((sk && ot.who === sk) || (ev.agent_id && ot.agent === ev.agent_id)) delete st.openTools[oid]; }
        if (sk) {
          loopReset(st, t, sk);
          if (st.agents[sk].status !== 'done') endAgent(st, t, st.agents[sk]);
        }
        break;
      }
      case 'agent_result': {
        if (ev.agent_id) bindLaunch(st, t, ev.desc, ev.agent_id);
        if (ev.bg && ev.ok !== false) { // a background launch returning is not the agent finishing
          if (ev.agent_id) st.sent[ev.agent_id] = 1;
          var sent = st.agents[agentKeyFor(st, ev.agent_id)] || st.agentOrder.map(function (k) { return st.agents[k]; })
            .filter(function (a) { return a.status === 'running' && a.desc === ev.desc; }).pop();
          if (sent) sent.bg = true; // also when Claude Code moved it there by itself
          break;
        }
        for (var r = st.agentOrder.length - 1; r >= 0; r--) {
          var ra = st.agents[st.agentOrder[r]];
          if (ra.status === 'running' && (!ev.desc || ra.desc === ev.desc)) {
            loopReset(st, t, ra.key);
            endAgent(st, t, ra, ev.ok === false, ev.error);
            break;
          }
        }
        break;
      }
      case 'tool_start': {
        if (!ev.id || old) break;
        if (st.doneTools[ev.id]) { delete st.doneTools[ev.id]; break; }
        st.openTools[ev.id] = { t: t, who: who, agent: ev.agent || null };
        break;
      }
      case 'tool': {
        var open = ev.id && st.openTools[ev.id];
        if (!(ev.agent && !agentKeyFor(st, ev.agent))) busyAdd(st, who, open ? open.t : t, t); // an unpaired sub-agent's calls are not main's
        if (ev.id) { if (open) delete st.openTools[ev.id]; else st.doneTools[ev.id] = 1; }
        st.tools += 1;
        if (ev.file && ev.ok !== false) st.files[ev.file] = t;
        if (ev.file && ev.ok === false) st.trouble[ev.file] = 1;
        var fp = ev.file || ev.path;
        if (fp && ev.ok !== false) {
          // ponytail: credited to every task its owner has in progress; main running two tasks at once gets it on both (no finer signal).
          Object.keys(st.tasks).forEach(function (k) {
            var tk = st.tasks[k];
            if (tk.deleted || tk.status !== 'in_progress' || ownerKey(st, tk) !== who) return;
            var tt = tk.touched = tk.touched || {};
            var f = tt[fp] = tt[fp] || { reads: 0, edits: 0, last: 0 };
            if (ev.file) f.edits += 1; else f.reads += 1;
            f.last = t;
          });
        }
        if (who !== 'main' && st.agents[who]) { st.agents[who].tools += 1; st.agents[who].lastTool = ev.name + ' ' + (ev.summary || ''); st.agents[who].lastAt = t; }
        else { st.mainLast = ev.name + ' ' + (ev.summary || ''); st.mainLastAt = t; }
        var failText = (ev.name || 'tool') + ' failed' + (ev.error ? ': ' + trunc(ev.error, 120) : '');
        pushLog(st, t, who, ev.ok === false ? 'err' : 'tool', ev.ok === false ? failText : (ev.name || 'tool') + '  ' + trunc(ev.summary || '', 140));
        if (ev.ok === false) pushMark(st, t, 'err', failText, null, who);
        var wasLoop = st.loops[who];
        loopTrack(st, t, ev, who);
        if (!old && (!ev.agent || agentKeyFor(st, ev.agent))) nudgeTrack(st, t, who, !!st.loops[who] && st.loops[who] !== wasLoop);
        // These two succeed only once the user has answered, on the page or in the terminal.
        if (ev.ok !== false && !ev.unanswered && (ev.name === 'AskUserQuestion' || ev.name === 'ExitPlanMode')) answered(st, t, ev.agent || null);
        break;
      }
      case 'findings': {
        var src = trunc(ev.source, 60) || 'findings';
        st.findings[src] = (Array.isArray(ev.items) ? ev.items : []).filter(function (x) { return x && typeof x.file === 'string'; }).slice(0, 500);
        pushLog(st, t, 'main', 'sys', 'FINDINGS ' + st.findings[src].length + ' \u2014 ' + src);
        break;
      }
      case 'waiting': {
        st.meta.status = 'waiting';
        // Seconds after a question or a plan, Claude Code announces the same prompt again without naming it.
        if (st.waiting && ev.text === 'Claude needs your permission' && (!ev.agent || before.waits.some(function (x) { return x.agent === ev.agent; }))) break;
        // The Notification names no agent, so the latest long call still open says who is asking.
        // ponytail: Edit and Write post no start event, so a sub-agent's prompt for one counts as main's (or as
        // whoever's long call is open); so can a call another agent starts before the Notification lands.
        var asking = null;
        for (var w in st.openTools) if (!asking || st.openTools[w].t >= asking.t) asking = st.openTools[w];
        var by = ev.agent || (asking && asking.agent) || null;
        // agent: null is a card's, and says it is main: the call still open is what a sub-agent already waits for.
        if (ev.agent === null && before.waits.some(function (x) { return x.agent === by; })) by = null;
        st.covered = before.waits.filter(function (x) { return x.agent !== by && (!x.agent || (st.agents[agentKeyFor(st, x.agent)] || {}).status === 'running'); });
        st.waiting = { t: t, text: ev.text || 'Claude needs your input', agent: by };
        pushLog(st, t, 'main', 'warn', 'WAITING ON YOU — ' + trunc(st.waiting.text, 120));
        break;
      }
      case 'plan': {
        st.plan = { version: ev.version, decision: ev.decision, t: t };
        // The event names nobody: whoever is waiting on a plan asked, the newest if more than one.
        var pw = before.waits.filter(function (x) { return asks({ waiting: x }) === 'plan'; }).pop();
        if (ev.decision === 'sentback') answered(st, t, pw ? pw.agent : undefined);
        // A denied call never settles, so a plan sent back would otherwise wait for good.
        if (ev.decision === 'sentback' && pw && t >= pw.t) { endWaits(st, function (x) { return x === pw; }); if (!st.waiting) st.meta.status = 'active'; }
        pushLog(st, t, ev.decision === 'shown' ? 'main' : 'user', 'sys', PLAN_DECISIONS[ev.decision] + ev.version);
        break;
      }
      case 'compact': {
        pushMark(st, t, 'compact', 'Context compacted (' + (ev.trigger || 'auto') + ')', null, 'main');
        pushLog(st, t, 'main', 'sys', 'CONTEXT COMPACTED (' + (ev.trigger || 'auto') + ') — earlier detail summarised');
        break;
      }
      case 'usage': {
        st.usage = { input: ev.input || 0, output: ev.output || 0, cacheRead: ev.cacheRead || 0, cacheWrite: ev.cacheWrite || 0, cost: ev.cost == null ? null : ev.cost, unpriced: Array.isArray(ev.unpriced) && ev.unpriced.length ? ev.unpriced : null };
        // Per agent: match by real agent id, else by description (agents whose id never arrived).
        var subT = 0, subC = 0;
        (ev.agents || []).forEach(function (a) {
          var key = st.realIds[a.id];
          if (!key && a.desc) key = st.agentOrder.filter(function (k) { return st.agents[k].desc === a.desc; })[0];
          subT += a.tokens || 0;
          subC = subC == null || a.cost == null ? null : subC + a.cost;
          if (key && st.agents[key]) st.agents[key].usage = { tokens: a.tokens || 0, cost: a.cost == null ? null : a.cost };
        });
        var allT = st.usage.input + st.usage.output + st.usage.cacheRead + st.usage.cacheWrite;
        st.mainUsage = { tokens: Math.max(0, allT - subT), cost: st.usage.cost == null || subC == null ? null : Math.max(0, Math.round((st.usage.cost - subC) * 10000) / 10000) };
        break;
      }
      case 'stop':
      case 'interrupt': { // Esc: no Stop follows
        // Hooks run apart: an Esc can be reported after the prompt that followed it, or beside a queued one.
        var late = ev.kind === 'interrupt' && t < st.meta.promptAt + 1000;
        // Nor is a background agent's own call cut off the end of Claude's turn.
        if (late || (ev.kind === 'interrupt' && background(st, st.agents[agentKeyFor(st, ev.agent)]))) {
          before.goesOn = true;
          if (late) { // what was there before the prompt is still over
            dropCalls(st, function (o) { return o.t >= st.meta.promptAt; });
            retire(st, t, function (a) { return a.launched >= st.meta.promptAt || background(st, a); });
          }
          break;
        }
        // It carries on past the end of the turn, and so does a permission it is waiting for.
        endWaits(st, function (x) { return !background(st, st.agents[agentKeyFor(st, x.agent)]); });
        if (st.meta.status !== 'ended') st.meta.status = st.waiting ? 'waiting' : 'idle';
        // Denied or interrupted calls never report back; at the end of a turn nothing is running.
        dropCalls(st, function () { return false; });
        st.doneTools = {};
        st.meta.overAt = t;
        loopReset(st, t, 'main');
        retire(st, t, function (a) { return background(st, a); });
        pushLog(st, t, 'main', 'sys', (ev.kind === 'stop' ? 'STANDING BY' : 'INTERRUPTED') + ' — waiting for operator');
        break;
      }
      case 'session_end': {
        st.meta.status = 'ended';
        st.waiting = null; st.covered = []; // nobody is left to answer a prompt (#37)
        // Ending is final: an agent that never reported back isn't running any more (#28).
        st.agentOrder.forEach(function (k) { var a = st.agents[k]; if (a.status === 'running') { a.status = 'done'; a.stopped = t; } });
        Object.keys(st.loopWin).forEach(function (k) { loopReset(st, t, k); });
        pushLog(st, t, 'main', 'sys', 'SESSION ENDED' + (ev.reason ? ' (' + ev.reason + ')' : ''));
        break;
      }
    }
    // Of several waits, those of an agent that just ended are over. A lone one goes with the next sign of its asker, above.
    if (before.waits.length > 1) {
      endWaits(st, function (x) { var k = agentKeyFor(st, x.agent); return before.running.indexOf(k) >= 0 && st.agents[k].status !== 'running'; });
      if (!st.waiting && st.meta.status === 'waiting') st.meta.status = 'active';
    }
    if (!old) story(st, ev, t, agentKeyFor(st, ev.agent) || 'main', before);
    return st;
  }

  // ---- the story: what happened, as items the page turns into plain sentences ----
  // Items: { id, t, end, kind, who, task, mission, reads, edits, runs, searches, file, text, error, ms, unblocked, etaDelta }.
  // end is null while a work, stuck, waiting or standby item is still going on; every other kind is a moment.
  // reads counts different files, the rest count calls. text is what the item is about (a prompt, a command, an
  // agent's assignment), ms how long it took, unblocked the task keys a completion set free, and etaDelta
  // how far it moved the mission's finish in ms (negative = earlier).
  // text is '' for an agent that returned with no assignment to name. mission is the number it belongs to (0 = before any).
  // A plan item also has its version, with the decision in text. All text is raw: the page escapes it.
  var STORY_CAP = 400, STORY_OPEN = { work: 1, stuck: 1, waiting: 1, standby: 1 };
  function storyAdd(st, t, kind, who, more) {
    var it = { id: ++st.storyId, t: t, end: STORY_OPEN[kind] ? null : t, kind: kind, who: who, task: null, mission: st.mission, reads: 0, edits: 0, runs: 0, searches: 0,
      file: null, text: null, error: null, ms: null, unblocked: [], etaDelta: null };
    for (var k in more) it[k] = more[k];
    if (it.task) it.mission = st.tasks[it.task].mission;
    storyClose(st, t, kind, who);
    if (it.end == null) st.storyOpen[kind + ':' + who] = it;
    st.story.push(it);
    if (st.story.length > STORY_CAP) st.story.splice(0, st.story.length - STORY_CAP);
    return it;
  }
  function storyClose(st, t, kind, who) {
    var k = kind + ':' + who;
    if (st.storyOpen[k]) { st.storyOpen[k].end = t; delete st.storyOpen[k]; }
    if (kind === 'work') delete st.storySeen[who];
  }
  // Closes the items of waits that were open (had) and are not any more.
  function storyWaits(st, t, had) {
    function who(w) { return agentKeyFor(st, w.agent) || 'main'; }
    var open = openWaits(st).map(who), gone = had.map(who).filter(function (k) { return open.indexOf(k) < 0; });
    Object.keys(st.storyOpen).forEach(function (k) {
      var it = st.storyOpen[k];
      if (it.kind === 'waiting' && (!st.waiting || gone.indexOf(it.who) >= 0)) storyClose(st, t, 'waiting', it.who);
    });
  }
  // The task a tool call belongs to: the one this agent started last, else the only one it was launched for.
  function storyTask(st, who) {
    var best = null;
    st.order.forEach(function (k) {
      var tk = st.tasks[k];
      if (tk.status === 'in_progress' && !tk.deleted && ownerKey(st, tk) === who && (!best || tk.started >= best.started)) best = tk;
    });
    return best ? best.key : soleTask(st.agents[who]);
  }
  // agent: the asker's id, null for main, undefined when unknown. The task is the asker's at that moment, null when it was on none.
  function answered(st, t, agent) {
    var who = agent === null ? 'main' : agentKeyFor(st, agent), k = who && storyTask(st, who) || null;
    st.answers.push({ t: t, task: k, mission: k ? st.tasks[k].mission : st.mission });
  }
  function soleTask(ag) { return ag && ag.tasks.length === 1 ? ag.tasks[0] : null; }
  // An agent's assignment in its launcher's words, or null when there were none.
  function agentWork(ag) { return ag.desc === ag.type ? null : ag.desc.replace(/\s*\(task #?\d+\)\s*$/i, '') || null; }
  // The same, but null when it has one unfinished task: the sentence then uses that task's title. A finished
  // task doesn't count: an agent sent to review #4 did not start #4 again.
  function agentAim(st, ag) { var tk = st.tasks[soleTask(ag)]; return tk && tk.status !== 'completed' ? null : agentWork(ag); }

  // The tasks an event can change.
  function storyTouched(st, ev) {
    var one = ev.kind === 'task_update' && ev.id != null && findTask(st, ev.id);
    return one ? [one] : ev.kind === 'todo_write' ? missionTasks(st, st.mission) : [];
  }
  // What story() compares with, taken before the event is applied. The forecast runs only when a task is about to finish.
  function storyBefore(st, ev, t) {
    var b = { mission: st.mission, agents: st.agentOrder.length, waits: openWaits(st), tasks: {}, eta: null,
      running: st.agentOrder.filter(function (k) { return st.agents[k].status === 'running'; }) };
    var ending = null;
    storyTouched(st, ev).forEach(function (tk) {
      b.tasks[tk.key] = { status: tk.status, started: tk.started, report: tk.report };
      var next = ev.kind === 'task_update' ? ev.status : ((ev.todos || []).filter(function (td) { return td.content === tk.subject; })[0] || {}).status;
      if (next === 'completed' && tk.status !== 'completed') ending = tk;
    });
    if (ending) b.eta = forecast(st, ending.mission, t).eta;
    return b;
  }

  // One event's part of the story. Runs last in apply(), so st already holds the new state.
  function story(st, ev, t, who, before) {
    var stopped = ev.kind === 'session_end' ? [] : before.running.filter(function (k) { return st.agents[k].status !== 'running' && !st.agents[k].retired; });
    if (ev.kind === 'agent_stop' && agentKeyFor(st, ev.agent_id)) stopped.push(agentKeyFor(st, ev.agent_id)); // resumed after it returned
    stopped.forEach(function (k) { st.agents[k].quit = t; });
    var moved = ev.kind === 'task_update' || ev.kind === 'todo_write' || ev.kind === 'agent_launch';

    // What this event brought to an end.
    Object.keys(st.storyOpen).forEach(function (k) {
      var it = st.storyOpen[k], over = ev.kind === 'session_end';
      if (it.kind === 'work') over = over || stopped.indexOf(it.who) >= 0 || (moved && storyTask(st, it.who) !== it.task) ||
        (ev.kind === 'agent_launch' && !ev.bg && it.who === who); // it waits for the agent it launched
      else if (it.kind === 'stuck') over = over || !st.loops[it.who];
      else if (it.kind === 'waiting') return; // below
      else over = over || (!PASSIVE[ev.kind] && !ev.agent && ev.kind.indexOf('agent_') < 0); // standby: main moves again
      if (over) storyClose(st, t, it.kind, it.who);
    });
    storyWaits(st, t, before.waits);

    if (st.mission > before.mission) {
      storyLeadIn(st);
      storyAdd(st, t, 'mission', 'main', { text: st.missions[st.mission - 1].label });
    }
    st.agentOrder.slice(before.agents).forEach(function (k) {
      storyAdd(st, t, 'start', k, { task: soleTask(st.agents[k]), text: agentAim(st, st.agents[k]) });
    });
    storyTasks(st, ev, t, who, before);
    if (ev.kind === 'task_update' && ev.report) storyTouched(st, ev).forEach(function (tk) {
      var r = tk.report;
      if (r && !tk.deleted && !sameReport((before.tasks[tk.key] || {}).report, r)) storyAdd(st, t, 'report', who, { task: tk.key, text: r.text, progress: r.progress, concern: r.concern });
    });

    before.running.forEach(function (k) {
      var ag = st.agents[k];
      if (stopped.indexOf(k) < 0) return;
      var more = { task: soleTask(ag), text: agentWork(ag) || '', ms: t - ag.started };
      if (ag.status === 'failed') { more.text = agentAim(st, ag); more.error = ev.error || null; storyAdd(st, t, 'failed', k, more); return; }
      // Its own "finished" lines for every task it had already say this.
      var told = ag.tasks.length && ag.tasks.every(function (key) {
        return st.tasks[key].status === 'completed' && st.story.some(function (it) { return it.kind === 'done' && it.who === k && it.task === key; });
      });
      if (!told) storyAdd(st, t, 'done', k, more);
    });

    switch (ev.kind) {
      case 'prompt':
        storyClose(st, t, 'work', 'main'); // what follows belongs to this turn
        storyAdd(st, t, 'prompt', 'main', { text: st.lastPrompt });
        break;
      case 'compact': storyAdd(st, t, 'compact', 'main'); break;
      case 'plan':
        if (['shown', 'approved', 'sentback'].indexOf(ev.decision) < 0) break;
        storyClose(st, t, 'work', who);
        storyAdd(st, t, 'plan', who, { text: ev.decision, version: ev.version });
        break;
      case 'interrupt':
        if (before.goesOn) break; // Claude's turn is not the one that was cut off
      // falls through
      case 'stop':
        storyClose(st, t, 'work', 'main');
        if (!st.storyOpen['standby:main']) storyAdd(st, t, 'standby', 'main');
        break;
      case 'session_end': storyAdd(st, t, 'standby', 'main', { text: 'ended', end: t }); break;
      case 'waiting': {
        var w = agentKeyFor(st, st.waiting.agent) || 'main', cur = st.storyOpen['waiting:' + w];
        if (cur && cur.text === st.waiting.text) break; // the same prompt, announced again
        storyClose(st, t, 'work', w);
        storyAdd(st, t, 'waiting', w, { task: storyTask(st, w), text: st.waiting.text });
        break;
      }
      case 'tool': if (!ev.agent || agentKeyFor(st, ev.agent)) storyTool(st, ev, t, who); break; // an unpaired sub-agent's calls are not main's
    }
  }

  // A new mission takes in what led to it: everything since the prompt behind it, or for the first mission all so far.
  function storyLeadIn(st) {
    var i = st.story.length - 1;
    if (st.mission === 1) i = 0;
    else while (i >= 0 && st.story[i].kind !== 'prompt') { if (st.story[i].kind === 'mission') return; i--; }
    if (i < 0) return;
    var from = st.mission === 1 ? 0 : st.story[i].t;
    st.story.slice(i).forEach(function (it) { if (!it.task) it.mission = st.mission; });
    st.answers.forEach(function (a) { if (!a.task && a.t >= from) a.mission = st.mission; });
  }

  // Tasks this event started or finished, finished ones first.
  function storyTasks(st, ev, t, who, before) {
    var last = null, changed = storyTouched(st, ev).filter(function (tk) { return !tk.deleted && tk.status !== (before.tasks[tk.key] || { status: 'pending' }).status; });
    changed.forEach(function (tk) {
      if (tk.status !== 'completed') return;
      // redo: 0 once finished, then when it was started again, so a reopened task isn't timed from its first start.
      var from = tk.redo == null ? (before.tasks[tk.key] || {}).started : tk.redo;
      last = tk; tk.redo = 0;
      storyAdd(st, t, 'done', who, { task: tk.key, ms: from ? t - from : null,
        unblocked: tk.blocks.filter(function (k) { var b = st.tasks[k]; return b && !b.deleted && b.status === 'pending' && !isBlocked(st, b); }) });
    });
    if (last && before.eta != null) {
      var eta = forecast(st, last.mission, t).eta;
      if (eta != null && Math.abs(eta - before.eta) >= 60e3) st.story[st.story.length - 1].etaDelta = eta - before.eta;
    }
    changed.forEach(function (tk) {
      if (tk.status !== 'in_progress') return;
      // Already told, by launching an agent for it or before a pause, unless it is being reopened.
      var again = tk.redo === 0;
      if (again) tk.redo = t;
      var told = !again && st.story.some(function (it) {
        return it.kind === 'start' && it.task === tk.key && (it.who === who || it.who === tk.agentKey);
      });
      if (!told) storyAdd(st, t, 'start', who, { task: tk.key });
    });
  }

  // A tool call: routine ones add to the agent's open work item; a failed command and a loop get their own.
  function storyTool(st, ev, t, who) {
    var name = ev.name || 'tool', shell = SHELLS[name], loop = st.loops[who];
    if (name === 'AskUserQuestion' || name === 'ExitPlanMode') return; // a question to the user, not work
    if (ev.ok === false) {
      // ponytail: a failed read or edit is routine and stays in the log only; give it an item if people miss it.
      if (shell) storyClose(st, t, 'work', who);
      if (shell && !loop) storyAdd(st, t, 'failed', who, { task: storyTask(st, who), text: ev.summary || null, error: ev.error || null, runs: 1 });
    } else {
      var task = storyTask(st, who), it = st.storyOpen['work:' + who];
      if (!it || it.task !== task || it.id < st.story[0].id) { it = storyAdd(st, t, 'work', who, { task: task }); st.storySeen[who] = Object.create(null); }
      var f = ev.file || ev.path || null;
      if (/Write|Edit/.test(name)) { it.edits++; it.file = f || it.file; }
      else if (name === 'Read' || name === 'NotebookRead') {
        if (!f || !st.storySeen[who][f]) it.reads++;
        if (f) { st.storySeen[who][f] = 1; if (!it.edits) it.file = f; }
      } else if (shell) { it.runs++; it.text = ev.summary || null; }
      else if (name === 'Grep' || name === 'Glob' || name === 'WebSearch') it.searches++;
      else if (!it.runs) it.text = name;
    }
    if (!loop) return;
    var text = loop.kind === 'edits' ? 'it ' + loop.text : loop.kind === 'repeats' ? 'it keeps making the same call, ' + storyCall(name, ev.path || ev.summary) + ' ' + st.opts.loop.repeats + ' times in a row' : loop.text;
    if (st.storyOpen['stuck:' + who]) { st.storyOpen['stuck:' + who].text = text; return; }
    storyClose(st, t, 'work', who);
    storyAdd(st, t, 'stuck', who, { task: storyTask(st, who), text: text });
  }

  // "4 min", "40 sec", "1 h 5 min": durations as a person says them.
  function plainDur(ms) {
    var s = Math.round(ms / 1000), m = Math.round(ms / 60e3), h = Math.floor(m / 60);
    return s < 60 ? s + ' sec' : h ? h + ' h' + (m % 60 ? ' ' + m % 60 + ' min' : '') : m + ' min';
  }
  function count(n, word, many) { return n + ' ' + (n === 1 ? word : many || word + 's'); }
  function storyWho(st, who) {
    var ag = st.agents[who];
    if (!ag) return appName(st);
    var type = trunc(ag.type, 60).split(':').pop(); // plugin:agent
    return 'The ' + type + (/agent$/i.test(type) ? '' : ' agent');
  }
  // An edited or read file: inside the project as its path there, outside it by name only.
  function storyFile(f) { return repoPath(f) || String(f).split(/[\\/]/).pop(); }

  // A repeated call, its file shown as storyFile does before the text is cut to length; a command stays exact.
  function storyCall(name, summary) {
    var s = String(summary || '');
    if (!SHELLS[name]) s = s.replace(/^(".*" in )?((?:[a-z]:)?[\\/].*|\.claude\/.*)$/i, function (_, a, f) { return (a || '') + storyFile(f); });
    return trunc(name + ' ' + s, 80);
  }

  // What a permission prompt asks for, from Claude Code's own wording or the one our translators write.
  var ASKS = { Bash: 'run a shell command', PowerShell: 'run a shell command', Edit: 'edit a file', MultiEdit: 'edit a file', NotebookEdit: 'edit a file',
    apply_patch: 'edit a file', Write: 'write a file', Read: 'read a file', WebFetch: 'open a web page', WebSearch: 'search the web' };
  function storyAsk(text) {
    var m = /permission to use ([\w:.-]*\w)/.exec(text) || /^(?:Codex|Antigravity|Gemini|Kiro) wants to run ([\w:.-]*\w)/.exec(text);
    if (m) return 'may it ' + (Object.prototype.hasOwnProperty.call(ASKS, m[1]) ? ASKS[m[1]] : 'use ' + m[1]) + '?';
    return trunc(text, 160).replace(/^(Claude|Codex)( Code)? needs your answer: */, '').replace(/^(Claude|Codex)( Code)? /, 'it ');
  }

  function workText(w, it, live) {
    function be(now, past) { return w + ' ' + (live ? 'is ' + now : past); }
    var runs = it.runs ? [count(it.runs, 'command') + ' run'] : [], finds = it.searches ? [count(it.searches, 'search', 'searches')] : [];
    function tail(first) { var all = first.concat(finds); return all.length ? ' (' + all.join(', ') + ')' : ''; }
    var file = it.file && storyFile(it.file);
    if (it.edits) {
      var more = (it.reads ? [count(it.reads, 'file') + ' read'] : []).concat(runs);
      return be('editing ', 'edited ') + (file || 'files') + tail((it.edits > 1 || more.length ? [count(it.edits, 'edit')] : []).concat(more));
    }
    if (it.reads) return be('reading ', 'read ') + (file || 'files') + tail((it.reads > 1 ? [it.reads + ' files' + (live ? ' so far' : ' in all')] : []).concat(runs));
    if (it.runs) return be('running ', 'ran ') + (it.text ? '‘' + trunc(it.text, 80) + '’' : 'a command') + tail(it.runs > 1 ? [it.runs + ' commands' + (live ? ' so far' : ' in all')] : []);
    if (it.searches) return be('searching', 'searched') + (it.searches > 1 ? ' (' + it.searches + ' searches' + (live ? ' so far' : ' in all') + ')' : '');
    if (it.text === 'WebFetch') return be('reading a web page', 'read a web page');
    if (it.text && it.text.indexOf(':') > 0) return be('using ', 'used ') + it.text.split(':')[0]; // an MCP tool, by its server
    return be('working', 'did some work');
  }

  // A returned agent that makes calls later on was resumed; hooks race, so one landing within LATE_MS of its stop was made before it.
  var LATE_MS = 5e3;
  function resumed(ag) { return ag.lastAt - ag.quit > LATE_MS; }

  // An item as one plain sentence: plain text, not HTML. A number we don't have is left out.
  function storyText(st, item, now) {
    var w = storyWho(st, item.who), tk = item.task && st.tasks[item.task];
    var name = item.text != null ? item.text : tk ? tk.subject : null, title = name ? ' “' + trunc(name, 90) + '”' : '';
    var took = item.ms >= 1000 ? ' in ' + plainDur(item.ms) : '', open = item.end == null;
    switch (item.kind) {
      case 'prompt': return item.text ? 'You asked: “' + trunc(item.text, 160) + '”' : 'You sent a message';
      case 'mission': return 'Mission ' + item.mission + ' started';
      case 'start': return w + ' started' + (title || ' work');
      case 'work': {
        // Quiet for half an hour, or returned: it isn't doing this any more.
        var ag = st.agents[item.who], at = (ag ? ag.lastAt : st.mainLastAt) || item.t;
        return workText(w, item, open && (!ag || ag.status === 'running' || resumed(ag)) && !(now - at > HUNG_MS));
      }
      case 'done': {
        // Claude ticking off a task a sub-agent worked on did not do that work itself.
        var by = item.who === 'main' && tk && tk.agentKey && st.agents[tk.agentKey];
        var out = by && by.launched <= item.t ? w + ' marked' + title + ' as done' + (took && ', after' + took.slice(3)) : w + ' finished' + (title || ' its work') + took;
        var free = item.unblocked.map(function (k) { return '#' + st.tasks[k].id; }), end = free.pop();
        if (end) out += '. That unblocks ' + (free.length ? free.join(', ') + ' and ' : '') + end;
        if (item.etaDelta) out += '. The finish moved ' + plainDur(Math.abs(item.etaDelta)) + (item.etaDelta < 0 ? ' earlier' : ' later');
        return out;
      }
      case 'failed': {
        var why = item.error ? ': ' + trunc(item.error, 160) : '';
        return item.runs ? w + ' ran ' + (item.text ? '‘' + trunc(item.text, 80) + '’' : 'a command') + ' and it failed' + why
          : w + (title ? ' could not finish' + title : ' failed') + why;
      }
      case 'stuck': return w + (open ? ' is' : ' was') + ' stuck: ' +
        item.text.replace(/^(it edited )(.+)( \d+ times in )/, function (_, a, f, z) { return a + storyFile(f) + z; });
      case 'waiting': return w + (open ? ' needs' : ' needed') + ' you: ' + storyAsk(item.text);
      case 'standby': {
        if (item.text === 'ended') return 'The session ended';
        if (!open) return w + ' finished its turn';
        // Agents silent for half an hour are taken as gone: their stop never arrived (see statusAt).
        var left = now - (st.meta.last || 0) > HUNG_MS ? [] : st.agentOrder.filter(function (k) {
          var ag = st.agents[k];
          return ag.status === 'running' ? ag.realId || ag.bg : resumed(ag); // a launch that was denied never started
        });
        return left.length ? w + ' is waiting for ' + (left.length > 1 ? left.length + ' agents' : storyWho(st, left[0]).replace(/^The/, 'the')) + ' to finish'
          : missionState(st, item.mission) === 'done' ? 'Mission finished' : w + ' has stopped for now. Your turn';
      }
      case 'plan': return item.text === 'shown' ? w + ' showed you plan version ' + item.version
        : item.text === 'approved' ? 'You approved plan version ' + item.version : 'You sent plan version ' + item.version + ' back';
      case 'report': return w + ' says: “' + item.text + '”' + (item.progress ? ' ' + item.progress.join(' of ') : '') + (item.concern ? '. Unsure: ' + item.concern : '');
      case 'compact': return w + ' summarized the earlier conversation to free up space';
    }
    return item.text || '';
  }

  // A mission's story by task, in task order; what belongs to no task comes last, under a null task.
  // state is the summary's word (done, in progress, blocked, pending); ms runs to the last event while a task is open.
  function storyGroups(st, mission) {
    var m = mission == null ? st.mission : mission, by = {}, rest = [];
    var out = missionTasks(st, m).map(function (tk) {
      return by[tk.key] = { task: tk.key, title: tk.subject, state: statusWord(st, tk), ms: tk.started ? (tk.done || st.meta.last) - tk.started : null, items: [] };
    });
    st.story.forEach(function (it) {
      if (by[it.task]) by[it.task].items.push(it);
      else if ((it.mission || 1) === (m || 1)) rest.push(it); // 0: before the first task, which starts mission 1
    });
    if (rest.length) out.push({ task: null, title: 'Not tied to a task', state: null, ms: null, items: rest });
    return out;
  }

  // The story cut at each prompt, newest turn first. asked is the prompt, null for what came before the first one (or,
  // when the story was capped, before the oldest one kept). end is when Claude stopped, or else when the next prompt
  // came; null while the newest turn goes on. A stop that Claude moved on from, with no new prompt, does not count.
  function turns(st) {
    var out = [], cur = null;
    st.story.forEach(function (it) {
      if (it.kind === 'prompt') {
        if (cur && cur.end == null) cur.end = it.t;
        out.push(cur = { t: it.t, end: null, asked: it.text, items: [] });
      } else if (it.kind === 'standby') { // the first one: a compaction, a resume or the session's end comes later
        if (cur && cur.end == null) cur.end = it.t;
      } else {
        if (!cur) out.push(cur = { t: it.t, end: null, asked: null, items: [] });
        cur.items.push(it);
        // A mission is always filed as main's, even one a background agent opened.
        if (it.who === 'main' && it.kind !== 'compact' && it.kind !== 'mission') cur.end = null; // Claude moved again
      }
    });
    return out.reverse();
  }

  // The task a mark's agent was running when the mark was made (latest started wins), or null:
  // no agent (an older log) or nothing running. 'main' matches tasks no sub-agent took.
  function markRow(st, mk) {
    if (!mk.agent) return null;
    var best = null;
    st.order.forEach(function (k) {
      var tk = st.tasks[k];
      if (tk.deleted || !tk.started || tk.started > mk.t || (tk.done != null && tk.done < mk.t)) return;
      if ((tk.agentKey || 'main') !== mk.agent) return;
      if (!best || tk.started >= best.started) best = tk;
    });
    return best ? best.key : null;
  }

  function isBlocked(st, tk) {
    if (tk.status !== 'pending') return false;
    return tk.blockedBy.some(function (k) { var b = st.tasks[k]; return b && !b.deleted && b.status !== 'completed'; });
  }

  var STALL_MS = 5 * 60e3;

  var HUNG_MS = 30 * 60e3;

  // Who is working on this task: its sub-agent while that agent runs, otherwise the main agent.
  function ownerKey(st, tk) {
    var ag = tk.agentKey && st.agents[tk.agentKey];
    return ag && ag.status === 'running' ? ag.key : 'main';
  }

  // When did whoever is working on this task last do something?
  function lastActivity(st, tk) {
    var k = ownerKey(st, tk), ag = st.agents[k];
    if (k !== 'main') return Math.max(ag.lastAt || 0, ag.started || 0, tk.started || 0);
    return Math.max(st.mainLastAt || 0, tk.started || 0);
  }

  // Start time of the owner's oldest call still running, or null.
  function busySince(st, tk) {
    var k = ownerKey(st, tk), since = null;
    for (var id in st.openTools) {
      var o = st.openTools[id];
      if (o.who === k && (since == null || o.t < since)) since = o.t;
    }
    return since;
  }

  // An in-progress task that has gone quiet for too long. `now` is passed in so tests and
  // replays can control the clock. Only while Claude is actually working: waiting on the
  // operator is their hold-up, and after Stop an in-progress task is just unfinished.
  // A call still running (a 10-minute build) counts as busy, up to HUNG_MS; past that it's hung.
  function isStalled(st, tk, now) {
    if (tk.stalled != null) return tk.stalled; // a team-board snapshot says so itself (fromSnapshot)
    if (tk.status !== 'in_progress' || st.meta.status !== 'active') return false;
    var busy = busySince(st, tk);
    if (busy != null) return now - busy > HUNG_MS;
    return now - lastActivity(st, tk) > STALL_MS;
  }

  // The public read view (#87): what /api/v1, `summary --json`, `wait` and the MCP tools return. Labels and
  // subjects only: no paths, commands, tool calls or prompts. Add fields freely; renaming one needs api 2.
  // null when mission m doesn't exist.
  function stateView(st, now, m) {
    m = m == null ? st.mission : m;
    if (m && !st.missions.some(function (x) { return x.n === m; })) return null;
    var tasks = m ? missionTasks(st, m).map(function (tk) {
      var ag = tk.agentKey && st.agents[tk.agentKey];
      return { id: tk.id, subject: tk.subject, status: tk.status, blocked: tk.status === 'pending' && isBlocked(st, tk),
        blockedBy: tk.blockedBy.map(function (k) { return st.tasks[k] && !st.tasks[k].deleted && st.tasks[k].id; }).filter(Boolean),
        stalled: tk.status === 'in_progress' && isStalled(st, tk, now), looping: tk.status === 'in_progress' && !!st.loops[ownerKey(st, tk)],
        agent: ag ? ag.type : null, started: tk.started, done: tk.done };
    }) : [];
    return { api: 1, project: st.meta.project, branch: st.meta.branch, status: statusAt(st, now),
      waiting: st.waiting ? { text: st.waiting.text, since: st.waiting.t } : null, mission: m || null,
      missions: st.missions.map(function (x) { var s = summary(st, x.n, now); return { n: x.n, label: x.label, state: missionState(st, x.n), done: s.done, total: s.total }; }),
      tasks: tasks };
  }

  // What to tell Claude to get a stuck task moving (#90), or null for a healthy one. Looping beats
  // blocked beats stalled. The text carries task data verbatim: copy it raw, escape it only for display.
  function recoveryPrompt(st, tk, now) {
    if (tk.status === 'completed' || tk.deleted) return null;
    var lp = tk.status === 'in_progress' && st.loops[ownerKey(st, tk)]; // the agent on it now, as the LOOPING badge shows
    if (lp) return 'Task #' + tk.id + ' is looping: ' + lp.text + '. Stop retrying, explain the failure and propose a different fix.';
    if (isBlocked(st, tk)) {
      var dep = tk.blockedBy.map(function (k) { return st.tasks[k]; }).filter(function (b) { return b && !b.deleted && b.status !== 'completed'; })[0];
      return 'Task #' + tk.id + ' is blocked by #' + dep.id + ' (' + dep.status.replace('_', ' ') + '). Start #' + dep.id + ' or explain why it can\'t go first.';
    }
    if (isStalled(st, tk, now)) {
      var la = lastActivity(st, tk), min = la ? Math.floor((now - la) / 60e3) : STALL_MS / 60e3;
      return 'Task #' + tk.id + ' has had no activity for ' + min + ' minutes. Report its status, and either finish it, mark it blocked with the reason, or hand it back.';
    }
    return null;
  }

  // Is Claude doing work worth showing? The session is live, something happened recently, and
  // either a sub-agent is running or the current mission still has work to do. The recency rule
  // also retires agents whose SubagentStop never arrived. Gates every browser open (server.js).
  // The status to show: a turn that never got its Stop (Claude Code quit or crashed) reads idle
  // once it's been silent past HUNG_MS. Shared by the server's list and the page so they agree (#35).
  function statusAt(st, now) {
    return st.meta.status === 'active' && now - (st.meta.last || 0) > HUNG_MS ? 'idle' : st.meta.status;
  }

  var ACTIVE_MS = 10 * 60e3;
  function isActive(st, now) {
    if (st.meta.status === 'ended' || now - (st.meta.last || 0) > ACTIVE_MS) return false;
    for (var k in st.agents) if (st.agents[k].status === 'running') return true;
    return missionTasks(st, st.mission).some(function (tk) { return tk.status === 'pending' || tk.status === 'in_progress'; });
  }

  // Only the prior's own numbers: an agent type like "constructor" must not reach Object.prototype.
  function priorFor(st, k) { var v = Object.prototype.hasOwnProperty.call(st.prior, k) && st.prior[k]; return typeof v === 'number' && v > 0 ? v : 0; }
  function taskAgentType(st, tk) { var ag = tk.agentKey && st.agents[tk.agentKey]; return ag ? ag.type : 'main'; }

  // Typical task duration and what it's based on: the median of this session's finished tasks;
  // before any finish, this project's history for the task's agent type (the prior, #15), else
  // half the mission so far.
  function estimateInfo(st, m, now, tk) {
    var d = [];
    st.order.forEach(function (k) { var t = st.tasks[k]; if (t.status === 'completed' && t.started && t.done > t.started) d.push(t.done - t.started); });
    if (d.length) { d.sort(function (a, b) { return a - b; }); return { ms: Math.max(5e3, d[Math.floor(d.length / 2)]), basis: 'median' }; }
    // A task not started yet has no agent: it gets the all-types figure.
    var p = st.prior && ((tk && tk.status !== 'pending' && priorFor(st, taskAgentType(st, tk))) || priorFor(st, '*'));
    if (typeof p === 'number' && p > 0) return { ms: p, basis: 'prior' };
    var ms = st.missions[m - 1];
    return { ms: Math.max(20e3, ms ? (now - ms.started) * 0.5 : 60e3), basis: 'elapsed' };
  }
  function estimate(st, m, now, tk) { return estimateInfo(st, m, now, tk).ms; }

  // Mission m against the ETA it had when its first task started: null until every task is done.
  function planVsActual(st, m) {
    var ms = st.missions[m - 1];
    if (!ms || ms.etaAtStart == null || missionState(st, m) !== 'done') return null;
    var last = ms.firstStart, tasks = {};
    missionTasks(st, m).forEach(function (tk) {
      if (tk.done > last) last = tk.done;
      if (tk.predicted && tk.started && tk.done) tasks[tk.key] = { predicted: tk.predicted, actual: tk.done - tk.started, ratio: (tk.done - tk.started) / tk.predicted, basis: tk.basis };
    });
    var planned = ms.etaAtStart - ms.firstStart, actual = last - ms.firstStart;
    return { planned: planned, actual: actual, diff: actual - planned, pct: planned > 0 ? Math.round((actual - planned) / planned * 100) : 0, tasks: tasks };
  }

  // Forecast every bar of a mission: {sch: key -> {s, e, proj, pending}, eta, critical: {key: 1}}.
  // eta is when the last unfinished task should end (null when all are done). The critical path
  // runs back from that task through whichever unfinished blocker ends last, since that one set
  // its start. ponytail: every task gets the same estimated duration; it's all the data we have.
  function forecast(st, m, now) {
    m = m == null ? st.mission : m;
    var tasks = missionTasks(st, m), sch = {};
    function go(tk, depth) {
      if (sch[tk.key]) return sch[tk.key];
      var r;
      var est = estimate(st, m, now, tk);
      if (depth > 60) r = { s: now, e: now + est, proj: true };
      else if (tk.status === 'completed') r = { s: tk.started || tk.created, e: tk.done || tk.started || tk.created };
      else if (tk.status === 'in_progress') r = { s: tk.started, e: Math.max(now, tk.started + est), proj: true };
      else {
        var s = now;
        tk.blockedBy.forEach(function (k) { var b = st.tasks[k]; if (b && !b.deleted && b.status !== 'completed') s = Math.max(s, go(b, depth + 1).e); });
        r = { s: s, e: s + est, proj: true, pending: true };
      }
      sch[tk.key] = r; return r;
    }
    tasks.forEach(function (tk) { go(tk, 0); });

    var last = null;
    tasks.forEach(function (tk) { if (tk.status !== 'completed' && (!last || sch[tk.key].e > sch[last.key].e)) last = tk; });
    var critical = {}, cur = last, guard = 0;
    while (cur && !critical[cur.key] && guard++ < 200) {
      critical[cur.key] = 1;
      var next = null;
      cur.blockedBy.forEach(function (k) {
        var b = st.tasks[k];
        if (b && !b.deleted && b.status !== 'completed' && sch[k] && (!next || sch[k].e > sch[next.key].e)) next = b;
      });
      cur = next;
    }
    return { sch: sch, eta: last ? sch[last.key].e : null, critical: critical };
  }

  // Session totals minus the totals when this mission began.
  function missionUsage(st, m) {
    var ms = st.missions[(m == null ? st.mission : m) - 1];
    var u = st.usage, b = (ms && ms.usageAtStart) || {};
    if (!u) return null;
    var next = st.missions[ms ? ms.n : 0], e = (next && next.usageAtStart) || u;
    return {
      tokens: (e.input + e.output + e.cacheRead + e.cacheWrite) - ((b.input || 0) + (b.output || 0) + (b.cacheRead || 0) + (b.cacheWrite || 0)),
      cost: e.cost == null ? null : e.cost - (b.cost || 0)
    };
  }

  // A whole recorded event log as fresh state (the page on connect, `cli.js summary`).
  function replay(events, opts) { var st = createState(opts); events.forEach(function (ev) { apply(st, ev); }); return st; }

  function posNum(x) { return typeof x === 'number' && x > 0 && isFinite(x) ? x : null; }

  function summary(st, m, now) {
    var ts = missionTasks(st, m == null ? st.mission : m);
    var s = { total: ts.length, done: 0, running: 0, blocked: 0, queued: 0, stalled: 0 };
    ts.forEach(function (tk) {
      if (tk.status === 'completed') s.done++;
      else if (tk.status === 'in_progress') { s.running++; if (isStalled(st, tk, now || Date.now())) s.stalled++; }
      else if (isBlocked(st, tk)) s.blocked++;
      else s.queued++;
    });
    s.agentsActive = st.agentOrder.filter(function (k) { return st.agents[k].status === 'running'; }).length;
    s.tools = st.tools;
    s.files = Object.keys(st.files).length;
    s.usage = missionUsage(st, m);
    return s;
  }

  /* ---------- mission summary as Markdown, for a pull request (#18) ---------- */
  var REPO_URL = 'https://github.com/fbrinadze-gti/mission-cockpit';
  function mdCell(s, n) { return trunc(s, n).replace(/\|/g, '\\|'); }
  // Inline code span safe for any text: a backtick can't close the span, a pipe can't split a table cell.
  function mdCode(s, n) { return '`' + mdCell(s, n).replace(/`/g, "'") + '`'; }
  // Formatting shared with the page, so the cockpit and the PR text agree.
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // Shared by the cockpit page, the team board and gantt.js (v1.7.0).
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"'`]/g, function (c) { return ESC[c]; }); }
  // What reads as something else, or as nothing: control, format, line-separator and ignorable characters. An
  // emoji is matched whole first, so the joiners and style marks inside it stay.
  var EMOJI = '\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]?', HIDDEN_ONE = '[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}]';
  var HIDDEN = new RegExp('(' + EMOJI + '(?:\\u200D' + EMOJI + ')*|[0-9#*]\\uFE0F\\u20E3)|' + HIDDEN_ONE, 'gu'), HAS_HIDDEN = new RegExp(HIDDEN_ONE, 'u');
  // [{ text, hidden }]: hidden runs are the spelled-out code points. A tab stays a tab. lines: so do line ends.
  function segments(s, lines) {
    s = String(s == null ? '' : s);
    if (lines) s = s.replace(/\r\n/g, '\n');
    if (!HAS_HIDDEN.test(s)) return s ? [{ text: s, hidden: false }] : [];
    var out = [], at = 0;
    s.replace(HIDDEN, function (ch, emoji, i) {
      if (emoji || ch === '\t' || (lines && ch === '\n')) return ch;
      if (i > at) out.push({ text: s.slice(at, i), hidden: false });
      var hex = ch.codePointAt(0).toString(16).toUpperCase();
      out.push({ text: 'U+' + (hex.length < 4 ? ('000' + hex).slice(-4) : hex), hidden: true });
      at = i + ch.length;
      return ch;
    });
    if (at < s.length) out.push({ text: s.slice(at), hidden: false });
    return out;
  }
  function visible(s, lines) { return segments(s, lines).map(function (x) { return x.text; }).join(''); }
  // The same as HTML: escaped, line ends kept, each hidden character in a box that remembers which one it was.
  function marked(s) {
    return segments(s, true).map(function (x) { return x.hidden ? '<span class="rv-hidden" data-raw="' + x.text.slice(2) + '">' + x.text + '</span>' : esc(x.text); }).join('');
  }
  // How long mission m took, the one answer for the header, the pictures and the summary: from the request that began it
  // to its last finished task. end and ms are null until every task is done. planned: the forecast it began with, from
  // the same start, or null when most tasks were filed later or the forecast was only a guess from the time gone by.
  function missionTime(st, m) {
    var ms = st.missions[m - 1], ts = missionTasks(st, m), start = ms.asked || ms.started, p = planVsActual(st, m), end = null;
    if (missionState(st, m) === 'done') end = ts.reduce(function (a, tk) { return Math.max(a, tk.done || 0); }, start);
    var filed = ts.filter(function (tk) { return tk.created <= ms.firstStart; }), first = filed.filter(function (tk) { return tk.started === ms.firstStart; })[0];
    var real = p && first && first.basis !== 'elapsed' && filed.length * 2 >= ts.length;
    return { start: start, end: end, ms: end && end - start, planned: real ? ms.etaAtStart - start : null };
  }
  // A length of time in words, to the minute.
  function took(ms) {
    var m = Math.round(ms / 60e3), h = Math.floor(m / 60);
    return ms < 59500 ? Math.round(ms / 1000) + ' sec' : h ? h + ' h' + (m % 60 ? ' ' + m % 60 + ' min' : '') : m + ' min';
  }

  // Escaped and spelled out without the box: for a title, an <option> or SVG text as well.
  function label(s) { return esc(visible(s, true)); }
  function clockStr(ms) { var s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600); return 'T+' + (h ? pad(h) + ':' : '') + pad(Math.floor(s % 3600 / 60)) + ':' + pad(s % 60); }
  function hhmmss(t) { var d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function dur(ms) {
    if (ms == null || ms < 0) return '—';
    var s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return h ? h + 'h ' + pad(m) + 'm' : m ? m + 'm ' + pad(s % 60) + 's' : s + 's';
  }
  function compact(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n); }
  function fmtCost(c) { return c == null ? '—' : '$' + c.toFixed(2); }
  function utcMinute(t) { return new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; }
  function statusWord(st, tk) {
    if (tk.status === 'completed') return 'done';
    if (tk.status === 'in_progress') return 'in progress';
    return isBlocked(st, tk) ? 'blocked' : 'pending';
  }
  function agentName(st, tk) {
    if (tk.agentKey && st.agents[tk.agentKey]) return st.agents[tk.agentKey].type;
    if (tk.owner) return tk.owner;
    return tk.status === 'pending' ? '—' : 'main';
  }

  // Which agents count toward mission m: the rows of the summary's Agents table, in launch order.
  // Linked tasks decide; an agent never tied to a task falls back to the mission it was launched in.
  function missionEnd(st, m) { var next = st.missions[m]; return next ? next.started : Infinity; }
  function missionAgents(st, m) {
    var start = st.missions[m - 1].started, end = missionEnd(st, m), pre = m + ':';
    return st.agentOrder.map(function (k) { return st.agents[k]; }).filter(function (ag) {
      if (ag.tasks.length) return ag.tasks.some(function (key) { return key.indexOf(pre) === 0; });
      return ag.launched >= start && ag.launched < end;
    });
  }

  // Mission m (default: the current one) as Markdown ready to paste into a PR. null if there's no such mission.
  // opts.footer (default true) adds the "Tracked with" line; opts.now times unfinished work.
  function missionReport(st, m, opts) {
    opts = opts || {};
    m = m == null ? st.mission : m;
    var ms = st.missions[m - 1];
    if (!ms) return null;
    var now = opts.now || Date.now(), end = missionEnd(st, m);
    var ts = missionTasks(st, m), done = 0, time = missionTime(st, m), files = {}, outside = {};
    var rows = ts.map(function (tk) {
      if (tk.status === 'completed') done++;
      Object.keys(tk.touched || {}).forEach(function (f) { if (tk.touched[f].edits > 0) { var p = repoPath(f); if (p) files[p] = 1; else outside[f] = 1; } });
      var spent = tk.started ? dur((tk.done || now) - tk.started) : '—';
      return '| ' + mdCell(tk.id, 40) + ' | ' + mdCell(tk.subject, 80) + ' | ' + statusWord(st, tk) + ' | ' + mdCell(agentName(st, tk), 24) + ' | ' + spent + ' |';
    });
    var complete = ts.length > 0 && done === ts.length;
    var out = [
      '## Mission ' + m + ': ' + trunc(ms.label, 100), '',
      '**Started** ' + utcMinute(time.start) + ' · **Duration** ' + took((time.end || now) - time.start) +
        ' · **Status** ' + (complete ? 'complete' : 'in progress') + ' (' + done + '/' + ts.length + ' tasks)', '',
      '### Tasks', '', '| # | Task | Status | Agent | Time |', '|---|---|---|---|---|'
    ].concat(rows);
    var ags = missionAgents(st, m);
    if (ags.length) {
      out.push('', '### Agents', '', '| Agent | Description | Tool calls | Tokens | Cost |', '|---|---|---|---|---|');
      ags.forEach(function (ag) {
        out.push('| ' + mdCell(ag.type, 24) + ' | ' + mdCell(ag.desc, 60) + ' | ' + ag.tools + ' | ' + (ag.usage ? compact(ag.usage.tokens) : '—') + ' | ' + fmtCost(ag.usage && ag.usage.cost) + ' |');
      });
    }
    var fl = Object.keys(files).sort(), nOut = Object.keys(outside).length;
    if (fl.length || nOut) { out.push('', '### Files edited', ''); fl.forEach(function (f) { out.push('- ' + mdCode(f, 200)); }); }
    if (nOut) out.push('- ' + (fl.length ? 'plus ' : '') + nOut + ' file' + (nOut > 1 ? 's' : '') + ' outside the project');
    var errs = 0, comps = 0;
    st.marks.forEach(function (k) { if (k.t >= ms.started && k.t < end) { if (k.kind === 'err') errs++; else if (k.kind === 'compact') comps++; } });
    var u = missionUsage(st, m);
    out.push('', '**Errors** ' + errs + ' · **Context compactions** ' + comps + ' · **Tokens** ' + (u ? compact(u.tokens) : '—') + ' · **Cost** ' + fmtCost(u && u.cost) + ' (API list prices)');
    if (opts.footer !== false) out.push('', '<sub>Tracked with [Mission Cockpit](' + REPO_URL + ')</sub>');
    return out.join('\n') + '\n';
  }

  // What the shareable recap image shows, and nothing else: no prompts, file names or cost. The title is
  // only a placeholder for the user to edit (a mission label is the prompt's own words). ms is
  // missionTime. Unfinished: to the last event for the current
  // mission, to its own last task event for an earlier one. accuracy is
  // the shorter of forecast and actual over the longer, in percent; null without a real plan (missionTime).
  function recap(st, m) {
    m = m == null ? st.mission : m;
    var ms = st.missions[m - 1];
    if (!ms) return null;
    var ts = missionTasks(st, m), p = planVsActual(st, m), time = missionTime(st, m);
    var last = ts.reduce(function (a, tk) { return Math.max(a, tk.created || 0, tk.started || 0, tk.done || 0); }, ms.started);
    if (time.end) last = time.end;
    else if (m === st.mission) last = st.meta.last || last;
    return {
      title: 'Mission ' + m,
      tasks: ts.length,
      agents: missionAgents(st, m).length,
      ms: Math.max(0, last - time.start),
      accuracy: p && time.planned != null && p.planned > 0 && p.actual > 0 ? Math.round(Math.min(p.planned, p.actual) / Math.max(p.planned, p.actual) * 100) : null
    };
  }

  // Scripted demo: [delay ms after previous, event]. Used by `cli.js demo` and the page's demo mode.
  function demoScript() {
    var E = [];
    function at(d, ev) { E.push([d, ev]); }
    at(0, { kind: 'session_start', cwd: '/Users/you/code/acme-web', branch: 'feat/passkey-login', source: 'startup' });
    at(900, { kind: 'prompt', text: 'Add passkey (WebAuthn) sign-in next to the password login, with tests and a security review' });
    var tasks = [
      ['Map the current auth flow', 'Find every place sign-in, sessions and cookies are handled', 'Mapping the auth flow'],
      ['Design passkey data model', 'Credential table, user link, sign counter, migration', 'Designing the data model'],
      ['Build WebAuthn server endpoints', 'Registration + assertion options and verify routes', 'Building server endpoints'],
      ['Build passkey sign-in UI', 'Button, browser prompt, fallbacks and errors', 'Building the sign-in UI'],
      ['Write integration tests', 'Happy path, cancelled prompt, replayed assertion', 'Writing integration tests'],
      ['Security review', 'Origin checks, challenge expiry, counter rollback', 'Reviewing security'],
      ['Update docs and changelog', 'README auth section, CHANGELOG entry', 'Updating docs']
    ];
    tasks.forEach(function (x, i) { at(500, { kind: 'task_create', id: String(i + 1), subject: x[0], description: x[1], activeForm: x[2] }); });

    at(400, { kind: 'task_update', id: '2', addBlockedBy: ['1'] });
    at(250, { kind: 'task_update', id: '3', addBlockedBy: ['2'] });
    at(250, { kind: 'task_update', id: '4', addBlockedBy: ['2'] });
    at(250, { kind: 'task_update', id: '5', addBlockedBy: ['3', '4'] });
    at(250, { kind: 'task_update', id: '6', addBlockedBy: ['3'] });
    at(250, { kind: 'task_update', id: '7', addBlockedBy: ['5', '6'] });
    // Task 1 via Explore agent
    at(600, { kind: 'agent_launch', type: 'Explore', desc: 'Map auth flow (task #1)', prompt: 'Find all auth entry points' });
    at(150, { kind: 'agent_start', agent_id: 'ag-ex', agent_type: 'Explore' });
    at(200, { kind: 'task_update', id: '1', status: 'in_progress', agent: 'ag-ex' });
    ['src/auth/session.ts', 'src/auth/password.ts', 'src/routes/login.tsx', 'src/db/schema.ts'].forEach(function (f, i) {
      at(1100, { kind: 'tool', name: i % 2 ? 'Grep' : 'Read', summary: i % 2 ? '"setCookie" in src/' : f, path: i % 2 ? undefined : f, agent: 'ag-ex' });
    });
    at(900, { kind: 'task_update', id: '1', status: 'completed', agent: 'ag-ex' });
    at(200, { kind: 'agent_stop', agent_id: 'ag-ex' });
    // Task 2 by main
    at(500, { kind: 'task_update', id: '2', status: 'in_progress' });
    at(1200, { kind: 'tool', name: 'Write', summary: 'src/db/migrations/0042_passkeys.sql', file: 'src/db/migrations/0042_passkeys.sql' });
    at(1200, { kind: 'tool', name: 'Edit', summary: 'src/db/schema.ts', file: 'src/db/schema.ts' });
    at(1000, { kind: 'tool', name: 'Bash', summary: 'Run migration on dev database' });
    at(900, { kind: 'task_update', id: '2', status: 'completed' });
    // Fan out: 3 backend + 4 frontend in parallel
    at(500, { kind: 'agent_launch', type: 'general-purpose', desc: 'Backend: WebAuthn endpoints (task #3)', bg: true });
    at(100, { kind: 'agent_launch', type: 'frontend', desc: 'Frontend: passkey button (task #4)', bg: true });
    at(150, { kind: 'agent_start', agent_id: 'ag-be', agent_type: 'general-purpose' });
    at(100, { kind: 'agent_start', agent_id: 'ag-fe', agent_type: 'frontend' });
    at(200, { kind: 'task_update', id: '3', status: 'in_progress', agent: 'ag-be', report: 'Writing the register and verify endpoints' });
    at(150, { kind: 'task_update', id: '4', status: 'in_progress', agent: 'ag-fe', report: 'First the button, then the page it sits on', progress: '0/3' });
    var be = ['src/routes/webauthn/register.ts', 'src/routes/webauthn/verify.ts', 'src/auth/challenge.ts'];
    var fe = ['src/components/PasskeyButton.tsx', 'src/routes/login.tsx', 'src/styles/login.css'];
    for (var k = 0; k < 3; k++) {
      at(1100, { kind: 'tool', name: 'Write', summary: be[k], file: be[k], agent: 'ag-be' });
      at(700, { kind: 'tool', name: k === 1 ? 'Edit' : 'Write', summary: fe[k], file: fe[k], agent: 'ag-fe' });
    }
    at(900, { kind: 'tool', name: 'Bash', summary: 'npm run typecheck', agent: 'ag-be' });
    at(800, { kind: 'task_update', id: '3', status: 'completed', agent: 'ag-be' });
    at(150, { kind: 'agent_stop', agent_id: 'ag-be' });
    // Security review starts once #3 is done
    at(400, { kind: 'agent_launch', type: 'security-auditor', desc: 'Security review of WebAuthn (task #6)', bg: true });
    at(150, { kind: 'agent_start', agent_id: 'ag-sec', agent_type: 'security-auditor' });
    at(150, { kind: 'task_update', id: '6', status: 'in_progress', agent: 'ag-sec' });
    at(900, { kind: 'tool', name: 'Read', summary: 'src/auth/challenge.ts', file: 'src/auth/challenge.ts', agent: 'ag-sec' });
    at(700, { kind: 'tool', name: 'Edit', summary: 'src/components/PasskeyButton.tsx', file: 'src/components/PasskeyButton.tsx', agent: 'ag-fe' });
    at(900, { kind: 'task_update', id: '4', status: 'completed', agent: 'ag-fe' });
    at(150, { kind: 'agent_stop', agent_id: 'ag-fe' });
    at(700, { kind: 'tool', name: 'Grep', summary: '"expectedOrigin" in src/', agent: 'ag-sec' });
    // Tests
    at(500, { kind: 'agent_launch', type: 'test-engineer', desc: 'Integration tests for passkeys (task #5)', bg: true });
    at(150, { kind: 'agent_start', agent_id: 'ag-test', agent_type: 'test-engineer' });
    at(150, { kind: 'task_update', id: '5', status: 'in_progress', agent: 'ag-test' });
    at(1000, { kind: 'tool', name: 'Write', summary: 'tests/passkey.e2e.ts', file: 'tests/passkey.e2e.ts', agent: 'ag-test' });
    at(900, { kind: 'tool', name: 'Edit', summary: 'src/auth/challenge.ts — expire after 5 min', file: 'src/auth/challenge.ts', agent: 'ag-sec' });
    // The tester fails the same test three runs in a row (LOOPING), then a fix makes it pass (cleared).
    var pk = { kind: 'tool', name: 'Bash', summary: 'npm test -- passkey', fp: '5e1f0c2a', agent: 'ag-test' };
    var fixTest = { kind: 'tool', name: 'Edit', summary: 'tests/passkey.e2e.ts', file: 'tests/passkey.e2e.ts', agent: 'ag-test' };
    at(900, Object.assign({ ok: false, error: 'Exit code 1: 1 failing' }, pk));
    at(100, { kind: 'task_update', id: '5', report: 'Sign-in works, the expired challenge test does not', progress: '3/4', concern: 'the test may be wrong, not the code', agent: 'ag-test' });
    at(800, fixTest);
    at(800, { kind: 'task_update', id: '6', status: 'completed', agent: 'ag-sec' });
    at(150, { kind: 'agent_stop', agent_id: 'ag-sec' });
    at(300, { kind: 'usage', input: 41200, output: 9800, cacheRead: 310000, cacheWrite: 52000, cost: 0.62, agents: [{ id: 'ag-ex', tokens: 61000, cost: 0.08 }] });
    at(900, Object.assign({ ok: false, error: 'Exit code 1: 1 failing' }, pk));
    at(800, fixTest);
    at(900, Object.assign({ ok: false, error: 'Exit code 1: 1 failing' }, pk));
    at(1500, { kind: 'tool', name: 'Edit', summary: 'src/auth/challenge.ts', file: 'src/auth/challenge.ts', agent: 'ag-test' });
    at(900, pk);
    at(700, { kind: 'task_update', id: '5', status: 'completed', agent: 'ag-test' });
    at(150, { kind: 'agent_stop', agent_id: 'ag-test' });
    // New signals: a failed command, a permission prompt, context compaction, token usage
    at(400, { kind: 'tool', name: 'Bash', summary: 'npm run lint', ok: false, error: 'Exit code 1: 2 lint errors' });
    at(300, { kind: 'waiting', text: 'Claude needs your permission to use Bash' });
    at(2500, { kind: 'tool', name: 'Bash', summary: 'npm run lint -- --fix' });
    at(300, { kind: 'compact', trigger: 'auto' });
    // Docs by main
    at(500, { kind: 'task_update', id: '7', status: 'in_progress' });
    at(1000, { kind: 'tool', name: 'Edit', summary: 'README.md', file: 'README.md' });
    at(900, { kind: 'tool', name: 'Edit', summary: 'CHANGELOG.md', file: 'CHANGELOG.md' });
    at(700, { kind: 'task_update', id: '7', status: 'completed' });
    at(600, { kind: 'stop' });
    at(50, { kind: 'usage', input: 58400, output: 14100, cacheRead: 468000, cacheWrite: 61000, cost: 0.91, agents: [
      { id: 'ag-ex', tokens: 61000, cost: 0.08 }, { id: 'ag-be', tokens: 118000, cost: 0.16 }, { id: 'ag-fe', tokens: 96000, cost: 0.13 },
      { id: 'ag-sec', tokens: 44000, cost: 0.05 }, { id: 'ag-test', tokens: 52000, cost: 0.06 }] });
    return E;
  }

  /* ---------- team snapshot (v1.7.0, #11) ---------- */
  // What a member's cockpit sends to the team board: an allowlist, field by field. Never descriptions,
  // tool calls, paths, cwd or the session id. A mission's label is the start of its prompt: shared only
  // with shareLabels on, scrubbed and cut to 80 characters (the user's decision, 11 Dec 2026).
  var SNAP = { sessions: 20, missions: 10, tasks: 200, bytes: 64 * 1024, text: 80 };
  var SECRET = /(^|[^A-Za-z0-9])(sk-|ghp_|gho_|github_pat_|xox|AKIA|eyJ)/;
  // Free text bound for the board, or null when it might be a path, URL, email address or secret.
  // A branch keeps its single slashes ("feat/x"); git forbids "\" and ":" in branch names anyway.
  function scrub(s, branch) {
    if (typeof s !== 'string') return null;
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufff8]/g, '').trim(); // the same list as board.js STRIP
    if (!s || /\\|:\/\/|@|[A-Za-z]:[\\/]/.test(s) || SECRET.test(s) || /[A-Za-z0-9_+=]{20,}/.test(s)) return null;
    if (branch ? /^\/|\/\/|\/$/.test(s) : s.indexOf('/') >= 0) return null;
    return s.slice(0, SNAP.text);
  }
  function snapMission(st, n, o, now) {
    var ms = st.missions[n - 1], ts = missionTasks(st, n), sum = summary(st, n, now), u = missionUsage(st, n), fc = forecast(st, n, now), ids = {};
    var agents = missionAgents(st, n).map(function (ag, i) {
      ids[ag.key] = 'a' + (i + 1);
      return { id: 'a' + (i + 1), type: scrub(String(ag.type)) || 'agent', status: ag.status };
    });
    var pre = n + ':';
    return {
      n: n, label: (o.shareLabels && scrub(ms.label)) || 'Mission ' + n, started: ms.started,
      done: missionState(st, n) === 'done' ? ts.reduce(function (a, tk) { return Math.max(a, tk.done || 0); }, 0) : null,
      eta: fc.eta == null ? null : fc.eta,
      counts: { tasks: sum.total, done: sum.done, run: sum.running, blocked: sum.blocked, stalled: sum.stalled },
      tokens: u ? u.tokens : null, cost: u && u.cost != null ? u.cost : null,
      tasks: ts.slice(0, SNAP.tasks).map(function (tk) {
        var id = String(tk.id).slice(0, 20);
        return { n: id, subject: (o.shareLabels && scrub(tk.subject)) || 'Task #' + id, status: tk.status, started: tk.started || null, done: tk.done || null,
          deps: tk.blockedBy.filter(function (k) { return k.indexOf(pre) === 0; }).map(function (k) { return k.slice(pre.length).slice(0, 20); }),
          agent: ids[tk.agentKey] || null, stalled: isStalled(st, tk, now) };
      }),
      agents: agents
    };
  }
  function snapSession(x, o, now) {
    var st = x.state, pid = typeof x.projectId === 'string' ? x.projectId : null;
    var s = { id: x.runId, project: pid, projectName: pid ? scrub(pid.split(/[\/:]/).pop()) : null };
    var br = o.shareLabels && scrub(st.meta.branch, true);
    if (br) s.branch = br;
    s.branchHash = x.branchHash || null;
    s.status = statusAt(st, now);
    s.last = st.meta.last || null;
    s.missions = [];
    for (var n = Math.max(1, st.missions.length - SNAP.missions + 1); n <= st.missions.length; n++) s.missions.push(snapMission(st, n, o, now));
    return s;
  }
  function byteLen(str) { return unescape(encodeURIComponent(str)).length; }
  // list: [{ state, projectId, branchHash, runId }] (the caller hashes the branch and picks a random run
  // id); o: { member, version, shareLabels, now }. Most recent session first; capped at SNAP.bytes by
  // dropping the oldest sessions, then the oldest missions, then halving the last one's tasks.
  function teamSnapshot(list, o) {
    var now = o.now || Date.now();
    var ss = list.filter(function (x) { return x && x.state; })
      .sort(function (a, b) { return (b.state.meta.last || 0) - (a.state.meta.last || 0); })
      .slice(0, SNAP.sessions).map(function (x) { return snapSession(x, o, now); });
    var out = { v: 1, member: o.member, version: o.version, t: now, sessions: ss };
    while (byteLen(JSON.stringify(out)) > SNAP.bytes) {
      var last = ss[ss.length - 1];
      if (ss.length > 1) ss.pop();
      else if (last && last.missions.length > 1) last.missions.shift();
      else if (last && last.missions.length && last.missions[0].tasks.length) last.missions[0].tasks.length = Math.floor(last.missions[0].tasks.length / 2);
      else break;
    }
    return out;
  }
  // One snapshot session back into a state the Flight Plan renderer draws (architecture A7). The
  // board validates snapshots first; keys here are built from numbers, never from snapshot strings.
  function fromSnapshot(sess) {
    var st = createState();
    st.meta.status = sess.status; st.meta.last = sess.last;
    (sess.missions || []).forEach(function (m) {
      if (!(m.n >= 1 && m.n <= 10000)) return;
      while (st.missions.length < m.n) st.missions.push({ n: st.missions.length + 1, started: m.started, label: 'Mission ' + (st.missions.length + 1) });
      st.missions[m.n - 1] = { n: m.n, started: m.started, label: m.label };
      st.mission = Math.max(st.mission, m.n);
      var keyOf = {};
      (m.agents || []).forEach(function (a, i) {
        var key = 'A' + (st.agentOrder.length + 1);
        keyOf['$' + a.id] = key;
        st.agents[key] = { key: key, realId: null, type: String(a.type), desc: '', status: a.status, launched: m.started, started: m.started, stopped: null,
          tools: 0, lastTool: null, tasks: [], parent: 'main', bg: false, idx: st.agentOrder.length };
        st.agentOrder.push(key);
      });
      (m.tasks || []).forEach(function (t) {
        var key = m.n + ':' + t.n, ag = t.agent != null ? keyOf['$' + t.agent] : null;
        st.tasks[key] = { key: key, id: String(t.n), mission: m.n, subject: String(t.subject), description: '', activeForm: '', status: t.status,
          created: t.started || m.started, started: t.started || null, done: t.done || null,
          blockedBy: (t.deps || []).map(function (d) { return m.n + ':' + d; }), blocks: [], owner: null, agentKey: ag || null, deleted: false, stalled: !!t.stalled };
        st.order.push(key);
        if (ag) st.agents[ag].tasks.push(key);
      });
      st.order.forEach(function (k) { var tk = st.tasks[k]; tk.blockedBy.forEach(function (b) { if (st.tasks[b]) st.tasks[b].blocks.push(k); }); });
      // An agent's lane runs from its first task's start to its last task's end.
      st.agentOrder.forEach(function (k) {
        var ag = st.agents[k], s0 = Infinity, e0 = 0;
        ag.tasks.forEach(function (tk) { tk = st.tasks[tk]; if (tk.started) s0 = Math.min(s0, tk.started); e0 = Math.max(e0, tk.done || 0); });
        if (s0 < Infinity) ag.launched = ag.started = s0;
        if (ag.status !== 'running') ag.stopped = Math.max(e0, ag.launched);
      });
    });
    return st;
  }

  // What happened after time t (#63): finished tasks, failures, loops, a wait on the operator, new missions. Lists cap at 5; doneCount is the true count.
  function since(st, t) {
    var done = [], failed = 0, loops = [], missions = [], loopCount = 0, missionCount = 0;
    st.order.forEach(function (id) { var tk = st.tasks[id]; if (tk && !tk.deleted && tk.status === 'completed' && tk.done > t) done.push({ id: tk.id, subject: tk.subject }); });
    st.marks.forEach(function (k) { if (k.t > t) { if (k.kind === 'err') failed++; else if (k.kind === 'loop') { loopCount++; if (loops.length < 5) loops.push(k.text); } } });
    st.missions.forEach(function (m) { if (m.started > t) { missionCount++; if (missions.length < 5) missions.push(m.label); } });
    return { done: done.slice(0, 5), doneCount: done.length, failed: failed, loops: loops, loopCount: loopCount, waiting: st.waiting && st.waiting.t > t ? st.waiting.text : null, missions: missions, missionCount: missionCount };
  }
  function versionLink(v) {
    return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? { text: 'v' + v, href: 'https://github.com/fbrinadze-gti/mission-cockpit/releases/tag/v' + v } : null;
  }
  return { stateView: stateView, changesByTask: changesByTask, PLAN_DECISIONS: PLAN_DECISIONS, missionTabs: missionTabs, since: since, versionLink: versionLink, scrub: scrub, teamSnapshot: teamSnapshot, fromSnapshot: fromSnapshot, createState: createState, LOOP_DEFAULTS: LOOP_DEFAULTS, KINDS: KINDS, posNum: posNum, fmtCost: fmtCost, apply: apply, summary: summary, missionState: missionState, iconState: iconState, lane: lane, heldUp: heldUp, taskOf: taskOf, asks: asks, sessionView: sessionView, openWaits: openWaits, dropWait: dropWait, storyText: storyText, plainDur: plainDur, storyGroups: storyGroups, turns: turns, alertsFor: alertsFor, isBlocked: isBlocked, isStalled: isStalled, recoveryPrompt: recoveryPrompt, isActive: isActive, statusAt: statusAt, ACTIVE_MS: ACTIVE_MS, lastActivity: lastActivity, busySince: busySince, STALL_MS: STALL_MS, HUNG_MS: HUNG_MS,
    APPS: APPS, appName: appName, missionTasks: missionTasks, busyStats: busyStats, markRow: markRow, missionAgents: missionAgents, estimate: estimate, estimateInfo: estimateInfo, planVsActual: planVsActual, taskAgentType: taskAgentType, busyAtOnce: busyAtOnce, BUSY_CAP: BUSY_CAP, missionUsage: missionUsage, missionReport: missionReport, missionTime: missionTime, took: took, recap: recap, replay: replay, pad: pad, segments: segments, visible: visible, marked: marked, label: label, esc: esc, clockStr: clockStr, hhmmss: hhmmss, dur: dur, compact: compact, forecast: forecast, demoScript: demoScript, trunc: trunc, SHELLS: SHELLS };
});
