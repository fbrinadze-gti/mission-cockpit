/*
 * Mission Cockpit — the session list and the shared clock (v1.14.0): groups, search, Later, the keys and one lane per session.
 * page.js calls init() once, renderList() with every list the server sends, and renderClock() while All sessions is
 * open. Rows are DOM nodes kept by session id, so a redraw never takes the focus or the text being searched for. Names and questions go in as textContent.
 * The first part is pure (Node tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.CockpitSessions = factory(root.CockpitCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var EARLIER = 30, LATER_KEY = 'cockpit-later', LANE_MS = 6 * 3600e3, AHEAD_MS = 30 * 60e3;
  // The width of the list, from 1050 px up. index.html has ICONS, KEEP and the first width too.
  var ICONS = 64, SNAP = 160, MIN = 240, MAX = 480, KEEP = 700, STEP = 20, WIDTH_KEY = 'cockpit-list-width', NARROW_KEY = 'cockpit-list-narrow';
  var NEEDS = { question: 1, plan: 1, permission: 1 }, WORKING = { working: 1, stuck: 1 };
  var GROUPS = [['needs', 'Needs you'], ['later', 'Later'], ['working', 'Working'], ['earlier', 'Earlier']];
  // Said before the line where the group's heading does not say it.
  var WORD = { stuck: 'Stuck', turn: 'Your turn', done: 'Done' };

  // ---- pure ----
  function viewOf(s) { return s.view || { state: 'turn', line: '', since: s.last }; }
  function needsYou(s) { return !!NEEDS[viewOf(s).state]; }
  function latest(a, b) { return (b.last || 0) - (a.last || 0); }
  // later: session id -> the `since` of the question it was set aside at. A new question has a new one.
  function group(list, later) {
    var g = { needs: [], later: [], working: [], earlier: [] };
    list.forEach(function (s) {
      var v = viewOf(s), aside = later && Object.prototype.hasOwnProperty.call(later, s.id) && later[s.id] === v.since;
      g[NEEDS[v.state] ? (aside ? 'later' : 'needs') : WORKING[v.state] ? 'working' : 'earlier'].push(s);
    });
    function first(a, b) { return (viewOf(b).holds || 0) - (viewOf(a).holds || 0) || viewOf(a).since - viewOf(b).since; }
    g.needs.sort(first); g.later.sort(first); g.working.sort(latest); g.earlier.sort(latest);
    return g;
  }
  function match(list, text) {
    var words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(function (s) {
      var all = [s.label, s.project, s.branch, viewOf(s).line].filter(Boolean).join('\n').toLowerCase();
      return words.every(function (w) { return all.indexOf(w) >= 0; });
    });
  }
  function age(ms) {
    var m = Math.floor(ms / 60e3);
    return m < 1 ? 'Now' : m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h' : Math.floor(m / 1440) + ' d';
  }

  // The shared clock: a lane for every session that needs you or did something in the last 6 hours, the rest under
  // earlier. A lane: the session's bar from start to end, cut when it began before the axis does, and its forecast finish
  // or null, past when that is beyond the axis: like the start, at most 6 hours from now. Times in ms, so a day on which the clocks change is no special case.
  function clock(list, now, later) {
    var g = group(list, later), back = now - LANE_MS, from = now, to = now + AHEAD_MS;
    var rest = g.working.concat(g.earlier).sort(latest), recent = rest.filter(function (s) { return (s.last || 0) >= back; });
    var lanes = g.needs.concat(g.later, recent).map(function (s) {
      var v = viewOf(s), end = Math.min(s.last || now, now), start = Math.min(v.start || end, end);
      // Nobody works on a session while it is your turn: its forecast only moves along with the clock.
      var finish = v.state !== 'turn' && v.finish > now ? v.finish : null;
      from = Math.min(from, Math.max(start, back)); to = Math.max(to, Math.min(finish || 0, now + LANE_MS));
      return { id: s.id, s: s, start: start, end: end, finish: finish };
    });
    lanes.forEach(function (l) { l.past = l.finish > to; l.cut = l.start < from; l.start = Math.max(l.start, from); l.end = Math.max(l.end, from); });
    return { from: from, to: to, lanes: lanes, earlier: rest.filter(function (s) { return recent.indexOf(s) < 0; }) };
  }
  // Where the list's edge is dragged to: under SNAP it is icons only. x: px from the left, win: the window's width.
  function listWidth(x, win) {
    return x < SNAP ? { narrow: true, width: null } : { narrow: false, width: Math.round(Math.max(MIN, Math.min(MAX, win - KEEP, x))) };
  }
  // "2:50 PM", with the day in front when it is not today.
  function clockTime(t, now) {
    var o = { hour: 'numeric', minute: '2-digit' };
    if (new Date(t).toDateString() !== new Date(now).toDateString()) o.weekday = 'short';
    return new Intl.DateTimeFormat([], o).format(t);
  }

  // ---- Later: in this browser only ----
  var mem = null; // where nothing can be stored it lasts until the page closes
  function readLater() {
    if (mem) return mem;
    try { var m = JSON.parse(localStorage.getItem(LATER_KEY)); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; }
  }
  // Sets a session aside at the question it has now; the Later button and a swipe share it.
  function setLater(id, since) {
    var was = readLater(), next = {};
    if (last) last.list.forEach(function (s) { if (Object.prototype.hasOwnProperty.call(was, s.id)) next[s.id] = was[s.id]; }); // forgets sessions that are gone
    else Object.assign(next, was);
    next[id] = since;
    if (last && last.opts.demo) mem = next; // the demo's sessions never push out your own
    else try { localStorage.setItem(LATER_KEY, JSON.stringify(next)); } catch (e) { mem = next; }
    if (last && O.glide) O.glide(last.el, redraw); else redraw();
  }

  // ---- page ----
  var O = {}, last = null; // what init() got; what was drawn last: {el, list, opts}
  function make(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function setText(e, s) { if (e.textContent !== s) e.textContent = s; }
  function setAttr(e, k, v) { if (e.getAttribute(k) !== v) e.setAttribute(k, v); }
  function button(cls, text, fn) { var b = make('button', cls, text); b.setAttribute('type', 'button'); b.addEventListener('click', fn); return b; }
  // The demo has no page per session: a new tab gets the demo itself, also where there is no server.
  function href(id, demo) { return (demo ? '?demo#' : '') + '/s/' + encodeURIComponent(id); }
  // On a page that may show it, a session's line is the question itself.
  function withAsks(list, asks) {
    return list.map(function (s) { return asks && asks[s.id] && viewOf(s).state === 'question' ? Object.assign({}, s, { view: Object.assign({}, s.view, { line: asks[s.id] }) }) : s; });
  }
  function nameOf(s) { return Core.visible(s.label || 'Untitled session'); }
  function lineOf(s) { return Core.visible(String(viewOf(s).line || '').replace(/\s+/g, ' ').trim()); }

  function redraw() { if (last) renderList(last.el, last.list, last.opts); }
  // While the pointer is over the list or the keyboard is on a row, nothing in a group changes place, so a click
  // opens what it was aimed at. New rows go last.
  function held(el, ui) {
    var a = document.activeElement;
    return !ui.fresh && (ui.over || !!a && a !== ui.clicked && el.contains(a) && !!a.closest('.ses,.clk'));
  }
  function asDrawn(list, box) {
    var ids = [].map.call(box.children, function (e) { return e.getAttribute('data-id'); });
    function at(s) { var i = ids.indexOf(s.id); return i < 0 ? ids.length : i; }
    return list.sort(function (a, b) { return at(a) - at(b); });
  }

  function build(el) {
    var ui = { rows: Object.create(null), groups: {}, all: false, find: make('input', 'ses-find'), none: make('p', 'ses-none'), look: button('btn ses-look', '', search) };
    ui.look.appendChild(make('span', '', 'Find a session')); ui.look.title = 'Find a session';
    ui.find.setAttribute('type', 'search'); ui.find.setAttribute('placeholder', 'Find a session'); ui.find.setAttribute('aria-label', 'Find a session');
    ui.find.addEventListener('input', function () { ui.fresh = true; redraw(); });
    el.addEventListener('pointerenter', function () { ui.over = true; });
    // A click leaves the focus on its row: that alone does not hold the order.
    el.addEventListener('pointerleave', function () { ui.over = false; ui.clicked = document.activeElement; hideCard(); redraw(); });
    // Icons only: what the pointer or the keyboard is on is told in a card.
    ['pointerover', 'focusin'].forEach(function (k) { el.addEventListener(k, function (e) {
      var row = icons && e.target.closest('.ses');
      if (row) showCard(row.getAttribute('data-id')); else hideCard();
    }); });
    ['focusout', 'click'].forEach(function (k) { el.addEventListener(k, hideCard); });
    el.appendChild(ui.look); el.appendChild(ui.find);
    GROUPS.forEach(function (x) {
      var g = ui.groups[x[0]] = { root: make('section', 'ses-group'), n: make('span'), rows: make('div') }, h = make('h2', '', x[1] + ' ');
      g.root.setAttribute('data-group', x[0]);
      h.appendChild(g.n); g.root.appendChild(h); g.root.appendChild(g.rows); el.appendChild(g.root);
    });
    ui.more = button('btn ses-more', '', function () {
      ui.all = true; redraw();
      var next = ui.groups.earlier.rows.children[EARLIER]; // the button is gone: go on where it was
      if (next) next.querySelector('a').focus();
    });
    el.appendChild(ui.more); el.appendChild(ui.none);
    return ui;
  }
  function newRow(id, demo) {
    var r = { el: make('div', 'ses'), a: make('a'), name: make('span', 'ses-name'), line: make('span', 'ses-line'), time: make('span', 'ses-time'), face: make('div', 'ses-face'), since: null };
    r.el.setAttribute('data-id', id); r.el.setAttribute('data-key', id); // data-key: motion.js glides by it
    r.a.setAttribute('href', href(id, demo));
    [r.name, r.line].forEach(function (x) { r.a.appendChild(x); });
    r.later = button('btn ses-later', 'Later', function () {
      setLater(id, r.since);
      r.a.focus(); // the button has gone
      if (O.answerLater) O.answerLater(id);
    });
    r.later.setAttribute('data-later', id); // under the face of the row, for a swipe (motion.js)
    // On a phone: opens the question in a sheet over the list.
    r.ask = button('btn ses-ask', 'Answer', function () { if (O.ask) O.ask(id); });
    var go = make('span', 'ses-go'); go.setAttribute('aria-hidden', 'true');
    [r.a, r.time, r.ask, go].forEach(function (x) { r.face.appendChild(x); });
    r.el.appendChild(r.face); r.el.appendChild(r.later);
    return r;
  }
  function drawRow(r, s, groupName, current, now, asked) {
    var v = viewOf(s), name = nameOf(s), word = WORD[v.state], line = lineOf(s);
    r.since = v.since;
    setAttr(r.el, 'class', 'ses is-' + v.state);
    setText(r.name, name);
    setText(r.line, !word || line === word ? line : line ? word + '. ' + line : word);
    setText(r.time, age(now - ((NEEDS[v.state] ? v.since : s.last) || now)));
    r.where = [s.project, s.branch].filter(Boolean).map(Core.visible).join(', ');
    if (icons) r.a.removeAttribute('title'); else setAttr(r.a, 'title', [name, r.where].filter(Boolean).join(', '));
    if (current) setAttr(r.a, 'aria-current', 'page'); else if (r.a.getAttribute('aria-current')) r.a.removeAttribute('aria-current');
    r.later.hidden = groupName !== 'needs';
    setAttr(r.later, 'aria-label', 'Later: ' + name);
    if (r.later.hidden) r.face.removeAttribute('data-swipe'); else setAttr(r.face, 'data-swipe', s.id);
    r.ask.hidden = r.later.hidden || (v.state === 'permission' && asked === undefined); // a permission is answered in the terminal, a question under it here
    setText(r.ask, v.state === 'plan' || (v.state === 'permission' && !asked) ? 'Review' : 'Answer'); setAttr(r.ask, 'aria-label', r.ask.textContent + ': ' + name);
  }
  // opts: { current: the open session's id, asks: session id -> its question, on a page that may show it, demo }.
  function renderList(el, list, opts) {
    last = { el: el, list: list, opts: opts };
    var ui = el._ui || (el._ui = build(el)), text = ui.find.value.trim(), now = Date.now(), seen = Object.create(null), cut = 0;
    var focused = document.activeElement, had = carded;
    var g = group(match(withAsks(list, opts.asks), text), readLater());
    if (!text && !ui.all) cut = g.earlier.splice(EARLIER).length;
    if (held(el, ui)) GROUPS.forEach(function (x) { asDrawn(g[x[0]], ui.groups[x[0]].rows); });
    ui.fresh = false;
    GROUPS.forEach(function (x) { g[x[0]].forEach(function (s) { seen[s.id] = 1; }); });
    Object.keys(ui.rows).forEach(function (id) { if (!seen[id]) { ui.rows[id].el.remove(); delete ui.rows[id]; } });
    GROUPS.forEach(function (x) {
      var to = ui.groups[x[0]], at = to.rows.firstChild;
      g[x[0]].forEach(function (s) {
        var r = ui.rows[s.id] || (ui.rows[s.id] = newRow(s.id, opts.demo));
        drawRow(r, s, x[0], s.id === opts.current, now, opts.asks && opts.asks[s.id]);
        if (r.el === at) at = at.nextSibling; else to.rows.insertBefore(r.el, at);
      });
      setText(to.n, String(g[x[0]].length + (x[0] === 'earlier' ? cut : 0)));
      to.root.hidden = !g[x[0]].length;
    });
    ui.more.hidden = !cut; setText(ui.more, 'Show all, ' + cut + ' more');
    var any = Object.keys(seen).length;
    ui.none.hidden = !!any; setText(ui.none, any ? '' : text ? 'No session matches.' : 'No sessions yet.');
    // Moving a row takes the focus out of it.
    if (focused && focused !== document.activeElement && el.contains(focused)) focused.focus({ preventScroll: true });
    if (had && ui.rows[had]) showCard(had); else hideCard(); // giving the focus back is no reason to show one
  }

  // ---- the card of one icon ----
  var icons = false, carded = null; // is the list icons only, on this page now; the session whose card shows
  function showCard(id) {
    var r = last.el._ui.rows[id], esc = Core.esc;
    if (!r) return hideCard();
    carded = O.tip(r.el, '<div class="t1">' + esc(r.name.textContent) + '</div>' + (r.line.textContent ? '<div>' + esc(r.line.textContent) + '</div>' : '') +
      '<div class="t2">' + esc([r.where, r.time.textContent].filter(Boolean).join(', ')) + '</div>') ? id : null;
  }
  function hideCard() { if (carded) { carded = null; O.hideTip(); } }
  function search() {
    if (icons) setNarrow(false);
    last.el._ui.find.focus();
  }

  // ---- the shared clock ----
  function buildClock(el) {
    var ui = { rows: Object.create(null), all: false, axis: make('div', 'clk-axis'), lanes: make('div', 'clk-lanes'), none: make('p', 'clk-none'), old: make('section', 'clk-old'), n: make('span'), oldRows: make('div', 'clk-rows') };
    ['from', 'now', 'to'].forEach(function (k) { ui[k] = make('span'); var cell = make('div'); cell.appendChild(ui[k]); ui.axis.appendChild(cell); });
    var h = make('h2', '', 'Earlier ');
    ui.more = button('btn', '', function () {
      ui.all = true; O.redrawClock();
      if (ui.oldRows.children[EARLIER]) ui.oldRows.children[EARLIER].focus();
    });
    h.appendChild(ui.n); [h, ui.oldRows, ui.more].forEach(function (x) { ui.old.appendChild(x); });
    [ui.axis, ui.lanes, ui.none, ui.old].forEach(function (x) { el.appendChild(x); });
    el.addEventListener('pointerenter', function () { ui.over = true; });
    el.addEventListener('pointerleave', function () { ui.over = false; ui.clicked = document.activeElement; });
    return ui;
  }
  function newLane(id, demo) {
    var r = { el: make('a'), name: make('span', 'clk-name'), word: make('span', 'clk-word'), line: make('span'), time: make('span', 'clk-time'), track: make('span', 'clk-track'), bar: make('i'), plan: make('u'), now: make('em') };
    var text = make('span', 'clk-text'), second = make('span', 'clk-line');
    r.el.setAttribute('data-id', id); r.el.setAttribute('href', href(id, demo));
    r.track.setAttribute('aria-hidden', 'true');
    second.appendChild(r.word); second.appendChild(r.line);
    text.appendChild(r.name); text.appendChild(second);
    [r.bar, r.plan, r.now].forEach(function (x) { r.track.appendChild(x); });
    [text, r.track, r.time].forEach(function (x) { r.el.appendChild(x); });
    return r;
  }
  // lane: its place on the axis, or null for a plain row under Earlier.
  function drawLane(r, s, lane, pct, now, to) {
    var v = viewOf(s), word = needsYou(s) ? 'Needs you' : WORD[v.state] || 'Working', line = lineOf(s), end = Math.min(s.last || now, now), said = [nameOf(s) + ', ' + word];
    if (line === word) line = '';
    if (line) said.push(line);
    said.push('From ' + clockTime(Math.min(v.start || end, end), now) + ' to ' + clockTime(end, now) + (lane && lane.finish ? ', expected finish about ' + clockTime(lane.finish, now) : ''));
    setAttr(r.el, 'class', 'clk is-' + v.state + (lane && lane.cut ? ' cut' : '') + (lane && lane.past ? ' past' : ''));
    setAttr(r.el, 'aria-label', said.join('. ')); setAttr(r.el, 'title', said.join('. '));
    setText(r.name, nameOf(s)); setText(r.word, word); setText(r.line, line && '. ' + line);
    r.track.hidden = !lane; r.time.hidden = !!lane;
    if (!lane) return setText(r.time, age(now - (s.last || now)));
    function place(e, a, b) { setStyle(e, 'left', pct(a) + '%'); if (b) setStyle(e, 'width', Math.round((pct(b) - pct(a)) * 100) / 100 + '%'); }
    place(r.bar, lane.start, lane.end); place(r.now, now);
    r.plan.hidden = !lane.finish;
    if (lane.finish) place(r.plan, lane.end, Math.min(lane.finish, to));
  }
  function setStyle(e, k, v) { if (e.style[k] !== v) e.style[k] = v; }
  // Draws All sessions. opts as for renderList. Returns how many sessions need you, are working and are stuck.
  function renderClock(el, list, opts) {
    var ui = el._ui || (el._ui = buildClock(el)), now = Date.now(), later = readLater(), focused = document.activeElement;
    var all = withAsks(list, opts.asks), g = group(all, later), c = clock(all, now, later), first = g.needs.length + g.later.length, seen = Object.create(null);
    function pct(t) { return Math.round((t - c.from) / (c.to - c.from) * 1e4) / 100; }
    var top = c.lanes.slice(0, first), rest = c.lanes.slice(first), cut = ui.all ? 0 : c.earlier.splice(EARLIER).length;
    if (held(el, ui)) { asDrawn(top, ui.lanes); asDrawn(rest, ui.lanes); asDrawn(c.earlier, ui.oldRows); }
    function fill(box, items) {
      var at = box.firstChild;
      items.forEach(function (x) {
        var r = ui.rows[x.id] || (ui.rows[x.id] = newLane(x.id, opts.demo));
        seen[x.id] = 1;
        drawLane(r, x.s || x, x.s ? x : null, pct, now, c.to);
        if (r.el === at) at = at.nextSibling; else box.insertBefore(r.el, at);
      });
    }
    fill(ui.lanes, top.concat(rest)); fill(ui.oldRows, c.earlier);
    Object.keys(ui.rows).forEach(function (id) { if (!seen[id]) { ui.rows[id].el.remove(); delete ui.rows[id]; } });
    setText(ui.from, clockTime(c.from, now)); setText(ui.now, 'Now, ' + clockTime(now, now)); setText(ui.to, clockTime(c.to, now));
    // "Now" sits where the line in the lanes is; the other two take what is left, and give way where they do not fit.
    setStyle(ui.axis, 'gridTemplateColumns', 'minmax(0,' + pct(now) + 'fr) auto minmax(0,' + (100 - pct(now)) + 'fr)');
    ui.axis.hidden = ui.lanes.hidden = !c.lanes.length; ui.none.hidden = !!c.lanes.length;
    setText(ui.none, list.length ? 'Nothing has happened in the last 6 hours.' : 'No sessions yet. Start Claude Code in a project and it appears here.');
    ui.old.hidden = !c.earlier.length; setText(ui.n, String(c.earlier.length + cut));
    ui.more.hidden = !cut; setText(ui.more, 'Show all, ' + cut + ' more');
    if (focused && focused !== document.activeElement && el.contains(focused)) focused.focus({ preventScroll: true }); // moved with its lane
    var stuck = g.working.filter(function (s) { return viewOf(s).state === 'stuck'; }).length;
    return { needs: g.needs.length, working: g.working.length - stuck, stuck: stuck };
  }

  // ---- the edge: how wide the list is, or icons only; kept in this browser ----
  var size = { width: 320, narrow: false };
  function save(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } // no storage: it lasts until the page closes
  function readSize() {
    try {
      var w = Number(localStorage.getItem(WIDTH_KEY));
      if (w >= MIN && w <= MAX) size.width = w;
      size.narrow = localStorage.getItem(NARROW_KEY) === '1';
    } catch (e) {}
  }
  function room() { return document.documentElement.clientWidth; } // without the scrollbar
  function shownWidth() { return size.narrow ? ICONS : listWidth(size.width, room()).width; }
  function drawSize() {
    var e = document.getElementById('list-edge'), w = shownWidth();
    document.body.style.setProperty('--list-w', size.width + 'px');
    document.body.classList.toggle('narrow-list', size.narrow);
    setAttr(e, 'aria-valuenow', String(w)); setAttr(e, 'aria-valuemax', String(listWidth(MAX, room()).width));
    setAttr(e, 'aria-valuetext', size.narrow ? 'Icons' : w + ' pixels');
    if (icons !== (size.narrow && !onPhone())) {
      icons = !icons; hideCard();
      ['hangar-btn', 'keys-btn'].forEach(function (id) { var b = document.getElementById(id); if (icons) b.title = b.textContent; else b.removeAttribute('title'); });
      if (last) {
        var ui = last.el._ui, a = document.activeElement, lost = icons && a && last.el.contains(a) && a.closest('.ses-find,.ses-later,.ses-more');
        if (lost) (a.closest('.ses') ? a.closest('.ses').querySelector('a') : ui.look).focus(); // the strip has no place for it
        if (icons && ui.find.value) { ui.find.value = ''; ui.fresh = true; } // or it would hide sessions with nothing to show for it
        redraw();
      }
    }
    if (O.resized) O.resized();
  }
  function onPhone() { return matchMedia('(max-width:1049px)').matches; } // one page at a time: no edge, no icons
  function setNarrow(on) { size.narrow = on; save(NARROW_KEY, on ? '1' : '0'); drawSize(); }
  function setWidth(px) { size.width = px; save(WIDTH_KEY, String(px)); setNarrow(false); }
  function initEdge() {
    var e = document.getElementById('list-edge'), from = null; // while dragged: where the pointer and the edge began, and the width to come back to
    e.addEventListener('mousedown', function (ev) { ev.preventDefault(); }); // the focus stays in a half-typed answer
    e.addEventListener('pointerdown', function (ev) {
      if (ev.button) return;
      from = { x: ev.clientX, edge: shownWidth(), width: size.width };
      e.setPointerCapture(ev.pointerId); e.classList.add('on');
    });
    e.addEventListener('pointermove', function (ev) {
      if (!from || ev.clientX === from.x) return;
      var to = listWidth(from.edge + ev.clientX - from.x, room());
      if (!to.narrow) setWidth(to.width);
      else if (!size.narrow) { setWidth(from.width); setNarrow(true); }
    });
    ['pointerup', 'pointercancel'].forEach(function (k) { e.addEventListener(k, function () { from = null; e.classList.remove('on'); }); });
    e.addEventListener('dblclick', function () { setNarrow(!size.narrow); });
    e.addEventListener('keydown', function (ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      var w = shownWidth();
      if (ev.key === 'Enter') setNarrow(!size.narrow);
      else if (ev.key === 'ArrowRight') setWidth(size.narrow ? MIN : listWidth(w + STEP, room()).width);
      else if (ev.key === 'ArrowLeft') { if (w > MIN) setWidth(Math.max(MIN, w - STEP)); else if (!size.narrow) setNarrow(true); }
      else return;
      ev.preventDefault();
    });
    window.addEventListener('resize', drawSize);
    readSize(); drawSize();
  }

  // J and K follow the list as it is drawn; N looks through everything that needs you, also outside a search.
  function onKey(e) {
    var t = e.target, k = String(e.key || '').toLowerCase();
    if (k === 'escape') hideCard();
    if (!last || last.el.closest('[hidden]') || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (t && (t.isContentEditable || t.closest && t.closest('input,textarea,select') && !/^(radio|checkbox)$/.test(t.type))) return;
    if (document.querySelector('dialog[open]') || window.CockpitMotion.sheetOpen()) return;
    var links = last.el.querySelectorAll('.ses a'), at = [].findIndex.call(links, function (a) { return a.getAttribute('aria-current'); }), to;
    if (k === 'j') to = links[at + 1];
    else if (k === 'k') to = links[at - 1];
    else if (k === 'n') {
      var ids = group(last.list, readLater()).needs.map(function (s) { return s.id; });
      to = ids[(ids.indexOf(last.opts.current) + 1) % ids.length];
      if (to != null && to !== last.opts.current) O.visit(href(to));
      return;
    }
    else if (k === 'a') return O.visit('/');
    else if (k === '/') {
      e.preventDefault();
      if (last.el.closest('[inert]')) O.visit('/'); // a narrow page shows the list only there
      if (O.showList) O.showList(); // and on its own tab
      search(); return;
    }
    else if (k === 'b') { if (!onPhone()) setNarrow(!size.narrow); return; }
    else if (k === '?') return showKeys();
    if (to) O.visit(to.getAttribute('href'));
  }
  function showKeys() { document.getElementById('keys').showModal(); }

  // visit(url): the page's own way to move, which asks before it leaves an unsent answer.
  // ask(id): called by a row's Answer button (below 1050 px).
  // redrawClock(): draws All sessions again.
  // tip(el, html), hideTip(): the page's card, beside el. tip says whether it showed: not over one that is pinned.
  // resized(): called when the list got another width.
  // answerLater(id): called after a row's Later button has set that session aside.
  function init(opts) {
    O = opts;
    document.addEventListener('keydown', onKey);
    initEdge();
    document.getElementById('keys-btn').addEventListener('click', showKeys);
  }

  return { group: group, match: match, age: age, clock: clock, listWidth: listWidth, clockTime: clockTime, needsYou: needsYou, renderList: renderList, renderClock: renderClock, init: init, setLater: setLater };
});
