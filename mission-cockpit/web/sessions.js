/*
 * Mission Cockpit — the session list (v1.14.0): groups, search, Later and the keys.
 * page.js calls init() once and renderList() with every list the server sends. Rows are DOM nodes kept by session
 * id, so a redraw never takes the focus or the text being searched for. Names and questions go in as textContent.
 * The first part is pure (Node tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.CockpitSessions = factory(root.CockpitCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var EARLIER = 30, LATER_KEY = 'cockpit-later';
  var NEEDS = { question: 1, plan: 1, permission: 1 }, WORKING = { working: 1, stuck: 1 };
  var GROUPS = [['needs', 'Needs you'], ['later', 'Later'], ['working', 'Working'], ['earlier', 'Earlier']];
  // Said before the line where the group's heading does not say it.
  var WORD = { stuck: 'Stuck', turn: 'Your turn', done: 'Done' };

  // ---- pure ----
  function viewOf(s) { return s.view || { state: 'turn', line: '', since: s.last }; }
  // later: session id -> the `since` of the question it was set aside at. A new question has a new one.
  function group(list, later) {
    var g = { needs: [], later: [], working: [], earlier: [] };
    list.forEach(function (s) {
      var v = viewOf(s), aside = later && Object.prototype.hasOwnProperty.call(later, s.id) && later[s.id] === v.since;
      g[NEEDS[v.state] ? (aside ? 'later' : 'needs') : WORKING[v.state] ? 'working' : 'earlier'].push(s);
    });
    function first(a, b) { return (viewOf(b).holds || 0) - (viewOf(a).holds || 0) || viewOf(a).since - viewOf(b).since; }
    function latest(a, b) { return (b.last || 0) - (a.last || 0); }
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
    try { localStorage.setItem(LATER_KEY, JSON.stringify(next)); } catch (e) { mem = next; }
    redraw();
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
  function href(id) { return '/s/' + encodeURIComponent(id); }

  function redraw() { if (last) renderList(last.el, last.list, last.opts); }
  // While the pointer is over the list or the keyboard is on a row, nothing in a group changes place, so a click
  // opens what it was aimed at. New rows go last.
  function held(el, ui) {
    var a = document.activeElement;
    return !ui.fresh && (ui.over || !!a && a !== ui.clicked && el.contains(a) && !!a.closest('.ses'));
  }
  function asDrawn(list, box) {
    var ids = [].map.call(box.children, function (e) { return e.getAttribute('data-id'); });
    function at(s) { var i = ids.indexOf(s.id); return i < 0 ? ids.length : i; }
    return list.sort(function (a, b) { return at(a) - at(b); });
  }

  function build(el) {
    var ui = { rows: Object.create(null), groups: {}, all: false, find: make('input', 'ses-find'), none: make('p', 'ses-none') };
    ui.find.setAttribute('type', 'search'); ui.find.setAttribute('placeholder', 'Find a session'); ui.find.setAttribute('aria-label', 'Find a session');
    ui.find.addEventListener('input', function () { ui.fresh = true; redraw(); });
    el.addEventListener('pointerenter', function () { ui.over = true; });
    // A click leaves the focus on its row: that alone does not hold the order.
    el.addEventListener('pointerleave', function () { ui.over = false; ui.clicked = document.activeElement; redraw(); });
    el.appendChild(ui.find);
    GROUPS.forEach(function (x) {
      var g = ui.groups[x[0]] = { root: make('section', 'ses-group'), n: make('span'), rows: make('div') }, h = make('h2', '', x[1] + ' ');
      g.root.setAttribute('data-group', x[0]);
      h.appendChild(g.n); g.root.appendChild(h); g.root.appendChild(g.rows); el.appendChild(g.root);
    });
    ui.more = button('btn', '', function () {
      ui.all = true; redraw();
      var next = ui.groups.earlier.rows.children[EARLIER]; // the button is gone: go on where it was
      if (next) next.querySelector('a').focus();
    });
    el.appendChild(ui.more); el.appendChild(ui.none);
    return ui;
  }
  function newRow(id) {
    var r = { el: make('div', 'ses'), a: make('a'), name: make('span', 'ses-name'), line: make('span', 'ses-line'), time: make('span', 'ses-time'), face: make('div', 'ses-face'), since: null };
    r.el.setAttribute('data-id', id); r.el.setAttribute('data-key', id); // data-key: motion.js glides by it
    r.a.setAttribute('href', href(id));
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
  function drawRow(r, s, groupName, current, now) {
    var v = viewOf(s), name = Core.visible(s.label || 'Untitled session'), word = WORD[v.state], line = Core.visible(String(v.line || '').replace(/\s+/g, ' ').trim());
    r.since = v.since;
    setAttr(r.el, 'class', 'ses is-' + v.state);
    setText(r.name, name);
    setText(r.line, !word || line === word ? line : line ? word + '. ' + line : word);
    setText(r.time, age(now - ((NEEDS[v.state] ? v.since : s.last) || now)));
    setAttr(r.a, 'title', [name, s.project && Core.visible(s.project), s.branch && Core.visible(s.branch)].filter(Boolean).join(', '));
    if (current) setAttr(r.a, 'aria-current', 'page'); else if (r.a.getAttribute('aria-current')) r.a.removeAttribute('aria-current');
    r.later.hidden = groupName !== 'needs';
    setAttr(r.later, 'aria-label', 'Later: ' + name);
    if (r.later.hidden) r.face.removeAttribute('data-swipe'); else setAttr(r.face, 'data-swipe', s.id);
    r.ask.hidden = r.later.hidden || v.state === 'permission'; // a permission is answered in the terminal
    setText(r.ask, v.state === 'plan' ? 'Review' : 'Answer'); setAttr(r.ask, 'aria-label', r.ask.textContent + ': ' + name);
  }
  // opts: { current: the open session's id, asks: session id -> its question, on a page that may show it }.
  function renderList(el, list, opts) {
    last = { el: el, list: list, opts: opts };
    var ui = el._ui || (el._ui = build(el)), asks = opts.asks || {}, text = ui.find.value.trim(), now = Date.now(), seen = Object.create(null), cut = 0;
    var focused = document.activeElement;
    var g = group(match(list.map(function (s) {
      return asks[s.id] && NEEDS[viewOf(s).state] ? Object.assign({}, s, { view: Object.assign({}, s.view, { line: asks[s.id] }) }) : s;
    }), text), readLater());
    if (!text && !ui.all) cut = g.earlier.splice(EARLIER).length;
    if (held(el, ui)) GROUPS.forEach(function (x) { asDrawn(g[x[0]], ui.groups[x[0]].rows); });
    ui.fresh = false;
    GROUPS.forEach(function (x) { g[x[0]].forEach(function (s) { seen[s.id] = 1; }); });
    Object.keys(ui.rows).forEach(function (id) { if (!seen[id]) { ui.rows[id].el.remove(); delete ui.rows[id]; } });
    GROUPS.forEach(function (x) {
      var to = ui.groups[x[0]], at = to.rows.firstChild;
      g[x[0]].forEach(function (s) {
        var r = ui.rows[s.id] || (ui.rows[s.id] = newRow(s.id));
        drawRow(r, s, x[0], s.id === opts.current, now);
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
  }

  // J and K follow the list as it is drawn; N looks through everything that needs you, also outside a search.
  function onKey(e) {
    var t = e.target, k = String(e.key || '').toLowerCase();
    if (!last || last.el.closest('[hidden]') || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (t && (t.isContentEditable || t.closest && t.closest('input,textarea,select'))) return;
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
      last.el._ui.find.focus(); return;
    }
    else if (k === '?') return showKeys();
    if (to) O.visit(to.getAttribute('href'));
  }
  function showKeys() { document.getElementById('keys').showModal(); }

  // visit(url): the page's own way to move, which asks before it leaves an unsent answer.
  // ask(id): called by a row's Answer button (below 1050 px).
  // answerLater(id): called after a row's Later button has set that session aside.
  function init(opts) {
    O = opts;
    document.addEventListener('keydown', onKey);
    document.getElementById('keys-btn').addEventListener('click', showKeys);
  }

  return { group: group, match: match, age: age, renderList: renderList, init: init, setLater: setLater };
});
