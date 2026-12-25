(function () {
'use strict';
var Core = window.CockpitCore;
var $ = function (id) { return document.getElementById(id); };
var Gantt = window.CockpitGantt; // the Flight Plan renderer, shared with the team board (v1.7.0)
var theme = 'dark';
var SUN = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="3"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6L13 13M3 13l1.4-1.4M11.6 4.4L13 3"/></svg>';
var MOON = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z"/></svg>';
function th(html) { return Gantt.th(html, theme); }
function setTheme(t) { theme = t; document.documentElement.setAttribute('data-theme', t); var tb = $('theme-btn'); tb.innerHTML = t === 'light' ? MOON : SUN; tb.setAttribute('aria-label', 'Switch to ' + (t === 'light' ? 'dark' : 'light') + ' theme'); dirty = true; }
var st = Core.createState();
var sel = null;              // selected mission, null = follow latest
var hover = null;            // {type:'task'|'agent', key}
var demo = false, sessionId = null, es = null; // es: the page's one open stream
var dirty = true;
var summaryFooter = true;    // server setting: end COPY SUMMARY with the "Tracked with" link
var coreOpts = {};           // server settings: loop thresholds (from init)

function now() { return Date.now(); }
var pad = Core.pad, dur = Core.dur, compact = Core.compact, money = Core.fmtCost, esc = Core.label, clockStr = Core.clockStr, hhmmss = Core.hhmmss;
// Rewrite an element only when its HTML changes, so a hover or a click on it isn't lost mid-render.
function put(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }
var clockFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
function clockTime(t) { return clockFmt.format(t); } // "4:58 PM", as this browser writes it
// A button that shows and hides another element.
function setOpen(btn, el, open) { btn.setAttribute('aria-expanded', String(open)); el.hidden = !open; }
function ago(t) { var s = (now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; }
function usageTxt(u) { return u ? ' · ' + compact(u.tokens) + (u.cost != null ? ' · ' + money(u.cost) : '') : ''; }
var shortType = Gantt.shortType, sdur = Gantt.sdur;
function color(key) { return Gantt.color(st, key); }
function whoName(key) { if (key === 'main') return 'MAIN'; if (key === 'user') return 'OPERATOR'; var a = st.agents[key]; return a ? shortType(a.type) : String(key).toUpperCase(); }
function curMission() { return sel || st.mission; }
function ownerOf(tk) { return Gantt.ownerOf(st, tk); }
// LOOPING (#13): an amber badge on the crew card, with what it keeps doing underneath.
function loopOf(key) { return key ? st.loops[key] : null; }
function loopBadge(key) { var lp = loopOf(key); return lp ? '<span class="loopbadge" title="' + esc(lp.text) + '">LOOPING</span>' : ''; }
function loopLine(key) { var lp = loopOf(key); return lp ? '<div class="ln loop" title="' + esc(lp.text) + '">⟲ ' + esc(lp.text) + '</div>' : ''; }

var iconHref = $('favicon').getAttribute('href'), iconShown = null, ICON_DOT = { waiting: '#ffb347', done: '#3ee08f' };
function setFavicon(state) {
  if (state === iconShown) return;
  iconShown = state;
  var href = iconHref;
  if (state) href = href.replace('%3C/svg%3E', "%3Ccircle cx='25' cy='25' r='6' fill='" + ICON_DOT[state].replace('#', '%23') + "' stroke='%230c1117' stroke-width='2'/%3E%3C/svg%3E");
  $('favicon').setAttribute('href', href);
}

// Who asks a question, for a sentence.
function askerName(c) {
  var a = c.agent && st.agents[st.realIds[c.agent]];
  return a ? 'The ' + String(a.type || 'agent').split(':').pop() + (/agent$/i.test(a.type) ? '' : ' agent') : c.agent ? 'An agent' : 'Claude';
}

/* ---------- header, missions, kpis ---------- */
var STATUS = { active: 'Active', idle: 'Idle', ended: 'Ended', waiting: 'Waiting on you' };
function renderTop() {
  var m = st.missions[curMission() - 1];
  $('mission-name').textContent = m ? Core.visible(m.label) : Core.visible(st.meta.label) || 'Awaiting flight plan…';
  $('mission-name').title = m ? Core.visible(m.label) : '';
  $('project').textContent = Core.visible(st.meta.project) || '—';
  $('branch').textContent = Core.visible(st.meta.branch) || '—';
  var status = shownStatus = Core.statusAt(st, now()), s = $('status');
  s.className = 'num ' + status;
  s.textContent = demo && status === 'active' ? (demo === 'replay' ? 'Replay' : 'Demo') : STATUS[status] || '—';
  renderNotice();
  $('waiting-go').textContent = hasTask() ? 'Show the task' : 'Show me';
  var w = $('waiting');
  // The text is an alert, so it is written once; its age ticks outside it.
  var ask = CockpitReply.showing(), paired = CockpitReply.paired();
  if (st.waiting || ask) {
    w.style.display = 'flex';
    put($('waiting-text'), '<b>Waiting on you</b>' + esc(ask ? askerName(ask) + (ask.tool === 'ExitPlanMode' ? ' wants you to review a plan' : ' has a question') : st.waiting.text));
    // Only a question or a plan can be answered here: a permission stays in the terminal.
    var left = demoUntil && demoLeft();
    var how = demoUntil ? CockpitReply.hasDraft() ? '. The demo waits for you to send it' : '. The demo carries on by itself in ' + dur(Math.max(0, left)) : ask ? '' : !paired ? '. Answer in Claude Code'
      : CockpitReply.asks(st) ? '' : '. This one is answered in the terminal';
    $('waiting-age').textContent = 'For ' + dur(now() - (ask || st.waiting).t) + how;
  }
  else { w.style.display = 'none'; put($('waiting-text'), ''); }
  $('recap-btn').hidden = !curMission() || Core.missionState(st, curMission()) !== 'done';
  $('share-btn').hidden = $('recap-btn').hidden || Core.missionState(shareFrom(), curMission()) !== 'done';
  setFavicon(Core.iconState(st));
  renderNotify();
  document.title = (st.waiting ? '⚠ Waiting · ' : '') + 'Mission Cockpit';
  renderClock();

  var tabs = '';
  if (st.missions.length > 1) {
    tabs += '<button class="tab follow' + (sel ? '' : ' on') + '" data-m="0">● FOLLOW LIVE</button>';
    var mt = Core.missionTabs(st), byN = {};
    st.missions.forEach(function (mm) { byN[mm.n] = mm; });
    if (mt.shelf.length) {
      tabs += '<select class="shelf' + (mt.shelf.indexOf(sel) >= 0 ? ' on' : '') + '" aria-label="Finished missions"><option value="">✓ ' + mt.shelf.length + ' done ▾</option>';
      mt.shelf.forEach(function (n) {
        var s = Core.summary(st, n);
        tabs += '<option value="' + n + '"' + (sel === n ? ' selected' : '') + '>✓ M' + n + ' ' + esc(Core.trunc(byN[n].label, 46)) + ' · ' + s.done + '/' + s.total + '</option>';
      });
      tabs += '</select>';
    }
    mt.inline.forEach(function (n) {
      var mm = byN[n], sum = Core.summary(st, mm.n), ms = Core.missionState(st, mm.n);
      tabs += '<button class="tab' + (ms ? ' ' + ms : '') + (sel === mm.n ? ' on' : '') + '" data-m="' + mm.n + '" title="' + esc(mm.label) + (ms === 'done' ? ' — complete' : ms === 'live' ? ' — in flight' : '') +
        '"><span class="n">' + (ms === 'done' ? '✓ ' : ms === 'live' ? '🚀 ' : '') + 'M' + mm.n + '</span>' + esc(Core.trunc(mm.label, 46)) + ' · ' + sum.done + '/' + sum.total + '</button>';
    });
  }
  put($('missions'), tabs);

  var k = Core.summary(st, curMission());
  $('k-total').textContent = k.total; $('k-done').textContent = k.done; $('k-run').textContent = k.running;
  $('k-blocked').textContent = k.blocked; $('k-queued').textContent = k.queued; $('k-agents').textContent = k.agentsActive;
  $('k-tools').textContent = k.tools; $('k-files').textContent = k.files; $('k-stalled').textContent = k.stalled;
  $('done-of').textContent = k.total ? k.done + ' of ' + k.total : '—';
  var u = k.usage;
  $('cost').textContent = !u ? '—' : u.cost != null ? money(u.cost) : compact(u.tokens) + ' tokens';
  put($('k-usage'), !u ? '—' : u.cost != null ? esc(money(u.cost)) + '<span class="sub">' + esc(compact(u.tokens)) + ' tok</span>' : esc(compact(u.tokens)) + '<span class="sub">' + (st.usage && st.usage.unpriced ? 'tok · cost ?' : 'tok') + '</span>');
  $('k-usage').title = u && u.cost == null && st.usage && st.usage.unpriced ? 'No price for: ' + st.usage.unpriced.join(', ') : '';
  ['k-total', 'k-done', 'k-run', 'k-queued', 'k-blocked', 'k-stalled', 'k-agents', 'k-tools', 'k-files'].forEach(function (id) {
    $(id).parentNode.classList.toggle('zero', $(id).textContent === '0');
  });
  var T = Math.max(1, k.total);
  put($('progress'), '<i style="width:' + (k.done / T * 100) + '%;background:var(--green)"></i><i style="width:' + (k.running / T * 100) + '%;background:var(--cyan)"></i>');
}
function renderClock() {
  var m = st.missions[curMission() - 1];
  var start = m ? m.started : st.meta.started;
  var end = Core.statusAt(st, now()) === 'active' ? now() : (st.meta.last || now());
  $('clock').textContent = start ? clockStr(end - start) : 'T+00:00';
}
$('missions').addEventListener('click', function (e) {
  var b = e.target.closest('button.tab'); if (!b) return;
  var n = +b.getAttribute('data-m'); sel = n || null; dirty = true;
});
$('nums-btn').addEventListener('click', function () { setOpen(this, $('kpis'), $('kpis').hidden); });
$('menu-btn').addEventListener('click', function () { this.setAttribute('aria-expanded', String($('top').classList.toggle('menu'))); });
// On a phone the choices above the timeline live in the menu, so the first screen is left for the tasks.
var phone = matchMedia('(max-width:720px)');
function placeTools() {
  var to = $(phone.matches ? 'menu-tools' : 'tools');
  if ($('nums-btn').parentNode !== to) [$('feed-seg'), $('nums-btn')].forEach(function (el) { to.insertBefore(el, phone.matches ? null : $('legend')); });
}
phone.addEventListener('change', placeTools); placeTools();
// To the card Claude is waiting on, else to the row; one that belongs to no task waits in the Mission row.
$('waiting-go').addEventListener('click', function () {
  sel = null; if (view !== 'tasks' || feedView === 'changes') setView('tasks');
  renderAll();
  var ask = CockpitReply.showing(), to = ask && ask.el.querySelector('input,.rp-scroll');
  if (to) { ask.el.scrollIntoView({ block: 'center' }); to.focus({ preventScroll: true }); return; }
  var b = $('turns').hidden ? $('rows').querySelector('.s-needs button') : waitingLine(); if (!b) return;
  b.focus({ preventScroll: true }); b.scrollIntoView({ block: 'center' });
});
$('missions').addEventListener('change', function (e) { sel = +e.target.value || null; dirty = true; });

/* ---------- gantt ---------- */
var lastSch = null;

// Only the kinds the current view shows (D10).
var LEGEND = [['done', 'background:var(--green)', 'done'], ['work', 'background:var(--cyan)', 'working'], ['inflight', 'background:var(--cyan)', 'working'],
  ['needs', 'background:var(--amber)', 'needs you'], ['stuck', 'background:var(--red)', 'stuck'], ['forecast', 'background:transparent;border:1px dashed var(--dim)', 'forecast'],
  ['ghost', 'background:transparent;border:1px dashed var(--ink)', 'planned'], ['critical', 'background:var(--cyan);height:2px;vertical-align:3px', 'critical path'],
  ['busy', 'background:var(--ink)', 'busy'], ['idle', 'background:repeating-linear-gradient(45deg,var(--line2) 0 2px,transparent 2px 4px)', 'idle'],
  ['err', 'background:var(--red);width:9px;clip-path:polygon(0 0,100% 0,50% 100%)', 'failure'], ['loop', 'background:var(--amber);width:9px;border-radius:50%', 'looping'],
  ['compact', 'background:var(--violet);width:9px;clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%)', 'compacted']];
function renderLegend(kinds) {
  put($('legend'), LEGEND.filter(function (x) { return kinds[x[0]]; }).map(function (x) { return '<span><i style="' + x[1] + '"></i>' + x[2] + '</span>'; }).join(''));
}
var truth = null;            // the recording at full length, while REPLAY plays it
// Plan vs. actual; REPLAY passes the recording so the verdict uses its real times (gantt.js).
function pvaFor(m) { return Gantt.pvaFor(st, m, demo === 'replay' ? truth : null); }
var BASIS = { median: 'median of this session\'s tasks', prior: 'history for this project', elapsed: 'half the elapsed time' };
// The SVG is rebuilt as the clock moves: keep keyboard focus on the same row or lane across it (D4).
function keepFocus(svg, html) {
  var a = document.activeElement, fk = a && svg.contains(a) ? a.getAttribute('data-key') : null;
  put(svg, html);
  if (fk) { var el = svg.querySelector('[data-key="' + fk.replace(/"/g, '') + '"]'); if (el && el !== document.activeElement) el.focus({ preventScroll: true }); }
}
/* ---------- AGENTS view (#14): one lane per agent ---------- */
var view = 'tasks';
try { if (localStorage.getItem('cockpit-view') === 'agents') view = 'agents'; } catch (e) {}
function setView(v) {
  view = v; try { localStorage.setItem('cockpit-view', v); } catch (e) {}
  if (feedView === 'changes') setFeed(lastFeed); else showFeed();
  unpin(); hover = null; dirty = true;
}
document.querySelectorAll('[data-view]').forEach(function (b) {
  b.addEventListener('click', function (e) { e.stopPropagation(); setView(b.getAttribute('data-view')); });
});

// Now, or the whole mission (gantt.js windowOf). A finished one always shows whole, so it has no switch.
var range = 'now';
try { if (localStorage.getItem('cockpit-range') === 'all') range = 'all'; } catch (e) {}
function showRange() { document.querySelectorAll('[data-range]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-range') === range)); }); }
document.querySelectorAll('[data-range]').forEach(function (b) {
  b.addEventListener('click', function () {
    range = b.getAttribute('data-range'); try { localStorage.setItem('cockpit-range', range); } catch (e) {}
    showRange(); dirty = true;
  });
});
showRange();
function lanesOf(m, t) { return Gantt.lanesOf(st, m, t); }
function laneTip(key, full) {
  var m = curMission(), t = now(), ln = lanesOf(m, t).filter(function (x) { return x.key === key; })[0];
  if (!ln) return '';
  var a = st.agents[key], b = Core.busyStats(st, key, ln.s, ln.e), idleMs = b.idle.reduce(function (n, g) { return n + g[1] - g[0]; }, 0);
  var u = key === 'main' ? st.mainUsage : a && a.usage, marks = st.marks.filter(function (mk) { return mk.agent === key && mk.t >= ln.s && mk.t <= ln.e; });
  var rows = [['STATUS', key === 'main' ? String(shownStatus || st.meta.status).toUpperCase() : a.status.toUpperCase()], ['LAUNCHED', hhmmss(ln.s)],
    ['BUSY', b.pct + '%  (' + dur(b.busyMs) + ' of ' + dur(ln.e - ln.s) + ')'], ['IDLE GAPS', b.idle.length ? b.idle.length + '  (' + dur(idleMs) + ')' : 'none'],
    ['TOOL CALLS', String(key === 'main' ? Core.summary(st, m).tools - st.agentOrder.reduce(function (n, k) { return n + st.agents[k].tools; }, 0) : a.tools)],
    ['LAST TOOL', (key === 'main' ? st.mainLast : a.lastTool) || '—'], ['TOKENS', u ? compact(u.tokens) : '—'], ['COST', u && u.cost != null ? money(u.cost) : '—'],
    ['MARKS', marks.length ? marks.map(function (mk) { return mk.kind; }).join(', ') : 'none']];
  return '<div class="t1">' + esc(whoName(key)) + '</div><div class="t2">' + esc(key === 'main' ? 'Orchestrator' : a.desc) + '</div>' +
    '<table>' + rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
    (full ? '' : '<div style="color:var(--dim);margin-top:6px">click to pin</div>');
}
function tipFor(key, full) {
  if (key && key.indexOf('lane:') === 0) return laneTip(key.slice(5), full) || null;
  return key && st.tasks[key] ? taskTip(st.tasks[key], full) : null;
}
function renderLanes() {
  var wrap = $('gantt-wrap'), svg = $('gantt'), t = now();
  wrap.className = 'lanes'; $('rows').hidden = true; placeSlot();
  var r = Gantt.lanes(st, curMission(), { now: t, width: wrap.clientWidth, theme: theme, truth: demo === 'replay' ? truth : null, running: TONES.work[1], clock: true });
  var em = wrap.querySelector('.empty');
  if (!r) {
    svg.setAttribute('width', 0); svg.setAttribute('height', 0); put(svg, ''); renderLegend({});
    if (!em) wrap.insertAdjacentHTML('beforeend', '<div class="empty"><b>NO CREW YET</b>Lanes appear once Claude starts the mission…</div>');
    return;
  }
  if (em) em.remove();
  svg.setAttribute('width', r.width); svg.setAttribute('height', r.height); svg.setAttribute('viewBox', '0 0 ' + r.width + ' ' + r.height);
  keepFocus(svg, r.svg);
  renderLegend(r.kinds);
  if (pinned) { var ph = tipFor(pinned, true); if (ph) put(tip, ph); }
  renderEta(r.fc, r.pva, t);
}
// The header's ETA, or once the mission is done its verdict against the ETA at start (P2); both views.
function renderEta(fc, pva, t) {
  if (pva) {
    $('eta-lbl').textContent = 'Plan vs. actual';
    put($('eta'), esc(dur(pva.actual)) + ' <span style="color:var(--dim)">vs ' + esc(dur(pva.planned)) + ' plan</span> <span style="color:var(--' + (pva.diff > 0 ? 'amber' : 'green') + ')">(' + (pva.pct > 0 ? '+' : pva.pct < 0 ? '−' : '') + Math.abs(pva.pct) + '%)</span>');
  } else {
    $('eta-lbl').textContent = 'Expected finish';
    put($('eta'), fc.eta == null ? 'Done' : st.meta.status === 'ended' ? '—' : esc('About ' + clockTime(fc.eta)));
    $('eta').title = fc.eta == null ? '' : 'In ' + dur(Math.max(0, fc.eta - t));
  }
}

/* ---------- the timeline's rows (v1.13.0): one per task, with its story ---------- */
// Row state -> [word, colour of its bar]. Paused: under way, but the turn or the session is over.
var TONES = { done: ['Done', '#3ee08f'], work: ['Working', '#4fd1ff'], needs: ['Needs you', '#ffb347'], stuck: ['Stuck', '#ff5d5d'],
  paused: ['Paused', '#7b8a99'], wait: ['Waiting', '#7b8a99'], ready: ['Ready', '#7b8a99'], none: ['', '#7b8a99'] };
var STORY_CLS = { failed: 'bad', stuck: 'bad', waiting: 'ask', done: 'good' };
var feedView = 'story';      // 'story' or 'details' in every open row, or 'changes' in place of the rows
try { if (localStorage.getItem('cockpit-feed') === 'details') feedView = 'details'; } catch (e) {}
var rowEls = {};             // task key (or 'mission') -> the row's elements, kept across redraws
var userOpen = {};           // the same keys -> open or closed by hand, which wins over the default
var saidWords = null;        // the state words last drawn, to announce the ones that change

var lastFeed = feedView;     // what the rows show when you come back from the changes; Changes itself is not remembered
function setFeed(v) {
  feedView = v;
  if (v === 'changes') loadChanges();
  else { lastFeed = v; try { localStorage.setItem('cockpit-feed', v); } catch (e) {} }
  showFeed(); placeSlot(); logSig = ''; dirty = true;
}
function showFeed() {
  document.querySelectorAll('[data-feed]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-feed') === feedView)); });
  var changes = feedView === 'changes';
  document.querySelectorAll('[data-view]').forEach(function (b) { b.setAttribute('aria-pressed', String(!changes && b.getAttribute('data-view') === view)); });
  $('log-panel').hidden = feedView !== 'details';
  $('changes-panel').hidden = !changes; $('gantt-panel').hidden = $('legend').hidden = changes;
}
document.querySelectorAll('[data-feed]').forEach(function (b) { b.addEventListener('click', function () { setFeed(b.getAttribute('data-feed')); }); });
showFeed();

// The waiting or stuck item still open on this task (null: on no task).
function openItem(kind, key) {
  for (var k in st.storyOpen) { var it = st.storyOpen[k]; if (it.kind === kind && it.task === key) return it; }
  return null;
}
function toneOf(tk, t) {
  if (tk.status === 'completed') return 'done';
  if (st.waiting && openItem('waiting', tk.key)) return 'needs';
  if (tk.status === 'pending') return Core.isBlocked(st, tk) ? 'wait' : 'ready';
  var ag = tk.agentKey && st.agents[tk.agentKey], status = Core.statusAt(st, t);
  if (status === 'ended' || (status === 'idle' && !(ag && ag.status === 'running'))) return 'paused';
  return openItem('stuck', tk.key) || Core.isStalled(st, tk, t) ? 'stuck' : 'work';
}
function andList(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
// The row already names its task, so its sentences say "this task".
function sentence(it, tk, t) {
  var text = Core.storyText(st, it, t);
  return tk ? text.replace('“' + Core.trunc(tk.subject, 90) + '”', function () { return 'this task'; }) : text;
}
// What is happening in a task now, in one sentence.
function lineOf(tk, tone, items, t) {
  if (tone === 'wait') return 'Waiting for ' + andList(tk.blockedBy.filter(function (k) { var b = st.tasks[k]; return b && !b.deleted && b.status !== 'completed'; }).map(function (k) { return '#' + st.tasks[k].id; }));
  if (tone === 'ready') return 'Ready to start';
  var it = tone === 'needs' ? openItem('waiting', tk.key) : tone === 'stuck' ? openItem('stuck', tk.key) : null;
  if (tone === 'stuck' && !it) return 'No activity for ' + dur(t - Core.lastActivity(st, tk));
  if (tone === 'done') {
    it = items.filter(function (x) { return x.kind === 'done'; }).pop();
    if (!it) return 'Finished at ' + clockTime(tk.done) + (tk.started ? ', after ' + dur(tk.done - tk.started) : ''); // the story keeps only so much
  }
  it = it || items[items.length - 1];
  return it ? sentence(it, tk, t) : tk.activeForm || TONES[tone][0];
}
function storyHtml(items, tk, t) {
  if (!items.length) return '<p class="ds">' + (tk && tk.started ? 'Started at ' + esc(clockTime(tk.started)) + (tk.done ? ', finished at ' + esc(clockTime(tk.done)) : '') + '. Earlier activity is no longer kept.' : 'Nothing has happened here yet.') + '</p>';
  return '<ol class="story">' + items.map(function (it) {
    return '<li><time>' + esc(clockTime(it.t)) + '</time><span class="' + (STORY_CLS[it.kind] || '') + '">' + esc(sentence(it, tk, t)) + '</span></li>';
  }).join('') + '</ol>';
}
// The raw log lines of one task: its agent's, while it was on it. key null: the lines of no task.
function taskLog(key) {
  var lines = st.log.filter(function (l) { return Core.markRow(st, { agent: l.who, t: l.t }) === key; }).slice(-100);
  return lines.length ? th(lines.map(logLine).join('')) : '<p class="ds">Nothing logged here yet.</p>';
}

function newRow(key) {
  function add(to, tag, cls) { var e = document.createElement(tag); e.className = cls; to.appendChild(e); return e; }
  var el = document.createElement('section'), th = add(el, 'div', 'th'), r = { el: el, th: th, btn: add(th, 'button', 'txt'), slot: add(th, 'div', 'bar-slot'), body: add(el, 'div', 'tb'), act: add(el, 'div', 'act') };
  el.setAttribute('data-key', key);
  r.body.id = 'tb-' + key; r.btn.setAttribute('aria-controls', r.body.id);
  r.btn.addEventListener('click', function () { userOpen[key] = r.btn.getAttribute('aria-expanded') !== 'true'; dirty = true; });
  var copy = r.copy = add(r.act, 'button', 'btn'); copy.textContent = 'Copy recovery prompt';
  copy.addEventListener('click', function () {
    var tk = st.tasks[key], p = tk && Core.recoveryPrompt(st, tk, now());
    if (p) copyText(p, function (ok) { copy.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(function () { copy.textContent = 'Copy recovery prompt'; }, 1500); });
  });
  return r;
}
function drawRow(key, tone, name, line, open, body) {
  var r = rowEls[key];
  if (r.tone !== tone) { r.tone = tone; r.el.className = 'task s-' + tone; }
  put(r.btn, '<span class="t1"><span class="nm">' + name + '</span><span class="wd">' + TONES[tone][0] + '</span></span><span class="sn">' + esc(line) + '</span>');
  if (r.open !== open) { r.open = open; setOpen(r.btn, r.body, open); }
  // A stuck task's recovery prompt, and a note to Claude where this page can send one.
  var note = open && key !== 'fold' && CockpitReply.noteButton(key === 'mission' ? null : key);
  if (note) { if (note.parentNode !== r.act) r.act.appendChild(note); } else if (open && r.note) r.note.remove();
  r.note = note || (open ? null : r.note);
  r.copy.hidden = tone !== 'stuck';
  r.act.hidden = !(open && (note || tone === 'stuck'));
  if (open) put(r.body, body());
}
// Text (or a pick) somebody has put in the fields of el.
function typedIn(el) {
  return !!el && [].some.call(el.querySelectorAll('input,textarea'), function (i) { return i.type === 'radio' || i.type === 'checkbox' ? i.checked : i.value.trim(); });
}
// A note on this row has not been sent, also one from before another session was open.
function noted(k) { return CockpitReply.noteDraft(k === 'mission' ? null : k); }
// Open or closed by hand, else by its state; a note being typed keeps its row open.
function openRow(k, dflt) { return k in userOpen ? userOpen[k] : dflt || noted(k); }
// The order of the rows: what needs you, what is stuck, the Mission row, then the plan. Once more than five tasks are
// done and something is still open, all but the last finished one share one row. Nothing moves by itself while
// somebody points at the list, touches it or is inside it.
var order = { m: 0, keys: [], folded: {} }, homed = null, atRows = false, rowsBox = $('gantt-wrap');
rowsBox.addEventListener('pointerenter', function () { atRows = true; });
rowsBox.addEventListener('pointerleave', function () { atRows = false; dirty = true; });
rowsBox.addEventListener('keydown', function () { homed = null; });
rowsBox.addEventListener('focusout', function () { dirty = true; });
function arrange(m, plan, hasMission, tones) {
  var all = (hasMission ? ['mission'] : []).concat(plan), keys, folded = {};
  if (order.m === m && (atRows || (rowsBox.contains(document.activeElement) && document.activeElement !== homed))) {
    keys = order.keys.filter(function (k) { return k === 'fold' || all.indexOf(k) >= 0; });
    folded = order.folded;
    all.forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
  } else {
    var done = plan.filter(function (k) { return tones[k] === 'done'; }).sort(function (a, b) { return st.tasks[a].done - st.tasks[b].done; });
    if (done.length > 5 && done.length < plan.length) done.slice(0, -1).forEach(function (k) { if (!noted(k)) folded[k] = 1; });
    var rank = function (k) { return tones[k] === 'needs' ? 0 : tones[k] === 'stuck' ? 1 : k === 'mission' ? 2 : 3; };
    all.sort(function (a, b) { return rank(a) - rank(b); });
    var inFold = all.filter(function (k) { return folded[k]; });
    keys = all.filter(function (k) { return !folded[k]; });
    if (inFold.length) keys.splice.apply(keys, [all.indexOf(inFold[0]), 0, 'fold'].concat(inFold));
  }
  order = { m: m, keys: keys, folded: folded };
}
// Brings the rows up to date and says where the page put them, for the chart behind (Gantt.tasks opts.layout).
function renderRows(m, t) {
  var box = $('rows'), groups = Core.storyGroups(st, m || 1), rest = groups.length && !groups[groups.length - 1].task ? groups.pop() : null, seen = {}, words = {}, said = [];
  var ask = rest && st.waiting && rest.items.indexOf(openItem('waiting', null)) >= 0;
  var plan = groups.map(function (g) { return g.task; }), tones = { mission: ask ? 'needs' : 'none' }, held = homed && document.activeElement === homed;
  plan.forEach(function (k) { tones[k] = toneOf(st.tasks[k], t); });
  arrange(m, plan, !!rest, tones);
  var inFold = order.keys.filter(function (k) { return order.folded[k]; });
  var keys = order.keys.filter(function (k) { return k === 'fold' ? inFold.length : !order.folded[k] || userOpen.fold; }), at = box.firstChild;
  keys.forEach(function (k) { seen[k] = 1; });
  Object.keys(rowEls).forEach(function (k) {
    if (seen[k]) return;
    var el = rowEls[k].el; delete rowEls[k];
    if (el.contains($('reply-slot'))) placeSlot();
    if (at === el) at = el.nextSibling;
    el.remove();
  });
  keys.forEach(function (k) {
    var el = (rowEls[k] || (rowEls[k] = newRow(k))).el;
    if (el === at) { at = el.nextSibling; return; }
    var scroll = keepScroll();
    box.insertBefore(el, at);
    scroll();
  });
  if (rowEls.fold) {
    drawRow('fold', 'none', inFold.length + ' done', inFold.map(function (k) { return '#' + st.tasks[k].id; }).join(', '), !!userOpen.fold, function () { return ''; });
    rowEls.fold.body.hidden = true; // it opens to the rows below it
  }
  if (held) { // moving or folding its row took the focus out of the button
    if (!box.contains(homed) && rowEls.fold) homed = rowEls.fold.btn;
    if (document.activeElement !== homed) homed.focus({ preventScroll: true });
  }
  if (rest) {
    var tone = tones.mission, isOpen = openRow('mission', ask);
    drawRow('mission', tone, 'Mission', sentence(ask ? openItem('waiting', null) : rest.items.filter(function (x) { return x.kind !== 'mission' && !(x.task && st.tasks[x.task] && st.tasks[x.task].deleted); }).pop() || rest.items[0], null, t), !!isOpen, function () {
      return feedView === 'details' ? taskLog(null) : storyHtml(rest.items, null, t);
    });
  }
  groups.forEach(function (g) {
    var tk = st.tasks[g.task], tone = tones[g.task], dflt = tone === 'work' || tone === 'stuck' || tone === 'needs';
    words[g.task] = tone;
    if (saidWords && saidWords[g.task] && saidWords[g.task] !== tone) said.push('Task ' + tk.id + ' ' + Core.trunc(tk.subject, 60) + ': ' + TONES[tone][0]);
    if (rowEls[g.task]) drawRow(g.task, tone, '<i>#' + esc(tk.id) + '</i>' + esc(tk.subject), lineOf(tk, tone, g.items, t), openRow(g.task, dflt), function () {
      return (tk.description ? '<p class="ds">' + esc(tk.description) + '</p>' : '') + (feedView === 'details' ? taskLog(g.task) : storyHtml(g.items, tk, t));
    });
  });
  if (said.length) $('live').textContent = Core.visible(said.join('. '));
  saidWords = words;
  placeSlot();
  return plan;
}
// Read after every row is written, so the browser lays the page out once.
function rowLayout(keys, over) {
  var rows = {}, first = (rowEls[keys.filter(function (k) { return rowEls[k]; })[0]] || rowEls.fold).slot;
  keys.forEach(function (k) {
    var r = rowEls[k] || rowEls.fold, h = r.slot.offsetHeight, tone = rowEls[k] ? r.tone : 'done';
    rows[k] = { y: r.el.offsetTop, h: r.th.offsetHeight, cy: r.slot.offsetTop + h / 2, tone: tone, folded: !rowEls[k], color: TONES[tone][1], fill: r.tone === 'needs' ? '#2a1d05' : null };
  });
  return { left: first.offsetLeft, over: over, names: first.offsetLeft > 100, height: $('rows').offsetHeight, rows: rows };
}
// Something in a row changed height on its own (a reply being typed, a font): move the bars with it.
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(function () { dirty = true; }).observe($('rows'));

/* ---------- the reply slot: where a question from Claude opens ---------- */
// One element, outside everything drawn from a string. replySlot(key) puts it under that task's row and returns
// it; null, or a task with no row on screen (another mission, AGENTS, ALL SESSIONS), puts it under the header.
var slotKey = null, slotEl = $('reply-slot'), slotHome = $('slot-home');
// Moving an element resets its scroll: call this before, and what it returns after.
function keepScroll() {
  var sc = slotEl.querySelector('.rp-card:not([hidden]) .rp-scroll'), top = sc ? sc.scrollTop : 0;
  return function () { if (top) sc.scrollTop = top; };
}
function replySlot(key) { slotKey = key; placeSlot(); return slotEl; }
function placeSlot() {
  var row = slotKey != null && view === 'tasks' && feedView !== 'changes' && !hangarMode && rowEls[slotKey], to = row ? row.el : slotHome;
  if (slotEl.parentNode === to) return;
  // Moving an element takes the focus out of it: put it back, with the cursor where it was.
  var a = document.activeElement, had = a && slotEl.contains(a), from = null, upto = null, scroll = keepScroll();
  if (had) try { from = a.selectionStart; upto = a.selectionEnd; } catch (e) {} // not every input has a cursor
  to.insertBefore(slotEl, row ? row.body : null); // above the task's story, so a question is on the first screen
  scroll();
  if (!had) return;
  a.focus({ preventScroll: true });
  if (from != null && a.setSelectionRange) a.setSelectionRange(from, upto);
}
// What was said under a row has been read: the focus goes from it to the row's own button. homed is a button the page
// put the focus on by itself: until a key is pressed there, that does not hold the rows in place.
function moveOn() {
  var row = slotEl.parentNode !== slotHome && rowEls[slotKey];
  if (!row) return true;
  if (typedIn(row.note)) return false;
  homed = row.btn; homed.focus({ preventScroll: true }); dirty = true;
  return true;
}
window.CockpitPage = { replySlot: replySlot };

/* ---------- Changes: the session's files and diffs, by task (review.js) ---------- */
var changesData = null, changesBusy = false;
function loadChanges() {
  if (demo === true) { changesData = CockpitDemo.changes(st); return; }
  if (changesBusy || !CockpitReply.paired()) return;
  changesBusy = true;
  var from = visits;
  // getChanges holds the key and takes only the session, so load's own path and headers are not used.
  CockpitReview.load(sessionId, '', function () { return CockpitReply.getChanges(sessionId); }).then(function (d) {
    if (from !== visits) return; // another session is open now
    changesBusy = false; dirty = true;
    if (d.status !== 403) changesData = d; // 403: the lock shows; what was there, and its comments, stay
  });
}
function renderChanges() {
  var on = demo === true || CockpitReply.paired(), go = $('changes-go');
  $('changes').hidden = !on; go.hidden = on === null || (demo === 'replay' && !on); go.disabled = changesBusy;
  $('changes-say').textContent = on === false ? 'To see the changed files and their diffs, turn on answering. It takes one code, once per browser, and also lets you answer Claude from here.'
    : demo === true ? 'Sample changes from the demo, by task. Select a line to comment on it.'
    : 'What changed in the project folder since this session started, by task. Select a line to comment on it.' + (changesData && changesData.note ? ' ' + changesData.note : '');
  go.textContent = on === false ? 'Turn on answering' : changesBusy ? 'Reading' : 'Refresh';
  if (!on) return;
  CockpitReview.render($('changes'), { data: changesData, onNote: function (text, taskKey) {
    return demo === true ? Promise.resolve({ ok: false, message: 'This is a demo, so nothing is sent. Your comments are still here.' }) : CockpitReply.note(text, taskKey);
  } });
}
$('changes-go').addEventListener('click', function () {
  if (demo !== true && CockpitReply.paired() === false) return CockpitReply.turnOn();
  loadChanges(); dirty = true;
});
// Something for Claude that has not been sent: this page then never leaves by itself.
// all: also what waits in the sessions this page showed before.
function unsent(all) { return CockpitReply.hasDraft(all) || CockpitReview.hasDraft($('changes'), all ? undefined : shownSid()); }

// The Changes button says when this session has comments that were not sent.
function markChanges() {
  put(document.querySelector('[data-feed="changes"]'), 'Changes' + (CockpitReview.hasDraft($('changes'), shownSid()) ? '<span aria-hidden="true"> •</span><span class="sr">, unsent comments</span>' : ''));
}

function hasTask() { return st.order.some(function (k) { return !st.tasks[k].deleted; }); }
// Where "Show me" leads on the turns: the newest turn's last line about waiting.
function waitingLine() {
  var turn = $('turns-list').querySelector('section'), line = turn && [].slice.call(turn.querySelectorAll('.ask')).pop();
  if (line) line.setAttribute('tabindex', '-1');
  return line;
}
// One section per turn, kept across redraws like the rows, so the text stays put under whoever is reading it.
// The turn with no prompt has a start that moves as a long session drops its oldest items, so it is not keyed by it.
function drawTurns(turns, t) {
  var list = $('turns-list'), old = {}, seen = {};
  [].slice.call(list.children).forEach(function (el) { old[el.getAttribute('data-t')] = el; });
  var keys = turns.slice().reverse().map(function (u) {
    var k = u.asked == null ? 'earlier' : String(u.t);
    while (seen[k]) k += '+'; // two prompts in the same millisecond
    seen[k] = 1; return k;
  }).reverse();
  Object.keys(old).forEach(function (k) { if (!seen[k]) old[k].remove(); });
  var at = list.firstChild;
  turns.forEach(function (u, i) {
    var el = old[keys[i]];
    if (!el) { el = document.createElement('section'); el.setAttribute('data-t', keys[i]); }
    var asked = u.asked == null ? 'Earlier work' : Core.storyText(st, { kind: 'prompt', who: 'main', text: u.asked }, t);
    put(el, '<h2>' + esc(asked) + '</h2>' + (u.items.length ? storyHtml(u.items, null, t) : ''));
    if (el === at) at = el.nextSibling; else list.insertBefore(el, at);
  });
}
// A session without tasks (v1.14.0): what happened, turn by turn, in place of the timeline. True when it drew them.
// A session with nothing to tell yet keeps the timeline's first-run help.
function renderTurns(m, t) {
  var box = $('turns'), slot = $('turns-note');
  var turns = view === 'tasks' && !hasTask() ? Core.turns(st) : [];
  var on = turns.length > 0;
  box.hidden = !on; $('gantt-wrap').hidden = on;
  $('gantt-panel').setAttribute('aria-label', on ? 'What happened' : 'Timeline');
  if (!on) {
    // The first task: a note being written goes on in the Mission row, and so does the cursor.
    var a = document.activeElement, typing = slot.contains(a);
    if (view === 'tasks' && (typing || typedIn(slot))) {
      userOpen.mission = true; $('rows').hidden = false; renderRows(m, t);
      slot.textContent = ''; // carried once
      if (typing) a.focus({ preventScroll: true });
    }
    return false;
  }
  var rows = rowEls; rowEls = {}; placeSlot(); // no rows here, so a question opens above the turns
  Object.keys(rows).forEach(function (k) { rows[k].el.remove(); });
  var note = CockpitReply.noteButton(null);
  if (slot.firstChild !== note) { slot.textContent = ''; if (note) slot.appendChild(note); }
  drawTurns(turns, t);
  put($('eta'), '—'); renderLegend({}); saidWords = null;
  return true;
}

function renderGantt() {
  if (feedView === 'changes' || view === 'agents') $('range-seg').hidden = true;
  if (feedView === 'changes') { // the chart is out of sight: only the header needs its forecast
    if (Core.missionTasks(st, curMission()).length) renderEta(Core.forecast(st, curMission(), now()), pvaFor(curMission()), now());
    saidWords = null;
    return renderChanges();
  }
  if (renderTurns(curMission(), now())) return;
  if (view === 'agents') return renderLanes();
  var wrap = $('gantt-wrap'), svg = $('gantt'), t = now(), m = curMission();
  $('rows').hidden = false;
  var keys = renderRows(m, t);
  wrap.className = keys.length ? '' : 'none';
  // Once the work is over its chart ends there: a mission opened the next day keeps its bars.
  var done = Core.missionState(st, m) === 'done', over = done || st.meta.status === 'ended';
  $('range-seg').hidden = !keys.length || over;
  var end = done ? Core.missionTasks(st, m).reduce(function (a, tk) { return Math.max(a, tk.done); }, 0) : over ? st.meta.last : t;
  var r = keys.length ? Gantt.tasks(st, m, { now: end, width: $('rows').clientWidth, theme: theme, truth: demo === 'replay' ? truth : null, layout: rowLayout(keys, over), window: range === 'now' }) : null;
  if (!r) {
    svg.setAttribute('width', 0); svg.setAttribute('height', 0); put(svg, '');
    put($('eta'), '—');
    renderLegend({});
    if (!wrap.querySelector('.empty')) wrap.insertAdjacentHTML('beforeend', (demo ? '<div class="empty"><b>NO FLIGHT PLAN FILED</b>Waiting for Claude to break the work into tasks…</div>' : '<div class="empty"><b>NO FLIGHT PLAN FILED</b><p>Tasks appear here as Claude files them.</p><p>The story, agents and numbers fill in as it works.</p><p>' + (openMode === 'session' ? 'This page opens by itself when a session starts.' : openMode === 'never' ? 'Open it any time with /cockpit.' : 'This page opens by itself when the first task is filed.') + '</p><p class="try">Try /cockpit demo to see a full mission.</p></div>'));
    return;
  }
  var em = wrap.querySelector('.empty'); if (em) em.remove();
  svg.setAttribute('width', r.width); svg.setAttribute('height', r.height); svg.setAttribute('viewBox', '0 0 ' + r.width + ' ' + r.height);
  keepFocus(svg, r.svg);
  lastSch = r.sch;
  renderLegend(r.kinds);
  if (pinned && st.tasks[pinned]) put(tip, taskTip(st.tasks[pinned], true)); // live while open
  renderEta(r.fc, r.pva, t);
  applyHighlight();
}

function related(key) {
  var set = {}; set[key] = 1;
  function walk(k, dir) { var t = st.tasks[k]; if (t) t[dir].forEach(function (b) { if (!set[b]) { set[b] = 1; walk(b, dir); } }); }
  walk(key, 'blockedBy'); walk(key, 'blocks'); return set;
}
var lit = false;             // a highlight is drawn; a fresh chart has none
function applyHighlight() {
  var svg = $('gantt');
  var set = null;
  if (!hover && !lit) return;
  lit = !!hover;
  if (hover && hover.type === 'task') set = related(hover.key);
  if (hover && hover.type === 'agent' && st.agents[hover.key]) { set = {}; st.agents[hover.key].tasks.forEach(function (k) { set[k] = 1; }); }
  svg.querySelectorAll('.row:not(.lane)').forEach(function (r) {
    var k = r.getAttribute('data-key');
    r.classList.toggle('dim', !!set && !hover.soft && !set[k]);
    r.classList.toggle('hl', !!set && !!set[k] && hover.type === 'task' && k === hover.key);
  });
  svg.querySelectorAll('.dep').forEach(function (p) {
    var on = set && set[p.getAttribute('data-from')] && set[p.getAttribute('data-to')];
    p.classList.toggle('dim', !!set && !hover.soft && !on);
    p.classList.toggle('hot', !!on);
  });
}

var tip = $('tip');
function showTip(e, html) { put(tip, html); tip.style.display = 'block'; var x = e.clientX + 16, y = e.clientY + 14; var r = tip.getBoundingClientRect(); if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 16; if (y + r.height > innerHeight - 8) y = innerHeight - r.height - 8; tip.style.left = Math.max(8, x) + 'px'; tip.style.top = y + 'px'; }
function hideTip() { tip.style.display = 'none'; }
function filesHtml(tk) {
  var f = tk.touched || {}, list = Object.keys(f).sort(function (a, b) { return (f[b].edits > 0) - (f[a].edits > 0) || f[b].last - f[a].last; });
  if (!list.length) return '<div class="files"><span class="lbl">FILES</span> <span style="color:var(--dim)">none recorded</span></div>';
  return '<div class="files"><div class="lbl">FILES · ' + list.length + '</div>' + list.slice(0, 30).map(function (p) { var x = f[p]; return '<div class="' + (x.edits ? 'ed' : '') + '" title="' + esc(p) + '">' + (x.edits ? '✎' + x.edits + ' ' : '· ') + esc(p) + (x.reads && x.edits ? ' <span style="color:var(--dim)">+' + x.reads + ' reads</span>' : '') + '</div>'; }).join('') + (list.length > 30 ? '<div style="color:var(--dim)">+' + (list.length - 30) + ' more</div>' : '') + '</div>';
}
function taskTip(tk, full) {
  var s = lastSch && lastSch[tk.key];
  var own = ownerOf(tk), rp = full && Core.recoveryPrompt(st, tk, now());
  var rows = [['STATUS', Core.isBlocked(st, tk) ? 'BLOCKED' : tk.status.replace('_', ' ').toUpperCase()], ['OWNER', !own ? 'unassigned' : own.key === 'main' ? 'Claude' : own.name], ['FILED', hhmmss(tk.created)]];
  if (tk.started) rows.push(['STARTED', hhmmss(tk.started)]);
  if (tk.done) rows.push(['DONE', hhmmss(tk.done) + '  (' + dur(tk.done - tk.started) + ')']);
  else if (s && s.proj) rows.push(['FORECAST', 'done ≈ ' + hhmmss(s.e)]);
  var pv = pvaFor(tk.mission), pt = pv && pv.tasks[tk.key];
  if (pt) rows.push(['FORECAST', dur(pt.predicted)], ['ACTUAL', dur(pt.actual) + '  (' + sdur(pt.actual - pt.predicted) + ')'], ['RATIO', pt.ratio.toFixed(2) + '×'], ['BASED ON', BASIS[pt.basis] || '—']);
  if (tk.blockedBy.length) rows.push(['WAITS ON', tk.blockedBy.map(function (k) { var b = st.tasks[k]; return '#' + (b ? b.id : k) + (b && b.status === 'completed' ? ' ✓' : ''); }).join('  ')]);
  if (tk.blocks.length) rows.push(['UNBLOCKS', tk.blocks.map(function (k) { return '#' + (st.tasks[k] ? st.tasks[k].id : k); }).join('  ')]);
  return '<div class="t1">#' + esc(tk.id) + ' ' + esc(tk.subject) + '</div>' + (tk.description ? '<div class="t2">' + esc(tk.description) + '</div>' : '') +
    '<table>' + rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
    (full ? filesHtml(tk) + (rp ? '<button class="btn" id="rp-btn" style="margin-top:8px" title="' + esc(rp) + '">COPY RECOVERY PROMPT</button>' : '') : '<div style="color:var(--dim);margin-top:6px">click for files</div>');
}
// The prompt is copied raw (never through innerHTML); the pinned card re-renders live, so look it up again on click.
tip.addEventListener('click', function (e) {
  var b = e.target.closest('#rp-btn'), tk = b && pinned && st.tasks[pinned], p = tk && Core.recoveryPrompt(st, tk, now());
  if (p) copyText(p, function (ok) { b.textContent = ok ? 'COPIED ✓' : 'COPY FAILED'; });
});
var pinned = null;
function unpin() { pinned = null; tip.classList.remove('pinned'); hideTip(); }
$('gantt').addEventListener('click', function (e) {
  var g = e.target.closest('.row'), key = g && g.getAttribute('data-key'), html = tipFor(key, true);
  if (!html) return unpin();
  e.stopPropagation();
  pinned = key; tip.classList.add('pinned'); showTip(e, html);
});
document.addEventListener('click', function (e) { if (pinned && !tip.contains(e.target)) unpin(); });
document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && pinned) unpin(); });
// "Since you left" (#63): remember when the tab hid; on return after a minute or more, say what happened.
var hiddenAt = null;
function hideSince() { $('since').hidden = true; }
function showSince(away) {
  if (demo) return;
  var s = Core.since(st, hiddenAt), p = [];
  if (s.doneCount) p.push(s.doneCount + (s.doneCount === 1 ? ' task' : ' tasks') + ' done');
  if (s.failed) p.push(s.failed + (s.failed === 1 ? ' failure' : ' failures'));
  if (s.loopCount) p.push(s.loopCount + (s.loopCount === 1 ? ' loop' : ' loops'));
  if (s.missionCount) p.push(s.missionCount + (s.missionCount === 1 ? ' new mission' : ' new missions'));
  if (s.waiting) p.push('Claude is waiting on you');
  if (!p.length) return;
  $('since-text').textContent = 'Since you left ' + dur(away) + ' ago: ' + p.join(', ');
  $('since').hidden = false;
}
document.addEventListener('visibilitychange', function () {
  if (document.hidden) { hideSince(); hiddenAt = Date.now(); return; }
  if (hiddenAt != null && Date.now() - hiddenAt >= 60e3) showSince(Date.now() - hiddenAt);
});
$('since-x').addEventListener('click', hideSince);
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideSince(); });

$('gantt').addEventListener('mousemove', function (e) {
  if (pinned) return;
  var g = e.target.closest('.row');
  var key = g && g.getAttribute('data-key'), html = tipFor(key, false);
  if (!html) { if (hover && hover.type === 'task') { hover = null; applyHighlight(); } hideTip(); return; }
  if (st.tasks[key] && (!hover || hover.key !== key || hover.soft)) { hover = { type: 'task', key: key }; applyHighlight(); }
  showTip(e, html);
});
$('gantt').addEventListener('mouseleave', function () { hover = null; applyHighlight(); if (!pinned) hideTip(); });
// Pointing at a row's text lights up its arrows, without dimming the rest: the pointer rests there while you read.
function lightRow(e) {
  var r = e.target.closest('.task'), key = r && r.getAttribute('data-key');
  if (key && st.tasks[key] && (!hover || hover.key !== key)) { hover = { type: 'task', key: key, soft: true }; applyHighlight(); }
}
$('rows').addEventListener('mouseover', lightRow);
$('rows').addEventListener('mouseleave', function () { hover = null; applyHighlight(); });
// Keyboard (D4): a focused row highlights like a hovered one; Enter or Space pins its card, Esc closes it.
function atEl(el) { var r = el.getBoundingClientRect(); return { clientX: Math.min(r.left + 40, innerWidth - 60), clientY: r.bottom }; }
$('gantt').addEventListener('focusin', function (e) {
  var g = e.target.closest('.row'), key = g && g.getAttribute('data-key');
  if (key && st.tasks[key] && (!hover || hover.key !== key || hover.soft)) { hover = { type: 'task', key: key }; applyHighlight(); }
});
$('gantt').addEventListener('keydown', function (e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  var g = e.target.closest('.row'), key = g && g.getAttribute('data-key'), html = tipFor(key, true);
  if (!html) return;
  e.preventDefault(); e.stopPropagation();
  pinned = key; tip.classList.add('pinned'); showTip(atEl(g), html);
});

/* ---------- agents: a line saying who is on it, and a card each behind it ---------- */
$('crew-btn').addEventListener('click', function () { setOpen(this, $('agents'), $('agents').hidden); dirty = true; });
function renderCrew() {
  var ms = Core.statusAt(st, now()), run = st.agentOrder.filter(function (k) { return st.agents[k].status === 'running'; });
  function who(key, name, live, what) {
    var lp = live && loopOf(key);
    return '<span class="who' + (lp ? ' stuck' : '') + '" style="--c:' + color(key) + '"><i class="lamp' + (live ? ' pulse' : '') + '"></i><b>' + esc(name) + '</b> ' + (lp ? 'stuck' : what) + '</span>';
  }
  var back = st.agentOrder.length - run.length;
  put($('crew-btn'), th('<span>Agents</span>' + who('main', st.meta.app === 'codex' ? 'Codex' : 'Claude', ms === 'active', esc((STATUS[ms] || '').toLowerCase())) +
    run.slice(0, 6).map(function (k) { var a = st.agents[k]; return who(k, String(a.type || 'agent').split(':').pop(), true, 'working, ' + dur(now() - a.started)); }).join('') +
    (run.length > 6 ? '<span class="who">' + (run.length - 6) + ' more working</span>' : '') + (back ? '<span class="who">' + back + ' finished</span>' : '')));
}
function renderAgents() {
  renderCrew();
  if ($('agents').hidden) return;
  var html = [], ms = Core.statusAt(st, now());
  var mainTasks = Core.missionTasks(st, curMission()).filter(function (t) { var o = ownerOf(t); return o && o.key === 'main' && t.status === 'in_progress'; });
  html.push('<div class="agent" style="--c:#e6edf3" data-agent="main"><div class="hd"><span class="lamp ' + (ms === 'active' ? 'ok pulse' : ms === 'idle' ? 'warn' : '') + '"></span><span class="ty">MAIN</span>' + loopBadge('main') + '<span class="st ' + (ms === 'active' ? 'run' : '') + '">' + esc((ms || '').toUpperCase()) + '</span></div>' +
    '<div class="ds">Orchestrator · ' + st.tools + ' tool calls' + usageTxt(st.mainUsage) + '</div>' + loopLine('main') +
    (st.mainLast ? '<div class="ln">↳ ' + esc(st.mainLast) + '</div>' : '') +
    (mainTasks.length ? '<div>' + mainTasks.map(function (t) { return '<span class="chip run">#' + esc(t.id) + ' ' + esc(Core.trunc(t.subject, 26)) + '</span>'; }).join('') + '</div>' : '') + '</div>');
  var keys = st.agentOrder.slice().sort(function (a, b) {
    var A = st.agents[a], B = st.agents[b];
    if ((A.status === 'running') !== (B.status === 'running')) return A.status === 'running' ? -1 : 1;
    return (B.launched || 0) - (A.launched || 0);
  });
  keys.forEach(function (k) {
    var a = st.agents[k], c = color(k), run = a.status === 'running';
    var el = (a.stopped || now()) - a.started;
    html.push('<div class="agent' + (run ? '' : ' done') + '" style="--c:' + c + '" data-agent="' + Core.esc(k) + '"><div class="hd"><span class="lamp' + (run ? ' ok pulse' : '') + '" style="' + (run ? 'background:' + c + ';box-shadow:0 0 10px ' + c : '') + '"></span><span class="ty">' + esc(shortType(a.type)) + '</span>' + loopBadge(k) +
      (a.bg ? '<span class="lbl">bg</span>' : '') + '<span class="st ' + (run ? 'run' : a.status === 'failed' ? 'fail' : '') + '">' + (run ? 'ON TASK · ' : a.status === 'failed' ? 'FAILED · ' : 'RETURNED · ') + dur(el) + '</span></div>' +
      '<div class="ds" title="' + esc(a.desc) + '">' + esc(a.desc) + '</div>' + loopLine(k) +
      (a.lastTool ? '<div class="ln" title="' + esc(a.lastTool) + '">↳ ' + esc(a.lastTool) + '</div>' : '') +
      '<div>' + a.tasks.map(function (tk) { var t = st.tasks[tk]; if (!t) return ''; return '<span class="chip ' + (t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'run' : '') + '">#' + esc(t.id) + ' ' + esc(Core.trunc(t.subject, 26)) + '</span>'; }).join('') +
      (a.tools ? '<span class="chip">' + a.tools + ' calls' + usageTxt(a.usage) + '</span>' : a.usage ? '<span class="chip">' + usageTxt(a.usage).slice(3) + '</span>' : '') + '</div></div>');
  });
  if (!keys.length) html.push('<div class="empty" style="padding:24px 10px">NO AGENTS DEPLOYED<br>sub-agents appear here when Claude delegates</div>');
  put($('agents'), th(html.join('')));
}
$('agents').addEventListener('mouseover', function (e) {
  var c = e.target.closest('[data-agent]'); var k = c && c.getAttribute('data-agent');
  if (k && k !== 'main' && (!hover || hover.key !== k)) { hover = { type: 'agent', key: k }; applyHighlight(); }
});
$('agents').addEventListener('mouseleave', function () { hover = null; applyHighlight(); });

/* ---------- log ---------- */
var logSig = '';
function logLine(l) {
  return '<div class="l k-' + l.kind + '"><span class="tm">' + hhmmss(l.t) + '</span><span class="who" style="color:' + color(l.who) + '">' + esc(whoName(l.who)) + '</span><span class="tx" title="' + esc(l.text) + '">' + esc(l.text) + '</span></div>';
}
function renderLog() {
  if (feedView !== 'details') return;
  var el = $('log');
  var sig = theme + ':' + st.log.length + ':' + (st.log.length ? st.log[st.log.length - 1].t : 0);
  if (sig === logSig) return; logSig = sig;
  var atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  el.innerHTML = th(st.log.slice(-300).map(logLine).join('')) || '<div class="empty">NO TRAFFIC YET</div>';
  if (atBottom) el.scrollTop = el.scrollHeight;
}

/* ---------- desktop notifications (#60) ---------- */
// Off until turned on in the Alerts panel (alerts.js), which asks for permission only from that click.
var BELL = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3.5 11.5h9l-1.2-1.8V7a3.3 3.3 0 0 0-6.6 0v2.7zM6.5 13.5a1.5 1.5 0 0 0 3 0"/></svg>';
var alertsSeen = {};         // keys already notified, or present when the session was loaded
function notifyOn() { return typeof Notification !== 'undefined' && localStorage.getItem('cockpit-notify') === '1' && Notification.permission === 'granted'; }
function seedAlerts() { alertsSeen = {}; Core.alertsFor(st).forEach(function (a) { alertsSeen[a.key] = 1; }); }
var served = false;          // our own server sent this page: not the demo on GitHub Pages, not a file
function showBell() { $('notify-btn').hidden = !served || !!demo; }
function renderNotify() { showBell(); notifyNew(); }
function notifyNew() {
  var quiet = demo || !notifyOn() || !(document.hidden || !document.hasFocus());
  Core.alertsFor(st).forEach(function (a) {
    if (alertsSeen[a.key]) return;
    alertsSeen[a.key] = 1;
    if (quiet || typeof Notification === 'undefined') return;
    if (a.key[0] === 'w' && Core.asks(st)) notifyAsWorker(a); else notify(a);
  });
}
// A question or a plan, shown the way its phone alert is (sw.js): same tag and address, so that the alert, if it comes, takes this
// one's place. The page never waits for the alert: nobody can know that it will arrive. Any trouble here: the page's own way.
var shownSince = [];         // tags shown since the last clearing began
function notifyAsWorker(a) {
  var url = urlOf(sessionId), over = false, sw = navigator.serviceWorker;
  function own() { if (!over) { over = true; clearTimeout(timer); notify(a); } }
  var timer = setTimeout(own, 2000);
  if (!sw) return own();
  sw.getRegistration('/').then(function (reg) {
    if (over) return;
    if (!reg) return own();
    shownSince.push(url);
    return reg.showNotification(a.title, { body: a.body, tag: url, data: url, renotify: true, icon: '/icon-180.png' })
      .then(function () { over = true; clearTimeout(timer); });
  }).catch(own);
}
function notify(a) {
  var n = new Notification(a.title, { body: a.body, tag: a.key });
  n.onclick = function () { window.focus(); n.close(); };
}
$('notify-btn').innerHTML = BELL + '<span>Alerts</span>';
$('notify-btn').addEventListener('click', function () { CockpitAlerts.open(this); });
CockpitAlerts.init({
  available: function () { return served && !demo; },
  pageKey: function () { return noKeyShown ? null : key; },
  desktop: { on: notifyOn, set: function (on) { localStorage.setItem('cockpit-notify', on ? '1' : '0'); dirty = true; } }
});
// The bell and the worker behind phone alerts (sw.js), once the server has said it is a cockpit.
function fromServer() {
  if (served) return;
  served = true; showBell();
  var sw = navigator.serviceWorker;
  if (!sw) return;
  // A tapped alert: the worker brings this page to the front, and the page goes there itself, so an unsent answer is asked about.
  sw.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'open' && /^\/(s\/[^/\\?#]+)?$/.test(d.url) && key && !noKeyShown) closeDialogs(isShown(idOf(d.url)), function () { visit(d.url); });
  });
  if (sw.startMessages) sw.startMessages();
  clearShown();
}
// Nothing open may cover what comes next. A dialog reports its close a moment later, and may move the focus then: wait for that.
// stay: the page is there already, so only the Alerts panel goes, and what is typed in another dialog is kept.
function closeDialogs(stay, then) {
  var open = document.querySelectorAll(stay ? 'dialog.alerts[open]' : 'dialog[open]'), left = open.length;
  if (!left) return then();
  open.forEach(function (d) { d.addEventListener('close', function () { if (--left === 0) then(); }, { once: true }); d.close(); });
}
// Whoever is looking at the page needs no alert about it.
function clearShown() {
  var sw = navigator.serviceWorker;
  if (!served || document.hidden || !sw) return;
  shownSince = [];
  sw.getRegistration('/').then(function (r) { return r ? r.getNotifications() : []; })
    .then(function (list) { list.forEach(function (n) { if (shownSince.indexOf(n.tag) < 0) n.close(); }); }).catch(function () {}); // no storage, no worker, no alerts
}
document.addEventListener('visibilitychange', clearShown);

/* ---------- loop ---------- */
function renderAll() { renderTop(); renderGantt(); renderAgents(); renderLog(); }
var hangarMode = false;
var mq = matchMedia('(prefers-color-scheme: light)');
setTheme(localStorage.getItem('cockpit-theme') || (mq.matches ? 'light' : 'dark'));
mq.addEventListener('change', function (e) { if (!localStorage.getItem('cockpit-theme')) setTheme(e.matches ? 'light' : 'dark'); });
$('theme-btn').addEventListener('click', function () { var t = theme === 'light' ? 'dark' : 'light'; localStorage.setItem('cockpit-theme', t); setTheme(t); });
function frame() { if (dirty && !hangarMode) { dirty = false; renderAll(); } requestAnimationFrame(frame); }
// Redraw each second while work is live, and once more when a silent turn turns idle (#35).
var shownStatus = '';
var wasPaired = null, wasAsked = null;
setInterval(function () {
  drawList();
  if (hangarMode) return;
  markChanges();
  renderClock(); clearForYou();
  // Pairing and cards change with no event of the session's own.
  var p = CockpitReply.paired(), ask = CockpitReply.showing(), el = ask && ask.el;
  if (p !== wasPaired || el !== wasAsked) { if (p && !wasPaired && feedView === 'changes') loadChanges(); wasPaired = p; wasAsked = el; dirty = true; }
  var cur = Core.statusAt(st, now()); if (cur === 'active' || cur === 'waiting' || cur !== shownStatus) dirty = true;
}, 1000);
window.addEventListener('resize', function () { dirty = true; });
// Live events only: the init replay applies history with Core.apply directly, so past
// missions don't each fire a liftoff when the page loads.
// Notify here too: requestAnimationFrame stops in a background tab, but stream events still arrive (#60).
function feed(ev) { var m = st.mission, was = statuses(); Core.apply(st, ev); dirty = true; notifyNew(); if (st.mission > m) { Launch.liftoff(st.mission); CockpitShare.dismiss(); } finishedNow(was); clearForYou(); }
function statuses() { var s = {}; st.order.forEach(function (k) { s[k] = st.tasks[k].status; }); return s; }
// The last task of a mission just finished: it draws itself once (share.js), unless something here needs you. A replay
// shows its picture only when asked. was: each task's status before the event.
var drawn = {}; // session id and mission number
function finishedNow(was) {
  if (demo === 'replay') return;
  var k = st.order.filter(function (k) { return st.tasks[k].status === 'completed' && was[k] !== 'completed'; })[0], m = k && st.tasks[k].mission, id = sessionId + ':' + m;
  if (!k || drawn[id] || Core.missionState(st, m) !== 'done') return;
  drawn[id] = 1;
  if (needsYou()) return;
  CockpitShare.finish(CockpitShare.model(st, m), st.missions[m - 1].label, $('share-btn'));
  setTimeout(function () { $('live').textContent = 'The mission is finished. You can share a picture of it.'; }, 1000); // after the task's own line
}
// The finish card never lies over a question or something being typed.
function needsYou() { return !!(st.waiting || CockpitReply.showing() || unsent()); }
function clearForYou() { if (needsYou()) CockpitShare.dismiss(); }
function shareFrom() { return demo === 'replay' ? truth : st; } // a replay squeezes the time
$('share-btn').addEventListener('click', function () {
  var from = shareFrom(), m = curMission(), pic = CockpitShare.model(from, m);
  if (pic) CockpitShare.open(pic, from.missions[m - 1].label, this);
});

/* ---------- launch board (1.3.0) ---------- */
var Launch = (function () {
  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var CHECKS = ['UPLINK', 'TELEMETRY', 'TASKS', 'AGENTS', 'STORY'];
  var STEP = 160, LEAD = 200, HOLD = 500;
  function powerUp() {
    document.body.classList.add('powerup');
    setTimeout(function () { document.body.classList.remove('powerup'); }, 1000);
  }
  // Pre-flight checklist, once per tab. Click or any key skips it.
  function boot() {
    if (still) return;
    try { if (sessionStorage.getItem('cockpit-booted')) return; sessionStorage.setItem('cockpit-booted', '1'); } catch (_) {}
    var el = document.createElement('div');
    el.id = 'launch'; el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="board"><h1>CC<b>//</b>LAUNCH CONTROL</h1><div class="sub">PRE-FLIGHT CHECKLIST</div>' +
      CHECKS.map(function (c) { return '<div class="row"><i class="lamp"></i><span>' + c + '</span><em>STBY</em></div>'; }).join('') +
      '<div class="all">ALL SYSTEMS GO</div><div class="skip">CLICK OR PRESS ANY KEY TO SKIP</div></div>';
    document.body.appendChild(el);
    var timers = [], done = false;
    function finish() {
      if (done) return; done = true;
      timers.forEach(clearTimeout); document.removeEventListener('keydown', finish);
      el.classList.add('away'); powerUp();
      setTimeout(function () { el.remove(); }, 550);
    }
    el.addEventListener('click', finish); document.addEventListener('keydown', finish);
    el.querySelectorAll('.row').forEach(function (r, i) {
      timers.push(setTimeout(function () { r.classList.add('go'); r.querySelector('em').textContent = 'GO'; }, LEAD + i * STEP));
    });
    var end = LEAD + CHECKS.length * STEP;
    timers.push(setTimeout(function () { el.querySelector('.all').classList.add('on'); }, end));
    timers.push(setTimeout(finish, end + HOLD));
  }
  // Countdown banner over the flight plan when a new mission starts. Never blocks clicks.
  function liftoff(n) {
    if (still || hangarMode) return;
    if ($('launch')) return setTimeout(function () { liftoff(n); }, 300); // wait for the boot board to clear
    var old = $('liftoff'); if (old) old.remove();
    var b = document.createElement('div');
    b.id = 'liftoff'; b.setAttribute('aria-hidden', 'true');
    $('gantt-panel').appendChild(b);
    var steps = ['T-3', 'T-2', 'T-1', 'MISSION ' + n + ' · LIFTOFF'];
    steps.forEach(function (s, i) {
      setTimeout(function () { b.textContent = s; if (i === steps.length - 1) b.className = 'go'; }, i * 300);
    });
    var p = $('progress'); p.classList.remove('ignite'); void p.offsetWidth; p.classList.add('ignite');
    setTimeout(function () { b.remove(); p.classList.remove('ignite'); }, 2100);
  }
  return { boot: boot, liftoff: liftoff };
})();

/* ---------- notice: a newer session to follow, or this one has ended (#24) ---------- */
// The server sends 'next' instead of opening another window. Only a page left on an ended
// session gets auto: true and moves; the others (and the hangar) are offered a link.
var openMode = 'first-task', offer = null, noKeyShown = false, unreachable = false;
// Leaving with something unsent: the page asks first, in the notice. The demo sends nothing, so it never asks.
var leaveTo = null, leaveFrom = null, leaving = false;
function holds() { return demo !== true && !leaving && unsent(); }
function leave(go) {
  if (!holds()) return go();
  if (!leaveTo) leaveFrom = document.activeElement;
  leaveTo = go; renderNotice(); $('notice').querySelector('#leave-no').focus();
}
function visit(url) {
  var id = idOf(url);
  if (!isShown(id)) leave(function () { openSession(id); });
}
// Leaving was agreed to: this holds for what was typed by then.
['input', 'change'].forEach(function (type) { document.addEventListener(type, function () { leaving = false; }); });
window.addEventListener('beforeunload', function (e) { if (demo !== true && unsent(true)) { e.preventDefault(); e.returnValue = ''; } }); // a kept answer would go with the tab
document.addEventListener('click', function (e) {
  var a = e.target.closest && e.target.closest('a'), to = a && a.getAttribute('href') || '';
  if (!/^\/(s\/|$)/.test(to) || demo === true || !key || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault(); visit(to);
});
// A page without a key (a new browser, a phone's Home Screen app) can be given the link. Not a <form>: nothing may send it.
var NO_KEY = 'This tab has no key for the cockpit. Open it from Claude Code with /cockpit. On a phone, get the link with /cockpit phone.';
var REFUSED = 'The cockpit no longer accepts this page\'s key. Open it again from Claude Code with /cockpit. For a phone, get a new link with /cockpit phone.';
var PASTE = '<span class="paste">Or paste the link here:<input id="paste" type="text" aria-label="Cockpit link" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">' +
  '<button class="btn" id="paste-go">Connect</button></span><span id="paste-say" role="alert"></span>';
// Keeps the key and drops the rest of the text. The reload reads it as a saved key.
function takeLink() {
  var box = $('paste'), m = /#k=([0-9a-f]{64})(?![0-9a-z])/.exec(box.value), say = $('paste-say');
  if (!m) { say.textContent = 'There is no key in that. Copy the whole link, to the end.'; return; }
  try { localStorage.setItem('cockpit-key', m[1]); }
  catch (e) { say.textContent = 'This browser would not save the key. Open the link itself instead.'; return; }
  box.value = '';
  leave(function () { leaving = true; location.reload(); });
}
$('notice').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'paste') takeLink(); });
function renderNotice() {
  var html = '';
  if (leaveTo) html = 'You have an unsent answer. Leave anyway? <button class="btn" id="leave-no">Stay here</button><button class="btn" id="leave-yes">Leave</button>';
  else if (noKeyShown) html = (key ? REFUSED : NO_KEY) + PASTE;
  else if (demoSaid) html = esc(demoSaid);
  else if (unreachable) html = 'Can\'t reach the cockpit. Trying again.';
  else if (offer) html = 'NEW SESSION · ' + esc((offer.project || 'SESSION').toUpperCase() + ' — ' + Core.trunc(offer.label || offer.id, 50)) +
    ' <a class="btn" href="/s/' + encodeURIComponent(offer.id) + '">FOLLOW IT →</a><button class="btn" id="notice-x" title="Dismiss">✕</button>';
  else if (!demo && !hangarMode && st.meta.status === 'ended') html = 'SESSION ENDED · ' + (openMode === 'never' ? 'You can close this window.' : unsent() ? 'This window stays here while it holds text you have not sent.' : 'This window switches to your next session.');
  var n = $('notice'); put(n, html); n.style.display = html ? 'flex' : 'none';
}
$('notice').addEventListener('click', function (e) {
  var id = e.target.id, go = leaveTo;
  if (id === 'paste-go') return takeLink();
  if (id === 'notice-x') offer = null;
  else if (id === 'leave-yes' || id === 'leave-no') leaveTo = null;
  else return;
  renderNotice();
  if (id === 'leave-yes') { leaving = true; go(); }
  if (id === 'leave-no' && leaveFrom && leaveFrom.focus) leaveFrom.focus();
});
function onNext(m, mayFollow) {
  var d = JSON.parse(m.data);
  if (mayFollow && d.auto && !unsent()) return openSession(d.id);
  offer = d; renderNotice();
}
// Chrome parks a page left behind in its back/forward cache with its streams still open, and the
// server would go on counting it as an open window (and pick it to switch). Close the streams on
// the way out; reload if the page is ever restored, so it reconnects cleanly.
window.addEventListener('pagehide', function () { if (es) es.close(); });
window.addEventListener('pageshow', function (e) {
  if (!e.persisted) return;
  leaving = false;
  if (demo === true || !unsent(true)) return location.reload();
  if (demo) openSession(sessionId, true); else if (hangarMode) hangar(); else connectSession(sessionId); // a reload would lose the text
});

/* ---------- moving between sessions, with no reload ---------- */
// Each history entry carries its number, so Back can be undone while the page asks about an unsent answer.
var at = 0, visits = 0;      // this entry's number; how many times the page has moved
function idOf(url) { var m = /^\/s\/([^/?#]+)/.exec(url); return m ? decodeURIComponent(m[1]) : null; }
function urlOf(id) { return id === null ? '/' : '/s/' + encodeURIComponent(id); }
function isShown(id) { return demo !== 'replay' && (id === null ? hangarMode : !hangarMode && id === sessionId); }
// Shows a session, or with null all of them. popped: the browser has already changed the address.
function openSession(id, popped) {
  if (!popped) {
    var url = urlOf(id), same = url === location.pathname;
    history[same ? 'replaceState' : 'pushState']({ i: same ? at : ++at }, '', url);
    if (window.scrollTo) window.scrollTo(0, 0);
  }
  if (es) { es.close(); es = null; }
  visits++;
  leaving = leaving && id === null; // all sessions shows the same card, with the same unsent answer
  sessionId = id; hangarMode = id === null;
  forgetSession();
  showHangar(hangarMode);
  if (hangarMode) hangar(); else connectSession(id);
  CockpitReply.moved();
  drawList(); renderNotice();
  if (visits > 1) $('live').textContent = 'Opened ' + (hangarMode ? 'all sessions' : nameOf(id));
}
function nameOf(id) {
  var s = (hangarList || []).filter(function (x) { return x.id === id; })[0];
  return Core.visible(s && s.label || 'a session');
}
// Everything that belongs to one session. Text that was not sent stays with reply.js and review.js, by session.
function forgetSession() {
  CockpitShare.clear();
  demoTimers.forEach(clearTimeout); demoTimers = []; demoUntil = 0; demoSaid = '';
  demo = false; truth = null; recorded = []; $('demo').style.display = 'none';
  st = Core.createState(coreOpts); sel = null; lastSch = null; shownStatus = ''; wasAsked = null;
  hover = null; lit = false; unpin();
  slotKey = null; placeSlot();
  Object.keys(rowEls).forEach(function (k) { rowEls[k].el.remove(); });
  $('turns').hidden = true; $('turns-note').textContent = ''; $('turns-list').textContent = ''; // the note itself stays with reply.js
  rowEls = {}; userOpen = {}; saidWords = null; $('live').textContent = '';
  order = { m: 0, keys: [], folded: {} }; homed = null; atRows = false;
  changesData = null; changesBusy = false; CockpitReview.leave($('changes'));
  feedView = lastFeed; showFeed(); logSig = ''; markChanges();
  $('eta-lbl').textContent = 'Expected finish'; put($('eta'), '—'); $('eta').title = '';
  hiddenAt = null; hideSince(); // seedAlerts starts alertsSeen afresh when the session's events arrive
  offer = null; leaveTo = leaveFrom = null;
  var em = $('gantt-wrap').querySelector('.empty'), lift = $('liftoff');
  if (em) em.remove();
  if (lift) lift.remove();
  document.querySelectorAll('dialog[open]').forEach(function (d) { d.close(); });
  $('top').classList.remove('menu'); $('menu-btn').setAttribute('aria-expanded', 'false');
  dirty = true;
}
window.addEventListener('popstate', function (e) {
  if (demo === true || !key) return;
  if (!e.state) { history.replaceState({ i: ++at }, '', location.pathname + location.search + location.hash); return; } // a #fragment typed by hand
  var id = idOf(location.pathname), by = e.state.i - at;
  if (isShown(id) || !holds()) {
    at = e.state.i;
    if (!isShown(id)) openSession(id, true);
    return;
  }
  history.go(-by); // the address stays right while the page asks
  leave(function () { history.go(by); });
});

/* ---------- live mode ---------- */
/* page-key:start */
// The key for the read routes (#50): the #k= of the link the cockpit opens, saved for later visits
// (a bookmark, a hangar card) and dropped from the address bar. null when this browser never got one.
function pageKey() {
  var m = /^#k=([0-9a-f]{64})$/.exec(location.hash), k = null;
  try { if (m) localStorage.setItem('cockpit-key', m[1]); k = localStorage.getItem('cockpit-key'); } catch (e) {}
  if (m) { k = m[1]; history.replaceState(null, '', location.pathname + location.search); }
  return /^[0-9a-f]{64}$/.test(k || '') ? k : null;
}
/* page-key:end */
var key = null;
// No key, or a key the server refuses: say how to get one and open no stream.
function noKey() {
  if (es) { es.close(); es = null; }
  hangarList = null; drawList();
  noKeyShown = true; setLink('warn', 'No key'); renderNotice();
}
// A stream the server refused stays closed (EventSource never retries a 403): ask why.
function checkKey(src) { if (src.readyState === 2) fetch('/api/sessions?k=' + key).then(function (r) { if (r.status === 403) noKey(); }).catch(function () {}); }
/* team-footer:start */
// Team board status (opt-in): nothing when publishing is off. textContent only; host and result come from config and the board.
function showTeam(t) {
  $('team').textContent = t && t.on ? ' · Sharing with ' + t.host + (t.last ? ' · ' + t.last : '') : '';
}
/* team-footer:end */
function setLink(cls, title) { var l = $('link'); l.className = 'lamp ' + cls; l.title = title; }
// The open cards and notes, from the server. Only a paired browser's request gets that far.
function askAgain() { CockpitReply.refresh().then(function () { dirty = true; drawList(); }); }
// Makes src the page's one stream. on(type, fn) drops what still arrives from it once another has taken its place.
function openStream(src) {
  if (es) es.close();
  es = src;
  function on(type, fn) { src.addEventListener(type, function (m) { if (src === es) fn(m); }); }
  on('sessions', function (m) { onList(JSON.parse(m.data)); });
  return on;
}
function connectSession(id) {
  var src = new EventSource('/api/s/' + encodeURIComponent(id) + '/stream?k=' + key), on = openStream(src);
  on('init', function (m) {
    var d = JSON.parse(m.data); recorded = d.events.slice(); summaryFooter = d.summaryFooter !== false; openMode = d.open || openMode;
    coreOpts = d.opts; showTeam(d.team);
    if (/[?&]replay\b/.test(location.search)) return startReplay();
    st = Core.replay(d.events, coreOpts); seedAlerts(); logSig = ''; var em = $('gantt-wrap').querySelector('.empty'); if (em) em.remove(); // redraw the first-run text for this open mode
    dirty = true; setLink('ok', 'Live link to Claude Code');
    askAgain(); // a reconnect may have missed a `replies` event
  });
  on('replies', askAgain);
  on('ev', function (m) { var ev = JSON.parse(m.data); recorded.push(ev); feed(ev); });
  on('team', function (m) { showTeam(JSON.parse(m.data)); });
  on('focus', function () { sel = null; dirty = true; });
  on('next', function (m) { onNext(m, true); });
  src.onerror = function () { if (src !== es) return; setLink('warn pulse', 'Reconnecting…'); checkKey(src); };
  src.onopen = function () { if (src === es) setLink('ok', 'Live link to Claude Code'); };
}
/* ---------- the session list (sessions.js) ---------- */
function onList(list) {
  hangarList = list; drawList();
  if (hangarMode) renderHangar();
}
function drawList() {
  var on = !!hangarList && demo !== true;
  if ($('sessions').hidden === on) { $('sessions').hidden = !on; document.body.classList.toggle('listed', on); dirty = true; }
  if (on) CockpitSessions.renderList($('session-list'), hangarList, { current: sessionId, asks: CockpitReply.questions() });
}
// Later on a question's card: until this session has a new question.
function cardLater(c) {
  var s = (hangarList || []).filter(function (x) { return x.id === c.sid; })[0], v = s && s.view;
  CockpitSessions.setLater(c.sid, v && /^(question|plan|permission)$/.test(v.state) ? v.since : c.t);
}
CockpitSessions.init({ visit: visit, answerLater: function () { $('live').textContent = 'Set aside until Claude asks something new'; } });
$('replay-btn').addEventListener('click', function () { if (recorded.length) leave(startReplay); });
// Clipboard API where allowed, else a hidden textarea + execCommand (older browsers, denied permission).
function copyText(text, done) {
  function legacy() {
    var t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;left:-9999px';
    document.body.appendChild(t); t.select();
    var ok = document.execCommand('copy'); document.body.removeChild(t); done(ok);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, legacy);
  else legacy();
}
$('copy-btn').addEventListener('click', function () {
  var b = this, md = Core.missionReport(st, curMission(), { footer: summaryFooter });
  if (!md) return;
  copyText(md, function (ok) { b.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(function () { b.textContent = 'Copy summary'; }, 1500); });
});
$('recap-btn').addEventListener('click', function () { CockpitReview.recapDialog(Core.recap(st, curMission())); });

/* ---------- ALL SESSIONS: attention inbox and status lanes (#74, #75) ---------- */
var hangarList = null, hangarHtml = '';
var LANE_TAG = { needs: ['WAITING ON YOU', 'var(--amber)'], working: ['ACTIVE', 'var(--green)'], idle: ['IDLE', 'var(--dim)'], done: ['DONE', 'var(--green)'] };
var LANES = [['needs', 'NEEDS YOU'], ['working', 'WORKING'], ['idle', 'IDLE'], ['done', 'DONE']];
function waitAge(t) { var m = Math.floor((now() - t) / 60000); return m < 1 ? '<1m' : m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; }
function hangarCard(s) {
  var T = Math.max(1, s.total), tag = LANE_TAG[s.lane] || LANE_TAG.idle;
  return '<a class="card" href="/s/' + encodeURIComponent(s.id) + '"><div class="p"><span>' + esc((s.project || 'SESSION').toUpperCase()) + (s.branch ? ' @ ' + esc(s.branch) : '') + '</span><span style="color:' + tag[1] + '">' + tag[0] + '</span></div>' +
    '<div class="lb">' + esc(Core.trunc(s.label || 'Untitled session', 110)) + '</div>' +
    (s.lane === 'needs' && s.waiting ? '<div class="wt">⚠ ' + esc(Core.trunc(s.waiting.text || 'Claude needs your input', 140)) + ' · ' + 'waiting ' + waitAge(s.waiting.t) + '</div>' : '') +
    '<div class="bar"><i style="width:' + (s.done / T * 100) + '%;background:var(--green)"></i><i style="width:' + (s.running / T * 100) + '%;background:var(--cyan)"></i></div>' +
    '<div class="p"><span>' + s.done + '/' + s.total + ' TASKS · ' + s.agentsActive + ' AGENTS · M' + (s.mission || 0) + '</span><span>' + (s.laneSince || s.last ? ago(s.laneSince || s.last) : '') + '</span></div></a>';
}
function renderHangar() {
  var list = hangarList, h = $('hangar'), html;
  if (!list) return;
  var need = list.filter(function (s) { return s.lane === 'needs'; }).length;
  var act = list.filter(function (s) { return s.status === 'active' || s.status === 'waiting'; }).length;
  $('status').className = 'num ' + (act ? 'active' : 'idle'); $('status').textContent = act + ' active';
  document.title = need ? '(' + need + ') Needs you · Mission Cockpit' : 'Mission Cockpit';
  if (!list.length) html = '<div class="empty"><b>HANGAR EMPTY</b>Start building something in Claude Code and its cockpit appears here.</div>';
  else html = LANES.map(function (l) {
    var cards = list.filter(function (s) { return (s.lane || 'idle') === l[0]; });
    if (!cards.length && l[0] !== 'needs') return '';
    return '<section class="lane ' + l[0] + '"><h3>' + l[1] + ' · ' + cards.length + '</h3>' +
      (cards.length ? '<div class="cards">' + cards.map(hangarCard).join('') + '</div>' : '<div class="none">Nothing needs you.</div>') + '</section>';
  }).join('');
  if (html === hangarHtml) return; // unchanged: keep keyboard focus on the cards
  hangarHtml = html; h.innerHTML = html;
}
setInterval(function () { if (hangarMode) renderHangar(); }, 1000);
// Switches the page between one session and all of them; what only a session has is emptied, not just covered.
function showHangar(on) {
  document.body.classList.toggle('hangar', on);
  ['cockpit', 'progress', 'picker-cell'].forEach(function (id) { $(id).style.display = on ? 'none' : ''; });
  $('hangar').style.display = on ? 'block' : 'none'; $('menu-btn').hidden = on;
  if (!on) return;
  $('mission-name').textContent = 'All Claude Code sessions'; $('mission-name').title = '';
  put($('missions'), ''); put($('waiting-text'), ''); $('waiting').style.display = 'none';
  showBell(); setFavicon(null);
  renderHangar();
}
function hangar() {
  var src = new EventSource('/api/stream?k=' + key), on = openStream(src);
  src.onopen = function () { if (src === es) { setLink('ok', 'Live'); askAgain(); } };
  on('replies', askAgain);
  src.onerror = function () { if (src !== es) return; setLink('warn pulse', 'Reconnecting…'); checkKey(src); };
  on('next', function (m) { onNext(m, false); });
  on('team', function (m) { showTeam(JSON.parse(m.data)); });
}

/* ---------- demo and replay ---------- */
// Both play a list of [delay ms, event], stamping each event with the current time so the
// Gantt's NOW line and durations read naturally.
var demoTimers = [];
function play(script, then) {
  demoTimers.forEach(clearTimeout); demoTimers = [];
  CockpitShare.clear(); drawn = {};
  CockpitReply.demo(null); // a scripted or recorded session asks the server for nothing
  // Demo and REPLAY compress time, so a 60 s pause would never show as idle (#14).
  st = Core.createState(Object.assign({}, coreOpts, { idleMs: demo === 'replay' ? REPLAY_GAP_MS : 3000 })); sel = null; logSig = ''; dirty = true;
  playOn(script, then);
}
function playOn(script, then) {
  var acc = 0;
  script.forEach(function (step) {
    acc += step[0];
    demoTimers.push(setTimeout(function () { feed(Object.assign({}, step[1], { t: now(), t0: step[1].t })); }, acc));
  });
  if (then) demoTimers.push(setTimeout(then, acc));
}
// The demo asks one question. The answer decides what Claude builds, after a look at the changed plan. A visitor
// who does nothing sees Claude carry on with its own recommendation. Nothing leaves the page.
var DEMO_WAIT_MS = 20e3, demoUntil = 0, demoSaid = '';
// The time left to answer. It starts over while an answer or a comment is not sent.
function demoLeft() { if (CockpitReply.hasDraft()) demoUntil = now() + DEMO_WAIT_MS; return demoUntil - now(); }
function runDemo() {
  demoUntil = 0; demoSaid = '';
  if (feedView === 'changes') setFeed(lastFeed);
  play(CockpitDemo.opening(), function () {
    demoAsk(CockpitDemo.question(now()), 'Claude asked you a question', function (reply) {
      var c = CockpitDemo.choice(reply);
      if (reply) demoPlan(c, []);
      else { demoSay('No answer, so Claude went with “' + c.name + '”.'); playOn(CockpitDemo.rest(c)); }
    });
  });
}
function demoPlan(c, comments) {
  var card = CockpitDemo.plan(c, comments, now());
  function said(decision) { feed({ kind: 'plan', version: card.version, decision: decision, t: now() }); }
  said('shown');
  demoAsk(card, 'Claude wants you to review a plan', function (reply) {
    if (reply && reply.kind === 'sendback') {
      said('sentback');
      demoTimers.push(setTimeout(function () { demoPlan(c, comments.concat(Core.trunc(reply.text, 300))); }, 1500));
      return;
    }
    if (reply) said('approved'); else demoSay('No answer, so the demo carried on.');
    playOn(CockpitDemo.rest(c));
  });
}
// Shows a card until it is answered or the time is up; it never runs out on someone who has started on it.
function demoAsk(card, text, then) {
  var over = false, el;
  feed({ kind: 'waiting', text: text, t: now() });
  function end(reply) {
    if (over) return; over = true;
    demoUntil = 0;
    var said = reply && reply.kind !== 'released' ? reply : null;
    // What Claude Code reports once it is answered. Nobody answered on a timeout, and a plan sent back counts by its own event.
    feed({ kind: 'tool', name: card.tool, summary: '', unanswered: !said || said.kind === 'sendback', t: now() });
    then(said);
  }
  function wait() {
    demoTimers.push(setTimeout(function () {
      if (over) return;
      if (demoLeft() <= 0 && el.contains(document.activeElement)) demoUntil = now() + DEMO_WAIT_MS;
      if (demoLeft() > 0) return wait();
      CockpitReply.demo(null); end(null);
    }, demoLeft()));
  }
  CockpitReply.demo(card, end);
  el = CockpitReply.showing().el;
  demoUntil = now() + DEMO_WAIT_MS;
  wait();
}
function demoSay(text) {
  demoSaid = text; renderNotice();
  demoTimers.push(setTimeout(function () { demoSaid = ''; renderNotice(); }, 8000));
}
function startDemo() {
  demo = true; setLink('demo', 'Demo feed');
  $('picker-cell').style.display = 'none';
  $('demo').style.display = 'flex';
  $('replay').onclick = runDemo;
  runDemo();
}

// Replay a recorded session: real order, quiet gaps squeezed so an hour plays in about a minute.
var REPLAY_GAP_MS = 1200;
var recorded = [];
function replayScript(events) {
  var prev = events.length ? events[0].t : 0;
  return events.map(function (ev) {
    var gap = Math.max(0, (ev.t || prev) - prev); prev = ev.t || prev;
    return [ev.kind === 'tool' ? Math.min(gap, 150) : Math.min(gap, REPLAY_GAP_MS), ev];
  });
}
function startReplay() {
  truth = Core.replay(recorded, coreOpts);
  openStream(new EventSource('/api/stream?k=' + key)); // the recording needs none, but the session list goes on
  demo = 'replay'; setLink('demo', 'Replaying a recorded session');
  $('demo').innerHTML = 'Replay of a recorded session <button class="btn" id="replay">Restart</button><a class="btn" href="' + Core.esc(location.pathname) + '">Back to live</a>';
  $('demo').style.display = 'flex';
  $('replay').onclick = function () { play(replayScript(recorded)); };
  play(replayScript(recorded));
}

/* ---------- answering Claude (reply.js) ---------- */
function shownSid() { return hangarMode ? null : demo === true ? 'demo' : sessionId; }
CockpitReply.init({
  slotFor: replySlot, moveOn: moveOn, later: cardLater,
  state: function () { return st; },
  states: function () { // ALL SESSIONS: the list's items say who is waiting, for what and in which project
    var all = {}, sid = shownSid();
    if (hangarMode) (hangarList || []).forEach(function (s) { all[s.id] = s; }); else if (sid) all[sid] = st;
    return all;
  },
  sid: shownSid,
  pageKey: function () { return key; }
});

/* ---------- boot ---------- */
function boot() {
  Launch.boot();
  if (/[?&]demo\b/.test(location.search) || !/^https?:$/.test(location.protocol)) return startDemo();
  key = pageKey();
  at = history.state && history.state.i || 0;
  history.replaceState({ i: at }, '', location.pathname + location.search + location.hash);
  connect();
}
// One try at the server. With a key this is a real cockpit that is away (asleep, a slow link): never the demo.
function connect() {
  var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var to = setTimeout(function () { if (ctl) ctl.abort(); }, 8000);
  fetch('/api/health', ctl ? { signal: ctl.signal } : {}).then(function (r) { return r.json(); }).then(function (h) {
    clearTimeout(to);
    if (!h || h.app !== 'mission-cockpit') throw new Error('not cockpit');
    if (unreachable) { unreachable = false; renderNotice(); }
    fromServer();
    var vl = Core.versionLink(h.version), ve = document.getElementById('ver');
    if (vl && ve) { var va = document.createElement('a'); va.textContent = vl.text; va.href = vl.href; va.target = '_blank'; va.rel = 'noopener'; ve.textContent = ' · '; ve.appendChild(va); }
    if (!key) return noKey();
    // The session list first: a key the server refuses shows the notice before any stream opens.
    return fetch('/api/sessions?k=' + key).then(function (r) { if (r.status === 403) { noKey(); return null; } return r.json(); }).then(function (list) {
      if (!list) return;
      openSession(idOf(location.pathname), true);
      onList(list);
    });
  }).catch(function () {
    clearTimeout(to);
    if (es || noKeyShown) return;
    if (!key) return startDemo();
    unreachable = true; setLink('warn pulse', 'Reconnecting…'); renderNotice();
    setTimeout(connect, 5000);
  });
}
boot();
requestAnimationFrame(frame);
})();
