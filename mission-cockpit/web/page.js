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
var pad = Core.pad, dur = Core.dur, compact = Core.compact, money = Core.fmtCost, esc = Core.label, hhmmss = Core.hhmmss;
// Rewrite an element only when its HTML changes, so a hover or a click on it isn't lost mid-render.
function put(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }
var clockFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
function clockTime(t) { return clockFmt.format(t); } // "4:58 PM", as this browser writes it
// A button that shows and hides another element.
function setOpen(btn, el, open) { btn.setAttribute('aria-expanded', String(open)); el.hidden = !open; }
function usageTxt(u) { return u ? ' · ' + compact(u.tokens) + (u.cost != null ? ' · ' + money(u.cost) : '') : ''; }
var shortType = Gantt.shortType, sdur = Gantt.sdur;
function color(key) { return Gantt.color(st, key); }
function whoName(key) { if (key === 'main') return 'MAIN'; if (key === 'user') return 'OPERATOR'; var a = st.agents[key]; return a ? shortType(a.type) : String(key).toUpperCase(); }
function curMission() { return sel || st.mission; }
function ownerOf(tk) { return Gantt.ownerOf(st, tk); }
// LOOPING (#13): an amber badge on the crew card, with what it keeps doing underneath.
function loopOf(key) { return key ? st.loops[key] : null; }
function loopBadge(key) { var lp = loopOf(key); return lp ? '<span class="loopbadge" title="' + esc(lp.text) + '">Looping</span>' : ''; }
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
// The words of the session list. "Your turn" is not "finished": Claude has only stopped talking.
var STATE = { working: ['Working', 'working'], stuck: ['Stuck', 'stuck'], turn: ['Your turn', 'turn'], done: ['Done', 'done'] };
// [word, class, line] of this session now, the same everywhere on the page as in the list.
function stateNow() {
  var v = Core.sessionView(st, now(), CockpitReply.showing());
  return (STATE[v.state] || ['Needs you', 'needs']).concat(v.line);
}
function renderTop() {
  document.body.classList.toggle('blank', !loaded && !demo);
  var m = st.missions[curMission() - 1];
  $('mission-name').textContent = m ? Core.visible(m.label) : Core.visible(st.meta.label) || (loaded || demo ? 'Untitled session' : listed());
  $('mission-name').title = m ? Core.visible(m.label) : '';
  $('bar-name').textContent = $('mission-name').textContent;
  var project = Core.visible(st.meta.project || ''), branch = Core.visible(st.meta.branch || '');
  $('project').textContent = project; $('branch').textContent = branch;
  $('branch-at').textContent = !branch ? '' : project ? ', branch ' : 'Branch ';
  $('project').parentNode.hidden = !project && !branch;
  var status = shownStatus = Core.statusAt(st, now()), s = $('status');
  var said = stateNow();
  $('status-why').hidden = said[1] !== 'stuck'; $('status-why').textContent = said[1] === 'stuck' ? said[2] : '';
  s.className = 'stat s-status ' + said[1];
  s.textContent = demo && status === 'active' ? (demo === 'replay' ? 'Replay' : 'Demo') : said[0];
  renderNotice();
  $('waiting-go').textContent = hasTask() ? 'Show the task' : 'Show me';
  var w = $('waiting');
  // The text is an alert, so it is written once; its age ticks outside it.
  var ask = bannerAsk(), paired = CockpitReply.paired();
  if (st.waiting || ask) {
    w.style.display = 'flex';
    put($('waiting-text'), '<b>Needs you</b>' + esc(ask ? askerName(ask) + (ask.tool === 'ExitPlanMode' ? ' wants you to review a plan' : ' has a question') : st.waiting.text));
    // Only a question or a plan can be answered here: a permission stays in the terminal.
    var left = demoUntil && demoLeft();
    var how = demoUntil ? CockpitReply.hasDraft() ? '. The demo waits for you to send it' : '. The demo carries on by itself in ' + dur(Math.max(0, left)) : ask ? '' : !paired ? '. Answer in Claude Code'
      : CockpitReply.asks(st) ? '' : '. This one is answered in the terminal';
    w.classList.toggle('said', !demoUntil && !!(ask || (paired === false && CockpitReply.asks(st)))); // its card, just below, says it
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
    tabs += '<button class="tab follow' + (sel ? '' : ' on') + '" data-m="0">Follow live</button>';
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
}
// The card the banner is about. null when a permission came after it: no card says that.
function bannerAsk() {
  var ask = CockpitReply.showing();
  return ask && st.waiting && st.waiting.t > ask.t && !CockpitReply.asks(st) ? null : ask;
}
// The shown mission's time. Once finished, a replay tells the recording's: its own times are squeezed.
function tookNow() {
  var m = curMission(), own = m ? Core.missionTime(st, m) : null;
  return own && own.end && demo === 'replay' ? Core.missionTime(truth, m) : own;
}
// A session whose events have not come yet goes by its name in the list.
function listed() {
  var s = (hangarList || []).filter(function (x) { return x.id === sessionId; })[0];
  return Core.visible(s && s.label) || 'Opening the session';
}
function renderClock() {
  var time = tookNow(), start = time ? time.start : st.meta.started;
  var end = time && time.end || (Core.statusAt(st, now()) === 'active' ? now() : st.meta.last || now());
  $('clock').textContent = start ? Core.took(Math.max(0, end - start)) : '—';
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
  if ($('nums-btn').parentNode !== to) [$('feed-seg'), $('nums-btn')].forEach(function (el) { to.appendChild(el); });
}
phone.addEventListener('change', placeTools); placeTools();
// To the card Claude is waiting on, else to the row; one that belongs to no task waits in the Mission row.
$('waiting-go').addEventListener('click', function () {
  sel = null; if (view !== 'tasks' || feedView === 'changes') setView('tasks');
  renderAll();
  var ask = bannerAsk(), waits = rowEls[Core.taskOf(st.waiting, st) || 'mission'], to = ask && ask.el.querySelector('input,.rp-scroll');
  if (to) { ask.el.scrollIntoView({ block: 'center' }); to.focus({ preventScroll: true }); return; }
  var b = $('turns').hidden ? !ask && waits && waits.btn || $('rows').querySelector('.s-needs button') : waitingLine($('turns-list').querySelector('section')); if (!b) return;
  b.focus({ preventScroll: true }); b.scrollIntoView({ block: 'center' });
});
$('missions').addEventListener('change', function (e) { sel = +e.target.value || null; dirty = true; });

/* ---------- gantt ---------- */
var lastSch = null;

// Only the kinds the current view shows (D10).
var LEGEND = [['done', 'background:var(--good)', 'done'], ['work', 'background:var(--work)', 'working'], 
  ['needs', 'background:var(--need)', 'needs you'], ['stuck', 'background:var(--stuck)', 'stuck'], ['forecast', 'background:var(--quiet);opacity:.4', 'forecast'],
  ['ghost', 'background:transparent;border:1px dashed var(--dim)', 'planned'],
  ['ahead', 'background:var(--work);opacity:.4', 'forecast'], ['life', 'background:var(--line2)', 'between tasks'], ['busy', 'background:var(--ink);opacity:.55;height:3px;margin-bottom:3px', 'making tool calls'],
  ['err', 'background:var(--dim);width:9px;clip-path:polygon(0 0,100% 0,50% 100%)', 'failure'], ['loop', 'background:var(--stuck);width:9px;border-radius:50%', 'looping'],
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
var range = 'now', slideBars = false, slidUntil = 0; // slidUntil: the bars are on their way, so the chart is left alone
try { if (localStorage.getItem('cockpit-range') === 'all') range = 'all'; } catch (e) {}
function showRange() { $('range-seg').classList.toggle('all', range === 'all'); document.querySelectorAll('[data-range]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-range') === range)); }); }
document.querySelectorAll('[data-range]').forEach(function (b) {
  b.addEventListener('click', function () {
    range = b.getAttribute('data-range'); try { localStorage.setItem('cockpit-range', range); } catch (e) {}
    showRange(); slideBars = dirty = true;
  });
});
showRange();
// Silence alone is never "stuck": five quiet minutes with nothing running is your turn, as in the session list.
function quiet(t) { return st.meta.status === 'active' && Core.sessionView(st, t, null).state === 'turn'; }
function lanesOf(m, t) { return Gantt.lanesOf(st, m, t); }
function laneTip(key, full) {
  var m = curMission(), t = now(), ln = lanesOf(m, t).filter(function (x) { return x.key === key; })[0];
  if (!ln) return '';
  var a = st.agents[key], b = Core.busyStats(st, key, ln.s, ln.e), idleMs = b.idle.reduce(function (n, g) { return n + g[1] - g[0]; }, 0);
  var u = key === 'main' ? st.mainUsage : a && a.usage, marks = st.marks.filter(function (mk) { return mk.agent === key && mk.t >= ln.s && mk.t <= ln.e; });
  var rows = [['STATUS', key === 'main' ? stateNow()[0] : a.status], ['LAUNCHED', hhmmss(ln.s)],
    ['BUSY', b.pct + '%  (' + dur(b.busyMs) + ' of ' + dur(ln.e - ln.s) + ')'], ['IDLE GAPS', b.idle.length ? b.idle.length + '  (' + dur(idleMs) + ')' : 'none'],
    ['TOOL CALLS', String(key === 'main' ? Core.summary(st, m).tools - st.agentOrder.reduce(function (n, k) { return n + st.agents[k].tools; }, 0) : a.tools)],
    ['LAST TOOL', (key === 'main' ? st.mainLast : a.lastTool) || '—'], ['TOKENS', u ? compact(u.tokens) : '—'], ['COST', u && u.cost != null ? money(u.cost) : '—'],
    ['MARKS', marks.length ? marks.map(function (mk) { return mk.kind; }).join(', ') : 'none']];
  return '<div class="t1">' + esc(Gantt.agentName(st, key)) + '</div><div class="t2">' + esc(key === 'main' ? 'Orchestrator' : a.desc) + '</div>' +
    '<table>' + rows.map(function (r) { return '<tr><td>' + r[0].charAt(0) + r[0].slice(1).toLowerCase() + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
    (full ? '' : '<div style="color:var(--dim);margin-top:6px">click to pin</div>');
}
function tipFor(key, full) {
  if (key && key.indexOf('lane:') === 0) return laneTip(key.slice(5), full) || null;
  return key && st.tasks[key] ? taskTip(st.tasks[key], full) : null;
}
// Once the work is over its charts end there: a mission opened the next day keeps its bars.
function endOf(m, t) {
  var done = Core.missionState(st, m) === 'done', over = done || st.meta.status === 'ended';
  return { over: over, t: done ? Core.missionTasks(st, m).reduce(function (a, tk) { return Math.max(a, tk.done); }, 0) : over ? st.meta.last : t };
}
// A lane's [word, colour, class]. A sub-agent's loop is its own, and so is a wait.
function laneTone(m) {
  var waits = Core.openWaits(st).map(function (w) { return w.agent || 'main'; }), said = stateNow()[1], live = Core.missionState(st, m) === 'live';
  function tone(k, word) { return [word || TONES[k][0], TONES[k][1], 's-' + k]; }
  return function (key) {
    var a = st.agents[key], run = a ? a.status === 'running' : live;
    if (run && waits.some(function (w) { return w === key || (a && a.realId === w); })) return tone('needs');
    if (run && st.loops[key]) return tone('stuck');
    if (a) return run ? tone('work') : a.status === 'failed' ? tone('none', 'Failed') : tone('done', 'Finished');
    return !live ? tone(Core.missionState(st, m) || 'paused') : said === 'done' ? tone('done') : said === 'turn' ? tone('quiet') : tone('work');
  };
}
function renderLanes() {
  var wrap = $('gantt-wrap'), svg = $('gantt'), t = now(), m = curMission(), end = endOf(m, t);
  $('rows').hidden = true;
  var r = Gantt.lanes(st, m, { now: end.t, width: wrap.clientWidth, theme: theme, layout: { phone: matchMedia('(max-width:720px)').matches, over: end.over, tone: laneTone(m) } });
  wrap.className = r ? 'lanes' : 'none';
  var em = wrap.querySelector('.empty');
  if (!r) {
    svg.setAttribute('width', 0); svg.setAttribute('height', 0); put(svg, ''); renderLegend({});
    if (!em) wrap.insertAdjacentHTML('beforeend', '<div class="empty"><b>No agents yet</b>They appear here once Claude starts the mission.</div>');
    return;
  }
  if (em) em.remove();
  svg.setAttribute('width', r.width); svg.setAttribute('height', r.height); svg.setAttribute('viewBox', '0 0 ' + r.width + ' ' + r.height);
  keepFocus(svg, r.svg);
  renderLegend(r.kinds);
  if (pinned) { var ph = tipFor(pinned, true); if (ph) put(tip, ph); }
  renderEta(r.fc, t);
}
// The header's ETA, or once the mission is done how long it took; both views.
function renderEta(fc, t) {
  var time = tookNow();
  if (time && time.end) {
    $('eta-lbl').textContent = 'Took';
    put($('eta'), esc(Core.took(time.ms) + (time.planned != null ? ', planned ' + Core.took(time.planned) : ''))); $('eta').title = '';
  } else {
    $('eta-lbl').textContent = 'Finish';
    put($('eta'), fc.eta == null || st.meta.status === 'ended' ? '—' : esc('about ' + clockTime(fc.eta)));
    $('eta').title = fc.eta == null ? '' : 'In ' + dur(Math.max(0, fc.eta - t));
  }
}

/* ---------- the timeline's rows (v1.13.0): one per task, with its story ---------- */
// Row state -> [word, colour of its bar]. Paused: under way, but the turn or the session is over.
var TONES = { done: ['Done', 'var(--good)'], work: ['Working', 'var(--work)'], needs: ['Needs you', 'var(--need)'], stuck: ['Stuck', 'var(--stuck)'],
  quiet: ['Your turn', 'var(--quiet)'], paused: ['Paused', 'var(--quiet)'], wait: ['Waiting', 'var(--quiet)'], ready: ['Ready', 'var(--quiet)'], none: ['', 'var(--quiet)'] };
var STORY_CLS = { failed: 'fail', stuck: 'bad', waiting: 'ask', done: 'good' };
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
  showFeed(); logSig = ''; dirty = true;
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
  if (tk.key === slotKey && CockpitReply.showing()) return 'needs'; // its question is on the page
  if (st.waiting && openItem('waiting', tk.key)) return 'needs';
  if (tk.status === 'pending') return Core.isBlocked(st, tk) ? 'wait' : 'ready';
  var ag = tk.agentKey && st.agents[tk.agentKey], status = Core.statusAt(st, t);
  if (status === 'ended' || (status === 'idle' && !(ag && ag.status === 'running'))) return 'paused';
  return openItem('stuck', tk.key) ? 'stuck' : Core.isStalled(st, tk, t) && quiet(t) ? 'quiet' : 'work';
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
  if (tone === 'quiet' || (tone === 'work' && Core.isStalled(st, tk, t))) return 'Nothing has happened for 5 minutes';
  if (tone === 'done') {
    it = items.filter(function (x) { return x.kind === 'done'; }).pop();
    if (!it) return 'Finished at ' + clockTime(tk.done) + (tk.started ? ', after ' + dur(tk.done - tk.started) : ''); // the story keeps only so much
  }
  if (tone === 'needs' && it) return sentence(it, tk, t).replace(/ needs you: it /, ' ').replace(/ needs you: /, ' asks: '); // the row's word has said that
  if (tone === 'stuck' && it) return sentence(it, tk, t).replace(/^.*? is stuck: (it )?(.)/, function (_, a, c) { return c.toUpperCase(); });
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
  put(r.btn, '<span class="nm">' + name + '</span><span class="sn">' + (TONES[tone][0] && line.indexOf(TONES[tone][0]) !== 0 ? '<span class="wd">' + TONES[tone][0] + '.</span> ' : '') + esc(line) + '</span>');
  if (r.open !== open) { r.open = open; setOpen(r.btn, r.body, open); }
  // The recovery prompt of a task that is stuck or has gone quiet, and a note to Claude where this page can send one.
  var note = open && key !== 'fold' && CockpitReply.noteButton(key === 'mission' ? null : key);
  if (note) { if (note.parentNode !== r.act) r.act.appendChild(note); } else if (open && r.note) r.note.remove();
  r.note = note || (open ? null : r.note);
  var help = tone === 'stuck' || tone === 'quiet' || (tone === 'work' && Core.isStalled(st, st.tasks[key], now()));
  r.copy.hidden = !help;
  r.act.hidden = !(open && (note || help));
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
    var rank = function (k) { return tones[k] === 'needs' ? 0 : tones[k] === 'stuck' || tones[k] === 'quiet' ? 1 : k === 'mission' ? 2 : 3; };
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
    if (at === el) at = el.nextSibling;
    el.remove();
  });
  keys.forEach(function (k) {
    var el = (rowEls[k] || (rowEls[k] = newRow(k))).el;
    if (el === at) { at = el.nextSibling; return; }
    box.insertBefore(el, at);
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
    var tk = st.tasks[g.task], tone = tones[g.task], dflt = tone === 'stuck' || tone === 'quiet';
    words[g.task] = tone;
    if (saidWords && saidWords[g.task] && saidWords[g.task] !== tone) said.push('Task ' + tk.id + ' ' + Core.trunc(tk.subject, 60) + ': ' + TONES[tone][0]);
    if (rowEls[g.task]) drawRow(g.task, tone, '<i>#' + esc(tk.id) + '</i>' + esc(tk.subject), lineOf(tk, tone, g.items, t), openRow(g.task, dflt), function () {
      return (tk.description ? '<p class="ds">' + esc(tk.description) + '</p>' : '') + (feedView === 'details' ? taskLog(g.task) : storyHtml(g.items, tk, t));
    });
  });
  if (said.length) $('live').textContent = Core.visible(said.join('. '));
  saidWords = words;
  return plan;
}
// Read after every row is written, so the browser lays the page out once.
function rowLayout(keys, over) {
  var rows = {}, first = (rowEls[keys.filter(function (k) { return rowEls[k]; })[0]] || rowEls.fold).slot;
  keys.forEach(function (k) {
    var r = rowEls[k] || rowEls.fold, h = r.slot.offsetHeight, tone = rowEls[k] ? r.tone : 'done';
    rows[k] = { y: r.el.offsetTop, h: r.th.offsetHeight, cy: r.slot.offsetTop + h / 2, tone: tone, folded: !rowEls[k], color: TONES[tone][1] };
  });
  return { left: Math.max(16, first.offsetLeft), over: over, height: $('rows').offsetHeight, rows: rows };
}
// Something in a row changed height on its own (a reply being typed, a font): move the bars with it.
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(function () { dirty = true; }).observe($('rows'));

/* ---------- the reply slot: where a question from Claude opens ---------- */
// One element, always above the timeline, outside everything drawn from a string. replySlot(key) remembers the task it
// is about, whose row is marked "Needs you", and returns it.
var slotKey = null, slotEl = $('reply-slot'), slotHome = $('slot-home');
function replySlot(key) { if (slotKey !== key) { slotKey = key; dirty = true; } return slotEl; }
// What was said on the card has been read: the focus goes from it to its task's row. homed is a button the page
// put the focus on by itself: until a key is pressed there, that does not hold the rows in place.
function moveOn() {
  var row = view === 'tasks' && feedView !== 'changes' && !hangarMode && (rowEls[slotKey] || order.folded[slotKey] && rowEls.fold);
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
function unsent(all, but) { return CockpitReply.hasDraft(all, but) || CockpitReview.hasDraft($('changes'), all ? undefined : shownSid()); }

// The Changes button says when this session has comments that were not sent.
function markChanges() {
  put(document.querySelector('[data-feed="changes"]'), 'Changes' + (CockpitReview.hasDraft($('changes'), shownSid()) ? '<span aria-hidden="true"> •</span><span class="sr">, unsent comments</span>' : ''));
}

function hasTask() { return st.order.some(function (k) { return !st.tasks[k].deleted; }); }
// Where "Show me" leads on the turns: the newest turn's last line about waiting.
function waitingLine(turn) {
  var line = turn && [].slice.call(turn.querySelectorAll('.ask')).pop();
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
    var a = document.activeElement, on = !!a && el.contains(a) && a.classList.contains('ask'); // "Show me" put the focus there
    put(el, '<h2>' + esc(asked) + '</h2>' + (u.items.length ? storyHtml(u.items, null, t) : ''));
    if (el === at) at = el.nextSibling; else list.insertBefore(el, at);
    var line = on && waitingLine(el);
    if (line && line !== document.activeElement) line.focus({ preventScroll: true });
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
  var rows = rowEls; rowEls = {};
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
    if (Core.missionTasks(st, curMission()).length) renderEta(Core.forecast(st, curMission(), now()), now());
    saidWords = null;
    return renderChanges();
  }
  if (renderTurns(curMission(), now())) return;
  if (view === 'agents') return renderLanes();
  var wrap = $('gantt-wrap'), svg = $('gantt'), t = now(), m = curMission();
  $('rows').hidden = false;
  var keys = renderRows(m, t);
  wrap.className = keys.length ? '' : 'none';
  var end = endOf(m, t), over = end.over;
  $('range-seg').hidden = !keys.length || over;
  var r = keys.length ? Gantt.tasks(st, m, { now: end.t, width: $('rows').clientWidth, theme: theme, truth: demo === 'replay' ? truth : null, layout: rowLayout(keys, over), window: range === 'now' }) : null;
  if (!r) {
    svg.setAttribute('width', 0); svg.setAttribute('height', 0); put(svg, '');
    put($('eta'), '—');
    renderLegend({});
    if (!wrap.querySelector('.empty') && (loaded || demo)) wrap.insertAdjacentHTML('beforeend', (demo ? '<div class="empty"><b>No tasks yet</b>Waiting for Claude to break the work into tasks…</div>' : '<div class="empty"><b>No tasks yet</b><p>Tasks appear here as Claude files them.</p><p>The story, agents and numbers fill in as it works.</p><p>' + (openMode === 'session' ? 'This page opens by itself when a session starts.' : openMode === 'never' ? 'Open it any time with /cockpit.' : 'This page opens by itself when the first task is filed.') + '</p><p class="try">Try /cockpit demo to see a full mission.</p></div>'));
    return;
  }
  var em = wrap.querySelector('.empty'); if (em) em.remove();
  svg.setAttribute('width', r.width); svg.setAttribute('height', r.height); svg.setAttribute('viewBox', '0 0 ' + r.width + ' ' + r.height);
  function draw() { keepFocus(svg, r.svg); }
  if (slideBars) { // Now and Whole mission: the same bars, at other places
    slideBars = false; CockpitMotion.slide(svg, draw);
    if (!CockpitMotion.calm()) { slidUntil = performance.now() + 500; setTimeout(function () { dirty = true; }, 520); }
  } else if (performance.now() >= slidUntil) draw();
  lastSch = r.sch;
  renderLegend(r.kinds);
  if (pinned && st.tasks[pinned]) put(tip, taskTip(st.tasks[pinned], true)); // live while open
  renderEta(r.fc, t);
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
  if (!list.length) return '<div class="files"><span class="lbl">Files</span> <span style="color:var(--dim)">none recorded</span></div>';
  return '<div class="files"><div class="lbl">Files, ' + list.length + '</div>' + list.slice(0, 30).map(function (p) { var x = f[p]; return '<div class="' + (x.edits ? 'ed' : '') + '" title="' + esc(p) + '">' + (x.edits ? '✎' + x.edits + ' ' : '· ') + esc(p) + (x.reads && x.edits ? ' <span style="color:var(--dim)">+' + x.reads + ' reads</span>' : '') + '</div>'; }).join('') + (list.length > 30 ? '<div style="color:var(--dim)">+' + (list.length - 30) + ' more</div>' : '') + '</div>';
}
function taskTip(tk, full) {
  var s = lastSch && lastSch[tk.key];
  var own = ownerOf(tk), rp = full && Core.recoveryPrompt(st, tk, now());
  var rows = [['STATUS', Core.isBlocked(st, tk) ? 'waiting' : tk.status.replace('_', ' ')], ['OWNER', !own ? 'unassigned' : own.key === 'main' ? 'Claude' : own.name], ['FILED', hhmmss(tk.created)]];
  if (tk.started) rows.push(['STARTED', hhmmss(tk.started)]);
  if (tk.done) rows.push(['DONE', hhmmss(tk.done) + '  (' + dur(tk.done - tk.started) + ')']);
  else if (s && s.proj) rows.push(['FORECAST', 'done ≈ ' + hhmmss(s.e)]);
  var pv = pvaFor(tk.mission), pt = pv && pv.tasks[tk.key];
  if (pt) rows.push(['FORECAST', dur(pt.predicted)], ['ACTUAL', dur(pt.actual) + '  (' + sdur(pt.actual - pt.predicted) + ')'], ['RATIO', pt.ratio.toFixed(2) + '×'], ['BASED ON', BASIS[pt.basis] || '—']);
  if (tk.blockedBy.length) rows.push(['WAITS ON', tk.blockedBy.map(function (k) { var b = st.tasks[k]; return '#' + (b ? b.id : k) + (b && b.status === 'completed' ? ' ✓' : ''); }).join('  ')]);
  if (tk.blocks.length) rows.push(['UNBLOCKS', tk.blocks.map(function (k) { return '#' + (st.tasks[k] ? st.tasks[k].id : k); }).join('  ')]);
  return '<div class="t1">#' + esc(tk.id) + ' ' + esc(tk.subject) + '</div>' + (tk.description ? '<div class="t2">' + esc(tk.description) + '</div>' : '') +
    '<table>' + rows.map(function (r) { return '<tr><td>' + r[0].charAt(0) + r[0].slice(1).toLowerCase() + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
    (full ? filesHtml(tk) + (rp ? '<button class="btn" id="rp-btn" style="margin-top:8px" title="' + esc(rp) + '">Copy recovery prompt</button>' : '') : '<div style="color:var(--dim);margin-top:6px">click for files</div>');
}
// The prompt is copied raw (never through innerHTML); the pinned card re-renders live, so look it up again on click.
tip.addEventListener('click', function (e) {
  var b = e.target.closest('#rp-btn'), tk = b && pinned && st.tasks[pinned], p = tk && Core.recoveryPrompt(st, tk, now());
  if (p) copyText(p, function (ok) { b.textContent = ok ? 'Copied' : 'Copy failed'; });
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
  var said = stateNow(), run = st.agentOrder.filter(function (k) { return st.agents[k].status === 'running'; });
  function who(key, name, live, what) {
    var lp = live && loopOf(key);
    return '<span class="who' + (lp ? ' stuck' : '') + '" style="--c:' + color(key) + '"><i class="lamp' + (live ? ' pulse' : '') + '"></i><b>' + esc(name) + '</b> ' + (lp ? 'stuck' : what) + '</span>';
  }
  var back = st.agentOrder.length - run.length;
  put($('crew-btn'), th('<span>Agents</span>' + who('main', st.meta.app === 'codex' ? 'Codex' : 'Claude', said[1] === 'working' || said[1] === 'stuck', esc((said[1] === 'stuck' ? 'Working' : said[0]).toLowerCase())) + // stuck itself comes from the loop: it may be another agent's
    run.slice(0, 6).map(function (k) { var a = st.agents[k]; return who(k, String(a.type || 'agent').split(':').pop(), true, 'working, ' + dur(now() - a.started)); }).join('') +
    (run.length > 6 ? '<span class="who">' + (run.length - 6) + ' more working</span>' : '') + (back ? '<span class="who">' + back + ' finished</span>' : '')));
}
function renderAgents() {
  renderCrew();
  if ($('agents').hidden) return;
  var html = [], said = stateNow(), busy = said[1] === 'working' || said[1] === 'stuck';
  var mainTasks = Core.missionTasks(st, curMission()).filter(function (t) { var o = ownerOf(t); return o && o.key === 'main' && t.status === 'in_progress'; });
  html.push('<div class="agent" style="--c:var(--ink)" data-agent="main"><div class="hd"><span class="lamp ' + (busy ? 'ok pulse' : said[1] === 'done' ? '' : 'warn') + '"></span><span class="ty">' + (st.meta.app === 'codex' ? 'Codex' : 'Claude') + '</span>' + loopBadge('main') + '<span class="st ' + (busy ? 'run' : '') + '">' + esc(said[1] === 'stuck' && !loopOf('main') ? 'Working' : said[0]) + '</span></div>' +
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
    html.push('<div class="agent' + (run ? '' : ' done') + '" style="--c:' + c + '" data-agent="' + Core.esc(k) + '"><div class="hd"><span class="lamp' + (run ? ' ok pulse' : '') + '"></span><span class="ty">' + esc(String(a.type || 'agent').split(':').pop()) + '</span>' + loopBadge(k) +
      (a.bg ? '<span class="lbl">bg</span>' : '') + '<span class="st ' + (run ? 'run' : a.status === 'failed' ? 'fail' : '') + '">' + (run ? 'Working, ' : a.status === 'failed' ? 'Failed, ' : 'Finished, ') + dur(el) + '</span></div>' +
      '<div class="ds" title="' + esc(a.desc) + '">' + esc(a.desc) + '</div>' + loopLine(k) +
      (a.lastTool ? '<div class="ln" title="' + esc(a.lastTool) + '">↳ ' + esc(a.lastTool) + '</div>' : '') +
      '<div>' + a.tasks.map(function (tk) { var t = st.tasks[tk]; if (!t) return ''; return '<span class="chip ' + (t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'run' : '') + '">#' + esc(t.id) + ' ' + esc(Core.trunc(t.subject, 26)) + '</span>'; }).join('') +
      (a.tools ? '<span class="chip">' + a.tools + ' calls' + usageTxt(a.usage) + '</span>' : a.usage ? '<span class="chip">' + usageTxt(a.usage).slice(3) + '</span>' : '') + '</div></div>');
  });
  if (!keys.length) html.push('<div class="empty" style="padding:24px 10px">No agents yet<br>They appear here when Claude delegates</div>');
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
  el.innerHTML = th(st.log.slice(-300).map(logLine).join('')) || '<div class="empty">Nothing logged yet</div>';
  if (atBottom) el.scrollTop = el.scrollHeight;
}

/* ---------- desktop notifications (#60) ---------- */
// Off until turned on in the Alerts panel (alerts.js), which asks for permission only from that click.
var alertsSeen = {};         // keys already notified, or present when the session was loaded
function notifyOn() { return typeof Notification !== 'undefined' && localStorage.getItem('cockpit-notify') === '1' && Notification.permission === 'granted'; }
function seedAlerts() {
  alertsSeen = {}; Core.alertsFor(st).forEach(function (a) { alertsSeen[a.key] = 1; });
  Core.openWaits(st).forEach(function (w) { alertsSeen['w:' + w.t] = 1; }); // an older one may show again
}
var served = false;          // our own server sent this page: not the demo on GitHub Pages, not a file
function showBell() { $('notify-btn').hidden = $('alerts-tab').hidden = !served || !!demo; }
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
[$('notify-btn'), $('alerts-tab')].forEach(function (b) { b.addEventListener('click', function () { CockpitAlerts.open(b); }); });
CockpitAlerts.init({
  available: function () { return served && !demo; },
  pageKey: function () { return noKeyShown ? null : key; },
  desktop: { on: notifyOn, set: function (on) { localStorage.setItem('cockpit-notify', on ? '1' : '0'); dirty = true; } }
});
// The bell, once the server has said it is a cockpit.
function fromServer() {
  if (served) return;
  served = true; showBell();
  clearShown();
}
// A tapped alert: the worker brings this page to the front, and the page goes there itself, so an unsent answer is asked about.
function hearTaps() {
  var sw = navigator.serviceWorker;
  if (!sw) return;
  sw.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.type !== 'open' || !/^\/(s\/[^/\\?#]+)?$/.test(d.url) || !key || noKeyShown) return;
    if (!visits) return history.replaceState({ i: at }, '', d.url); // not connected yet: connect() opens the address, and a new card arms itself
    closeDialogs(isShown(idOf(d.url)), function () { visit(d.url); CockpitReply.arm(); }); // a card that comes into view waits for a new press
  });
  if (sw.startMessages) sw.startMessages();
}
// Nothing open may cover what comes next. A dialog reports its close a moment later, and may move the focus then: wait for that.
// stay: the page is there already, so only the Alerts panel goes, and what is typed in another dialog is kept.
function closeDialogs(stay, then) {
  if (!stay && sheet) sheet.close(); // what is typed in it stays with the card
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
function renderAll() {
  renderTop(); renderGantt();
  ['done-of', 'eta', 'cost'].forEach(function (id) { $(id).parentNode.hidden = $(id).textContent === '—'; }); // the line under the title says only what is known
  renderAgents(); renderLog();
}
var hangarMode = false, loaded = false; // loaded: the open session's events have come once
var mq = matchMedia('(prefers-color-scheme: light)');
setTheme(localStorage.getItem('cockpit-theme') || (mq.matches ? 'light' : 'dark'));
mq.addEventListener('change', function (e) { if (!localStorage.getItem('cockpit-theme')) setTheme(e.matches ? 'light' : 'dark'); });
$('theme-btn').addEventListener('click', function () { var t = theme === 'light' ? 'dark' : 'light'; localStorage.setItem('cockpit-theme', t); setTheme(t); });
function frame() { if (dirty && !hangarMode) { dirty = false; renderAll(); } CockpitReply.watch(); requestAnimationFrame(frame); }
// Redraw each second while work is live, and once more when a silent turn turns idle (#35).
var shownStatus = '';
var wasPaired = null, wasAsked = null;
setInterval(function () {
  drawList(); if (leaveTo) renderNotice();
  if (hangarMode) return;
  markChanges();
  renderClock(); clearForYou();
  // Pairing and cards change with no event of the session's own.
  var p = CockpitReply.paired(), ask = CockpitReply.showing(), el = ask && ask.el;
  if (p !== wasPaired || el !== wasAsked) { if (p && !wasPaired && feedView === 'changes') loadChanges(); wasPaired = p; wasAsked = el; dirty = true; }
  var cur = Core.statusAt(st, now()); if (cur === 'active' || cur === 'waiting' || cur !== shownStatus) dirty = true;
}, 1000);
window.addEventListener('resize', function () { dirty = true; });
// Live events only: the init replay applies history with Core.apply directly.
// Notify here too: requestAnimationFrame stops in a background tab, but stream events still arrive (#60).
function feed(ev) { var m = st.mission, was = statuses(); Core.apply(st, ev); dirty = true; notifyNew(); if (st.mission > m) CockpitShare.dismiss(); finishedNow(was); clearForYou(); }
function statuses() { var s = {}; st.order.forEach(function (k) { s[k] = st.tasks[k].status; }); return s; }
// The last task of a mission just finished: it draws itself once (share.js), unless something here needs you. A replay
// shows its picture only when asked. was: each task's status before the event.
var drawn = {}; // session id and mission number
function finishedNow(was) {
  if (demo === 'replay' || hangarMode) return; // the demo plays on behind All sessions
  var k = st.order.filter(function (k) { return st.tasks[k].status === 'completed' && was[k] !== 'completed'; })[0], m = k && st.tasks[k].mission, id = sessionId + ':' + m;
  if (!k || drawn[id] || Core.missionState(st, m) !== 'done') return;
  drawn[id] = 1;
  if (needsYou()) return;
  CockpitShare.finish(CockpitShare.model(st, m), st.missions[m - 1].label, $('share-btn'));
  setTimeout(function () { if (document.querySelector('.share-moment')) $('live').textContent = 'The mission is finished. You can share a picture of it.'; }, 1000); // after the task's own line
}
// The finish card never lies over a question or something being typed.
function needsYou() { return !!(st.waiting || CockpitReply.showing() || unsent()); }
function clearForYou() { if (needsYou()) CockpitShare.dismiss(); }
function shareFrom() { return demo === 'replay' ? truth : st; } // a replay squeezes the time
$('share-btn').addEventListener('click', function () {
  var from = shareFrom(), m = curMission(), pic = CockpitShare.model(from, m);
  if (pic) CockpitShare.open(pic, from.missions[m - 1].label, this);
});

/* ---------- notice: a newer session to follow, or this one has ended (#24) ---------- */
// The server sends 'next' instead of opening another window. Only a page left on an ended
// session gets auto: true and moves; the others (and the hangar) are offered a link.
var openMode = 'first-task', offer = null, noKeyShown = false, unreachable = false;
// Leaving with something unsent: the page asks first, in the notice. The demo sends nothing, so it never asks.
var leaveTo = null, leaveFor = null, leaveFrom = null, leaving = false; // leaveFor: the session it leads to
// to: the session being opened. What was typed for that one is waiting there.
function holds(to) { return demo !== true && !leaving && unsent(false, to); }
function leave(go, to) {
  if (!holds(to)) return go();
  if (!leaveTo) leaveFrom = document.activeElement;
  leaveTo = go; leaveFor = to; renderNotice(); $('notice').querySelector('#leave-no').focus();
}
function visit(url) {
  var id = idOf(url);
  if (demo === true) return demoGo(id);
  if (!isShown(id)) leave(function () { openSession(id); }, id);
}
// Leaving was agreed to: this holds for what was typed by then.
['input', 'change'].forEach(function (type) { document.addEventListener(type, function () { leaving = false; }); });
window.addEventListener('beforeunload', function (e) { if (demo !== true && unsent(true)) { e.preventDefault(); e.returnValue = ''; } }); // a kept answer would go with the tab
document.addEventListener('click', function (e) {
  var a = e.target.closest && e.target.closest('a'), to = a && a.getAttribute('href') || '';
  if (!/^(\?demo#)?\/(s\/|$)/.test(to) || (demo !== true && !key) || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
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
  if (leaveTo && !holds(leaveFor)) { // sent or cleared since: nothing to ask
    leaveTo = null;
    if ($('notice').contains(document.activeElement) && leaveFrom && leaveFrom.focus) leaveFrom.focus();
  }
  if (leaveTo) html = 'You have something you have not sent. Leave anyway? <button class="btn" id="leave-no">Stay here</button><button class="btn" id="leave-yes">Leave</button>';
  else if (noKeyShown) html = (key ? REFUSED : NO_KEY) + PASTE;
  else if (demoSaid) html = esc(demoSaid);
  else if (unreachable) html = 'Can\'t reach the cockpit. Trying again.';
  else if (cardAway() && !sheet && CockpitReply.failed()) html = esc(nameOf(CockpitReply.failed().sid) + ': ' + CockpitReply.failed().text) + ' <button class="btn" id="notice-lost">Show it</button>';
  else if (offer) html = 'New session: ' + esc((offer.project ? offer.project + ', ' : '') + Core.trunc(offer.label || offer.id, 50)) +
    ' <a class="btn" href="/s/' + encodeURIComponent(offer.id) + '">Open it</a><button class="btn" id="notice-x" title="Dismiss">✕</button>';
  else if (!demo && !hangarMode && st.meta.status === 'ended') html = 'Session ended. ' + (openMode === 'never' ? 'You can close this window.' : unsent() ? 'This window stays here while it holds text you have not sent.' : 'This window switches to your next session.');
  var n = $('notice'); put(n, html); n.style.display = html ? 'flex' : 'none';
}
$('notice').addEventListener('click', function (e) {
  var id = e.target.id, go = leaveTo, lost = id === 'notice-lost' && CockpitReply.failed();
  if (lost) return overList(lost.sid);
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
function idOf(url) { var m = /^(?:\?demo#)?\/s\/([^/?#]+)/.exec(url); return m ? decodeURIComponent(m[1]) : null; }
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
  var was = sessionId, over = hangarMode && id !== null;
  clearPage();
  leaving = leaving && id === null; // all sessions shows the same card, with the same unsent answer
  sessionId = id; hangarMode = id === null;
  forgetSession();
  showHangar(hangarMode);
  if (hangarMode) hangar(); else connectSession(id);
  CockpitReply.moved();
  drawList(); renderNotice(); placePages();
  arrive(id, was, over);
  if (visits > 1) $('live').textContent = 'Opened ' + (hangarMode ? 'all sessions' : nameOf(id));
}
function clearPage() {
  clearTimeout(backTimer); $('page').classList.remove('off');
  if (sheet) sheet.close(); // one still fading finishes at once: the card's place is needed
}
// The page that was opened comes in, and takes the focus where it covered the list or uncovered it.
function arrive(id, was, over) {
  var pg = $('page');
  if (over && narrow.matches && !CockpitMotion.calm()) { // slides in over the list
    pg.style.transition = 'none'; pg.classList.add('off'); void pg.offsetWidth;
    pg.style.transition = ''; pg.classList.remove('off');
  } else if (visits > 1) CockpitMotion.swap(pg);
  if (narrow.matches && visits > 1) {
    var to = id === null ? [].filter.call($('session-list').querySelectorAll('.ses a'), function (a) { return idOf(a.getAttribute('href')) === was; })[0] : $('mission-name');
    if (to) to.focus({ preventScroll: true });
  }
}
/* ---------- below 1050 px: one page at a time (motion.js) ---------- */
// The list lies under the open session; "/" shows the list or, by the tab bar, all sessions.
var narrow = matchMedia('(max-width:1049px)'), backTimer = 0, sheet = null;
function placePages() {
  var over = narrow.matches && !hangarMode && !$('sessions').hidden;
  if (over) { $('sessions').setAttribute('inert', ''); $('page').setAttribute('data-back', ''); }
  else { $('sessions').removeAttribute('inert'); $('page').removeAttribute('data-back'); }
  if (!hangarMode) showTab('sessions'); // where Back leads
}
function showTab(tab) {
  document.body.classList.toggle('clock', tab === 'clock');
  document.querySelectorAll('[data-tab]').forEach(function (b) { b.setAttribute('aria-current', String(b.getAttribute('data-tab') === tab)); });
}
document.querySelectorAll('[data-tab]').forEach(function (b) { b.addEventListener('click', function () { showTab(b.getAttribute('data-tab')); if (window.scrollTo) window.scrollTo(0, 0); }); });
narrow.addEventListener('change', function () { placePages(); dirty = true; });
function goBack() {
  var open = demo === true ? demoGo : openSession;
  leave(function () {
    if (!narrow.matches || CockpitMotion.calm()) return open(null);
    $('page').classList.add('off'); // its own transition; Back only counts once it is out of sight
    backTimer = setTimeout(function () { open(null); }, 500);
  });
}
$('back-btn').addEventListener('click', goBack);
window.addEventListener('scroll', function () { document.body.classList.toggle('scrolled', window.scrollY > 48); });
// A question from the list, in a sheet over it. The one card moves in with what is typed in it, and always back.
function askInSheet(id) {
  if (!CockpitReply.showFor(id)) return visit(urlOf(id)); // this page is not paired, or the answer is on its way
  CockpitReply.carry(function () { sheet = CockpitMotion.sheet(slotEl, function () { return [].filter.call($('session-list').querySelectorAll('.ses a'), function (a) { return idOf(a.getAttribute('href')) === id; })[0]; }, {
    guard: function () { var c = CockpitReply.showing(); return !(c && typedIn(c.el)) || confirm('Your answer is not sent yet. Close anyway? It will still be here.'); },
    onClose: function () { sheet = null; CockpitReply.carry(function () { slotHome.appendChild(slotEl); }); }
  }); });
}
function asking() { return !!sheet && CockpitMotion.sheetOpen(); } // this one, and not already fading
// Below 1050 px All sessions shows no card: the list or the clock, and the sheet.
function cardAway() { return narrow.matches && hangarMode && !$('sessions').hidden; }
function overList(id) { showTab('sessions'); askInSheet(id); renderNotice(); }
function endSheet(text) {
  if (sheet) sheet.close(); else if (!cardAway()) return; // the card itself says it
  toast(text); $('live').textContent = text;
}
var toastTimer = 0;
function toast(text) {
  $('toast').textContent = text; $('toast').classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(function () { $('toast').classList.remove('show'); }, 2600);
}
CockpitMotion.swipes($('desk'), { back: goBack });
function nameOf(id) {
  var s = (hangarList || []).filter(function (x) { return x.id === id; })[0];
  return Core.visible(s && s.label || 'a session');
}
// Everything that belongs to one session. Text that was not sent stays with reply.js and review.js, by session.
function forgetSession() {
  CockpitShare.clear();
  demoTimers.forEach(clearTimeout); demoTimers = []; demoUntil = 0; demoSaid = '';
  demo = false; loaded = false; truth = null; recorded = []; $('demo').style.display = 'none';
  st = Core.createState(coreOpts); sel = null; lastSch = null; shownStatus = ''; wasAsked = null;
  hover = null; lit = false; unpin();
  slotKey = null;
  Object.keys(rowEls).forEach(function (k) { rowEls[k].el.remove(); });
  $('turns').hidden = true; $('turns-note').textContent = ''; $('turns-list').textContent = ''; // the note itself stays with reply.js
  rowEls = {}; userOpen = {}; saidWords = null; $('live').textContent = '';
  order = { m: 0, keys: [], folded: {} }; homed = null; atRows = false;
  changesData = null; changesBusy = false; CockpitReview.leave($('changes'));
  feedView = lastFeed; showFeed(); logSig = ''; markChanges();
  $('eta-lbl').textContent = 'Finish'; put($('eta'), '—'); $('eta').title = '';
  hiddenAt = null; hideSince(); // seedAlerts starts alertsSeen afresh when the session's events arrive
  offer = null; leaveTo = leaveFrom = null;
  var em = $('gantt-wrap').querySelector('.empty');
  if (em) em.remove();
  document.querySelectorAll('dialog[open]').forEach(function (d) { d.close(); });
  $('top').classList.remove('menu'); $('menu-btn').setAttribute('aria-expanded', 'false');
  dirty = true;
}
window.addEventListener('popstate', function (e) {
  if (demo === true || !key) return;
  if (!e.state) { history.replaceState({ i: ++at }, '', location.pathname + location.search + location.hash); return; } // a #fragment typed by hand
  var id = idOf(location.pathname), by = e.state.i - at;
  if (isShown(id) || (!holds(id) && !asking())) {
    at = e.state.i;
    if (!isShown(id)) openSession(id, true);
    return;
  }
  history.go(-by); // the address stays right while the page asks
  if (asking()) return sheet.dismiss(); // the notice lies inert behind it
  leave(function () { history.go(by); }, id);
});

/* ---------- live mode ---------- */
/* page-key:start */
// The key for the read routes (#50): the #k= of the link the cockpit opens, saved for later visits
// (a bookmark, a link in the list) and dropped from the address bar. null when this browser never got one.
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
// The stream is up or down. While it is down the page says so, whatever is open.
function reach(ok) { unreachable = !ok; renderNotice(); }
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
    loaded = true;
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
  src.onerror = function () { if (src !== es) return; setLink('warn pulse', 'Reconnecting…'); reach(false); checkKey(src); };
  src.onopen = function () { if (src === es) { setLink('ok', 'Live link to Claude Code'); reach(true); } };
}
/* ---------- the session list (sessions.js) ---------- */
function onList(list) {
  hangarList = list; drawList();
  // The list knows of a question that closed with no event, as after Esc: every wait newer than the one it shows is over.
  // A list from before the question says nothing about it.
  var s = !demo && list.filter(function (x) { return x.id === sessionId; })[0];
  while (s && s.view && st.waiting && s.last >= st.waiting.t && (!CockpitSessions.needsYou(s) || (s.waiting && s.waiting.t < st.waiting.t))) { Core.dropWait(st, now()); dirty = true; }
  if (hangarMode) renderHangar();
}
function drawList() {
  if (demo === true) hangarList = demoList();
  var on = !!hangarList;
  if ($('sessions').hidden === on) { $('sessions').hidden = !on; document.body.classList.toggle('listed', on); placePages(); dirty = true; }
  if (hangarMode) $('hangar-btn').setAttribute('aria-current', 'page'); else $('hangar-btn').removeAttribute('aria-current');
  if (on) CockpitMotion.glide($('session-list'), function () { CockpitSessions.renderList($('session-list'), hangarList, listOpts()); });
}
function listOpts() { return { current: shownSid(), asks: CockpitReply.questions(), demo: demo === true }; }
// Later on a question's card: until this session has a new question.
function cardLater(c) {
  var s = (hangarList || []).filter(function (x) { return x.id === c.sid; })[0], v = s && s.view;
  CockpitSessions.setLater(c.sid, v && /^(question|plan|permission)$/.test(v.state) ? v.since : c.t);
  endSheet('Set aside');
}
CockpitSessions.init({ visit: visit, ask: askInSheet, redrawClock: renderHangar, glide: CockpitMotion.glide, showList: function () { showTab('sessions'); }, answerLater: function () { $('live').textContent = 'Set aside until Claude asks something new'; } });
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
$('recap-btn').addEventListener('click', function () { CockpitReview.recapDialog(Core.recap(shareFrom(), curMission())); });

/* ---------- ALL SESSIONS: the shared clock (sessions.js) ---------- */
var hangarList = null;
function renderHangar() {
  if (!hangarList) return;
  var n = CockpitSessions.renderClock($('shared-clock'), hangarList, listOpts()), need = n.needs;
  $('status').className = 'stat s-status';
  $('status').textContent = [need && need + (need === 1 ? ' needs you' : ' need you'), n.working && n.working + ' working', n.stuck && n.stuck + ' stuck'].filter(Boolean).join(', ') || 'Nothing is running';
  document.title = need ? '(' + need + ') Needs you · Mission Cockpit' : 'Mission Cockpit';
  renderNotice();
}
setInterval(function () { if (hangarMode) renderHangar(); }, 1000);
// Switches the page between one session and all of them; what only a session has is emptied, not just covered.
function showHangar(on) {
  document.body.classList.toggle('hangar', on);
  ['cockpit', 'picker-cell'].forEach(function (id) { $(id).style.display = on || (demo === true && id === 'picker-cell') ? 'none' : ''; });
  $('menu-btn').hidden = on;
  if (!on) return;
  $('mission-name').textContent = $('bar-name').textContent = 'All sessions'; $('mission-name').title = '';
  put($('missions'), ''); put($('waiting-text'), ''); $('waiting').style.display = 'none';
  showBell(); setFavicon(null);
  renderHangar();
}
function hangar() {
  var src = new EventSource('/api/stream?k=' + key), on = openStream(src);
  src.onopen = function () { if (src === es) { setLink('ok', 'Live'); reach(true); askAgain(); } };
  on('replies', askAgain);
  src.onerror = function () { if (src !== es) return; setLink('warn pulse', 'Reconnecting…'); reach(false); checkKey(src); };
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
  $('hangar-btn').setAttribute('href', '?demo#/');
  $('demo').style.display = 'flex';
  $('replay').onclick = runDemo;
  runDemo(); drawList();
}
// The demo's own list: the session that plays, and three samples that are only rows. No stream, no request, no new address.
function demoList() {
  var m = st.missions[st.mission - 1], t = now();
  return [{ id: 'demo', label: m && m.label || st.meta.label || 'Demo session', project: st.meta.project, branch: st.meta.branch, last: st.meta.last || t, view: Core.sessionView(st, t, null) }].concat(CockpitDemo.sessions(t));
}
function demoGo(id) {
  if (id !== null && id !== 'demo') return demoSay('This is a sample session, so there is nothing more to open.');
  if (hangarMode === (id === null)) return;
  CockpitShare.dismiss(); clearPage(); visits = 2; // the demo itself was the first page
  hangarMode = id === null;
  showHangar(hangarMode); drawList(); placePages(); arrive(id, 'demo', !hangarMode); dirty = true;
  if (window.scrollTo) window.scrollTo(0, 0);
  $('live').textContent = 'Opened ' + (hangarMode ? 'all sessions' : 'the demo session');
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
  slotFor: replySlot, moveOn: moveOn, later: cardLater, empty: function () { if (asking()) sheet.close(); },
  sent: function (said) { endSheet(said === 'Sent to Claude' ? 'Answer sent' : said); },
  state: function () { return st; },
  states: function () { // ALL SESSIONS: the list's items say who is waiting, for what and in which project
    var all = {}, sid = shownSid();
    if (hangarMode) (hangarList || []).forEach(function (s) { all[s.id] = CockpitSessions.needsYou(s) ? s : Object.assign({}, s, { waiting: null }); }); else if (sid) all[sid] = st;
    return all;
  },
  sid: shownSid,
  pageKey: function () { return key; }
});

/* ---------- boot ---------- */
function boot() {
  if (/[?&]demo\b/.test(location.search) || !/^https?:$/.test(location.protocol)) return startDemo();
  key = pageKey();
  at = history.state && history.state.i || 0;
  history.replaceState({ i: at }, '', location.pathname + location.search + location.hash);
  if (key) hearTaps();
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
