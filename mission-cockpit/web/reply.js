/*
 * Mission Cockpit — answering Claude from the page (v1.13.0): pairing, question cards, plan review, notes.
 * page.js calls init() once, refresh() on load and on every `event: replies`, and noteButton() per task row.
 * Cards are DOM nodes made once and then updated, so a redraw never takes focus or typed text. Text from
 * Claude goes in as textContent; only CockpitPlan.render's output is ever HTML. The first part is pure (Node tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'), require('./plan.js'));
  else root.CockpitReply = factory(root.CockpitCore, root.CockpitPlan);
})(typeof self !== 'undefined' ? self : this, function (Core, Plan) {
  'use strict';

  var MAX_REPLY = 4000, MAX_NOTE = 2000, MAX_QUOTE = 300; // the first two are the server's limits (replies.js)

  // ---- pure ----
  var heldUp = Core.heldUp, taskOf = Core.taskOf, asks = Core.asks;
  // The card holding up most tasks first, then the oldest.
  function rank(cards, states) {
    return cards.map(function (c) { var st = (states || {})[c.sid]; return { c: c, n: heldUp(st, taskOf(c, st)) }; })
      .sort(function (a, b) { return b.n - a.n || a.c.t - b.c.t; }).map(function (x) { return x.c; });
  }
  // sel: one {options: [index], other: bool, text} per question. Text counts only while "Something else" is picked.
  function toPicks(sel) {
    return sel.map(function (s) { return { options: s.options.slice(), text: s.other ? s.text : '' }; });
  }
  // Why the answer can't be sent yet, or ''.
  function problem(sel) {
    var picks = toPicks(sel), over = 0;
    picks.forEach(function (p) { over = Math.max(over, p.text.length - MAX_REPLY); });
    if (over) return 'Your text is ' + over + ' characters too long.';
    if (picks.every(function (p) { return p.options.length || p.text.trim(); })) return '';
    return sel.length > 1 ? 'Answer every question to send.' : 'Pick an answer to send.';
  }
  // Comments as one message, each under the part of the plan it quotes.
  function joinComments(list) {
    return list.filter(function (c) { return c.text.trim(); }).map(function (c) {
      return (c.quote ? c.quote.split('\n').map(function (l) { return '> ' + l; }).join('\n') + '\n\n' : '') + c.text.trim();
    }).join('\n\n');
  }
  function quoteOf(text) {
    var s = String(text || '').trim().replace(/\n\s*\n/g, '\n');
    return s.length > MAX_QUOTE ? s.slice(0, MAX_QUOTE - 1) + '\u2026' : s;
  }
  // A selected part of the plan in the plan's own characters: marks turned back, printed addresses left out.
  function original(node) {
    if (node.nodeType === 3) return node.data;
    var raw = node.getAttribute && node.getAttribute('data-raw');
    if (raw) return String.fromCodePoint(parseInt(raw, 16));
    if (node.getAttribute && node.getAttribute('class') === 'rp-addr') return '';
    var text = [].map.call(node.childNodes, original).join('');
    return /^(P|LI|[UO]L|H[1-6]|PRE|BLOCKQUOTE|TABLE|TR|DIV|INS|DEL)$/.test(node.nodeName) ? '\n' + text + '\n' : /^T[HD]$/.test(node.nodeName) ? text + '\t' : text;
  }
  function selected(s) {
    var part = s.rangeCount ? s.getRangeAt(0).cloneContents() : null;
    return part && part.querySelector('.rv-hidden,.rp-addr') ? original(part) : s.toString();
  }
  // A diff with long unchanged runs folded: {op: 'skip', n} stands for n lines.
  function hunks(diff, around) {
    var keep = [], out = [], skipped = 0;
    diff.forEach(function (d, i) {
      if (d.op !== 'same') for (var j = Math.max(0, i - around); j <= Math.min(diff.length - 1, i + around); j++) keep[j] = 1;
    });
    function flush() { if (skipped) out.push({ op: 'skip', n: skipped }); skipped = 0; }
    diff.forEach(function (d, i) { if (keep[i]) { flush(); out.push(d); } else skipped++; });
    flush();
    return out;
  }
  // What to type for a code: in Claude Code, and in a terminal (cli is the running plugin's own path).
  // Double quotes suit every shell, but bash and PowerShell expand $ and ` inside them: then single ones,
  // where a ' is doubled for PowerShell (a Windows path) and stepped out of for sh.
  function commands(code, cli) {
    var q = !/[$`!"]/.test(cli) ? '"' + cli + '"' : "'" + cli.replace(/'/g, /^[a-z]:\\|^\\\\/i.test(cli) ? "''" : "'\\''") + "'";
    return { claude: '/cockpit pair ' + code, terminal: cli ? 'node ' + q + ' pair ' + code : null };
  }
  function countdown(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + Core.pad(s % 60); }

  // ---- page ----
  var GONE = 'Already answered', MAYBE = 'Already answered. Your first try may have gone through.';
  var NO_NOTES = 'Notes can\'t reach this session yet. They work in Claude Code in a terminal, from the end of Claude\'s current turn after pairing.';
  var NOTE_WORD = { queued: 'Queued', sent: 'Sent', picked: 'Picked up' };
  var SEND_KEY = 'cockpit-send', CODE_MS = 2 * 60e3, SAY_MS = 10e3, RETRY_MS = 5e3;
  var ARM_MS = 1000; // longer than any double click or double tap
  var askedFor = null; // the session showFor() brought forward: in its sheet another one is named
  var O = null, box, where, holder, nav, count, status, pairUi;
  var paired = null;          // null until the first /api/replies answer
  var live = { cards: [], notes: {} };
  var views = Object.create(null), settled = Object.create(null); // by card id; settled: answered here
  var noteViews = Object.create(null);
  var cur = null, place = null, asking = null, waitingN = 0; // the shown card, the task the box sits under, the locked prompt it is for, how many cards wait
  var seenAt = '', armAt = 0;              // clicks before this were aimed at something that is gone
  var pressed = Infinity, pressTimer = 0, away = false; // when the press now under way began; the window has lost the focus
  var pair = null, demoOn = false, seq = 0, lostNote = false, retryAt = 0, sayUntil = 0, uid = 0, memKey = null;

  function h(tag, cls, kids) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (typeof kids === 'string') {
      if (Core.visible(kids, true) === kids) el.textContent = kids;
      else el.innerHTML = Core.marked(kids); // escaped, with hidden characters spelled out
    }
    else (kids || []).forEach(function (k) { if (k) el.appendChild(k); });
    return el;
  }
  // A button acts only on what the user was looking at: not in the first second after the controls under the pointer
  // changed, when it looks and says so, nor as the second half of a double click. free: harmless, so it always acts;
  // 'once' is harmless too, but for a double click.
  function now() { return performance.now(); } // not the clock on the wall: that one can be set back
  function arm() { armAt = now() + ARM_MS; showArmed(true); setTimeout(function () { if (now() >= armAt) showArmed(false); }, ARM_MS + 20); }
  // The one place that knows of every way the card on screen can come under a pointer: it asks where its buttons are,
  // on every frame and before every click. Another place than before, or in sight again, and they wait. By offsets, so
  // scrolling and movement do not count; what the user types or picks here may move them (see init).
  function spot() {
    var v = views[cur], el = v && (v.closed ? v.after : v.main), x = 0, y = 0;
    if (!el || el.offsetParent === null) return '';
    for (; el; el = el.offsetParent) { x += el.offsetLeft || 0; y += el.offsetTop || 0; }
    return x + ' ' + y;
  }
  function watch() { var at = spot(); if (at !== seenAt) { seenAt = at; if (at) arm(); } }
  // What counts is when the finger or key went down, not when it came up. A click without a press, from a screen reader
  // or a script, counts from the click itself, so a press must not be remembered once it is over.
  function press() { clearTimeout(pressTimer); pressed = now(); }
  function released(ms) { clearTimeout(pressTimer); pressTimer = setTimeout(function () { pressed = Infinity; }, ms); }
  function watchPresses() {
    function on(type, fn) { document.addEventListener(type, fn, true); }
    function clicks(e) { return e.key === 'Enter' || e.key === ' '; }
    on('pointerdown', function (e) { if (!e.button && e.isPrimary !== false) press(); });
    on('pointerup', function () { released(500); }); // on a touch screen the click comes a moment later
    on('pointercancel', function () { released(0); });
    // Held down: Space clicks when let go, so its first press stands; Enter clicks each time, and those are nobody's.
    on('keydown', function (e) { if (clicks(e)) { if (!e.repeat) press(); else if (pressed === Infinity) pressed = 0; } });
    on('keyup', function (e) { if (clicks(e)) released(0); });
    // A click elsewhere may take away what lay over the card. Notes are cards too.
    on('click', function (e) { released(0); if (!(e.target.closest && e.target.closest('.rp'))) arm(); });
    window.addEventListener('blur', function () { away = true; released(0); });
    window.addEventListener('focus', function () { if (away) arm(); away = false; }); // the click that brings it to the front
    away = !document.hasFocus();
  }
  function showArmed(on) {
    box.className = on ? 'rp rp-wait' : 'rp';
    each(views, function (v) { if (on) v.main.setAttribute('aria-disabled', 'true'); else v.main.removeAttribute('aria-disabled'); });
  }
  function button(text, cls, fn, free) {
    var b = h('button', 'rp-btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', function (e) {
      if (free !== true && e.detail > 1) return;
      if (!free) { watch(); if (Math.min(now(), pressed) < armAt) return; }
      if (sayUntil === Infinity) status.textContent = ''; // "Not sent" lasts until the next action
      fn();
    });
    return b;
  }
  function field(label, hidden) {
    var id = 'rp-' + ++uid, l = h('label', hidden ? 'rp-sr' : 'rp-lbl', label), t = h('textarea', 'rp-text');
    l.setAttribute('for', id); t.id = id; t.rows = 3;
    return { label: l, input: t };
  }
  function setText(el, s) { s = Core.visible(s, true); if (el.textContent !== s) el.textContent = s; }
  function setHidden(el, on) { if (el.hidden !== on) el.hidden = on; }
  function focusIn(el) { return !!document.activeElement && el.contains(document.activeElement); }
  // The one status region. quiet: for screen readers only, when the same words already show elsewhere.
  function say(text, quiet) {
    status.textContent = text;
    status.className = 'rp-status' + (quiet ? ' rp-sr' : '');
    sayUntil = now() + SAY_MS;
  }
  function sayFailed(text, quiet) { say(text, quiet); sayUntil = Infinity; }

  // The only reader of the sending key. Header only: the key never goes in a URL. Never rejects: status 0 is "no answer".
  function sendCall(path, body) {
    var k = memKey;
    try { k = localStorage.getItem(SEND_KEY) || k; } catch (e) {}
    if (!k) return Promise.resolve({ status: 403, body: null });
    var o = { headers: { 'x-cockpit-send': k } };
    if (body) { o.method = 'POST'; o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) o.signal = AbortSignal.timeout(15e3);
    return fetch(path, o).then(function (r) {
      if (r.status === 403) {
        memKey = null;
        try { if (localStorage.getItem(SEND_KEY) === k) localStorage.removeItem(SEND_KEY); } catch (e) {}
      }
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).catch(function () { return { status: 0, body: null }; });
  }
  function unpair() { paired = false; live = { cards: [], notes: {} }; }

  function refresh() {
    if (demoOn || !O) return Promise.resolve();
    var n = ++seq;
    return sendCall('/api/replies').then(function (r) {
      if (n !== seq || demoOn) return; // a newer call is on its way
      retryAt = 0;
      if (r.status === 200) {
        if (pair && !pair.over) say('Answering is on for this page'); // another tab got there first
        paired = true; lostNote = false; pair = null; live = r.body;
      }
      else if (r.status === 403) unpair();
      else retryAt = now() + RETRY_MS;
      sync();
    });
  }

  function stateFor(sid) { return (O.states() || {})[sid] || (sid == null || sid === O.sid() ? O.state() : null); }
  function each(map, fn) { Object.keys(map).forEach(function (k) { fn(map[k]); }); }
  function ordered() {
    var cards = [], states = {};
    each(views, function (v) { if (!here(v)) return; cards.push(v.card); states[v.card.sid] = stateFor(v.card.sid); });
    return rank(cards, states).map(function (c) { return c.id; });
  }
  function askKey(c) { return JSON.stringify([c.sid, c.agent, c.tool, c.questions, c.plan]); }
  // Whether a card belongs on the page now: its session is open, or all are. Others wait, with what was typed in them.
  function here(v) { var sid = O.sid(); return v.demo ? demoOn : !demoOn && (sid == null || v.card.sid === sid); }
  function drop(v) { v.root.remove(); delete views[v.card.id]; }
  // Over: sent, or nobody can answer it any more. It stays, without its actions, until the user moves on.
  // v.done: nothing typed in it is left to lose.
  function setClosed(v, text) {
    var had = focusIn(v.actions);
    setText(v.more, '');
    v.fail = ''; v.closed = !!text; v.closedAt = now();
    setText(v.badge, text || '');
    setHidden(v.badge, !text); setHidden(v.actions, !!text); setHidden(v.after, !text);
    v.inputs.forEach(function (i) { if (i.type === 'radio' || i.type === 'checkbox') i.disabled = !!text; else i.readOnly = !!text; });
    arm();
    if (had) v.badge.focus(); // the button it was on is gone
    say(text || 'Claude is asking this again', true);
  }
  function keeps(v) { return v.dirty() && !v.done; }
  // Not to be dropped while its session is away: something typed, on its way, or a failure nobody has read yet.
  function waits(v) { return keeps(v) || v.busy || !!v.fail; }
  function waitingAfter(v) { return ordered().filter(function (id) { return id !== v.card.id && !views[id].closed; })[0]; }

  // Bring the page in line with what the server last said. Cheap when nothing changed: it runs every second.
  function sync() {
    var sid = O.sid(), open = Object.create(null);
    if (paired) live.cards.forEach(function (c) { if (!settled[c.id]) open[c.id] = 1; });
    if (paired && !demoOn) live.cards.forEach(function (c) {
      if ((sid && c.sid !== sid) || settled[c.id]) return;
      if (views[c.id]) return;
      // After a server restart the same question comes back under a new id: carry the draft over.
      var old = null;
      each(views, function (v) { if ((v.closed || !open[v.card.id]) && !v.busy && !v.done && askKey(v.card) === askKey(c)) old = v; });
      if (!old) { views[c.id] = card(c); return; }
      delete views[old.card.id];
      if (cur === old.card.id) cur = c.id;
      old.card = c; views[c.id] = old;
      setClosed(old, '');
    });
    if (paired !== null) each(views, function (v) {
      if (v.demo || v.closed || v.busy || open[v.card.id] || !here(v)) return;
      if (!paired) { if (!v.dirty() && !focusIn(v.root)) drop(v); } // a kept one waits, with its text, for a new key
      else if (v.card.id === cur || v.dirty()) setClosed(v, v.tried ? MAYBE : GONE);
      else drop(v);
    });
    show();
    each(noteViews, noteStates);
  }

  function show() { draw(); watch(); }
  function draw() { // the card on screen and what stands around it
    var v = views[cur];
    if (v && !here(v)) v = null;
    // Over, left alone and nothing waiting: clear it. With another card waiting it stays, or that one would take its place unasked.
    if (v && v.closed && !keeps(v) && !focusIn(v.root) && !waitingAfter(v) && now() > v.closedAt + SAY_MS) { drop(v); v = null; }
    each(views, function (x) { if (x !== v && x.closed && !keeps(x)) drop(x); });
    var ids = ordered(), next;
    // Otherwise the shown card changes only when the user moves on, whatever arrives.
    if (!v) { cur = ids[0] || null; v = views[cur]; if (v) arm(); }
    each(views, function (x) {
      if (!here(x)) {
        if (x.root.parentNode && x.scroll) x.top = x.scroll.scrollTop || x.top;
        return x.root.remove();
      }
      if (!x.root.parentNode) holder.appendChild(x.root);
      setHidden(x.root, x !== v);
    });
    if (v && v.top) { v.scroll.scrollTop = v.top; if (v.scroll.scrollTop) v.top = 0; } // back where the reader left it, once it is drawn
    if (v) headline(v);
    setHidden(nav, ids.length < 2);
    setText(count, (ids.indexOf(cur) + 1) + ' of ' + ids.length);
    if (ids.length > waitingN && ids.length > 1 && !v.closed && sayUntil !== Infinity) say(ids.length + ' waiting for you', true);
    waitingN = ids.length;
    if (v && v.closed) {
      next = views[waitingAfter(v)];
      setHidden(v.next, !next);
      var isPlan = next && next.card.tool === 'ExitPlanMode', more = !next ? '' : isPlan ? 'Claude has another plan for you to review' : 'Claude has another question';
      if (next) setText(v.next, isPlan ? 'Next plan' : 'Next question');
      if (more && v.more.textContent !== more) say(v.badge.textContent.replace(/\.$/, '') + '. ' + more, true);
      setText(v.more, more);
      setHidden(v.dismiss, !!next && !keeps(v));
    }
    // Read long enough. With the focus on it the page first moves that to the task's row, unless something is open or typed there.
    if (status.textContent && now() > sayUntil && (!focusIn(status) || (!v && O.moveOn && O.moveOn()))) status.textContent = '';
    var ask = pairing(ids.length), rows = O.sid() != null || demoOn, sid = v ? v.card.sid : ask && ask.sid; // ALL SESSIONS has no task rows
    setText(where, sid != null && !rows ? 'Session: ' + sessionName(sid) : '');
    if (!v && !ask) { asking = null; if (O.empty) O.empty(); }
    where.className = 'rp-where' + (v && askedFor != null && sid !== askedFor ? ' rp-other' : '');
    if (!v && !ask && box.parentNode) return;
    // It takes its row when it appears and stays there, even if Claude moves to another task.
    var about = v || ask && (asking = asking && asking.sid === ask.sid ? asking : ask), st = about && stateFor(sid);
    if (about && !about.placed && rows) {
      about.place = taskOf(v ? v.card : ask, st);
      about.placed = !!st && !!st.order && st.order.length > 0; // the state may still be loading
    }
    place = about && about.place || null;
    var slot = O.slotFor(place);
    if (!slot || box.parentNode === slot) return;
    carry(function () { slot.appendChild(box); });
  }
  // Moving a node resets its scroll: the card on screen gets its own back, now or when it is drawn again.
  function carry(move) {
    var v = views[cur], top = v && v.scroll ? v.scroll.scrollTop || v.top : 0;
    move(); arm(); seenAt = spot();
    if (!top) return;
    v.scroll.scrollTop = top; v.top = v.scroll.scrollTop ? 0 : top;
  }
  // How long a card has waited, and how many tasks its answer lets go on.
  function headline(v) {
    var m = Math.floor((Date.now() - v.card.t) / 60e3), st = stateFor(v.card.sid), n = !st || v.closed ? 0 : st.view ? st.view.holds : heldUp(st, taskOf(v.card, st));
    setText(v.kicker, (v.card.tool === 'ExitPlanMode' ? 'Plan' : 'Question') + (m < 1 ? '' : ', waiting ' + (m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + m % 60 + ' min')));
    // One that scrolls (All sessions) takes the keyboard.
    v.titles.forEach(function (t) { var on = t.scrollHeight > t.clientHeight + 1 && t.clientHeight > 0; if (on !== (t.tabIndex === 0)) t.tabIndex = on ? 0 : -1; });
    setText(v.frees, n > 0 ? 'Your answer frees ' + n + (n === 1 ? ' task.' : ' tasks.') : '');
  }
  // A session's state, or its entry in the session list. The id tells two missions of one project apart.
  function sessionName(sid) {
    var st = stateFor(sid) || {}, m = st.meta || {}, mission = (st.missions || []).slice(-1)[0];
    var project = st.project || m.project || String(m.cwd || '').split(/[\\/]/).filter(Boolean).pop(), label = st.label || mission && mission.label || m.label;
    return [project, label && Core.trunc(label, 80)].filter(Boolean).join(', ') + ' (' + sid.slice(0, 8) + ')';
  }
  // page.js has opened another session, or all of them. What was typed and not sent waits for its own session to be back.
  function moved() {
    demoOn = false; cur = null; asking = null; waitingN = 0; lostNote = false; sayUntil = 0; status.textContent = '';
    each(views, function (v) {
      if (v.demo || (!here(v) && !waits(v) && !v.top && !(v.scroll && v.scroll.scrollTop))) return drop(v); // a plan half read keeps its place
      v.placed = false; v.place = null;
    });
    arm(); sync();
    each(views, function (v) { if (v.fail && here(v)) sayFailed(v.fail); });
  }
  function goTo(id) { cur = id; arm(); show(); }
  function step(by) {
    var ids = ordered();
    goTo(ids[(ids.indexOf(cur) + by + ids.length) % ids.length]);
  }

  // ---- cards ----
  function submit(v, reply, done) {
    if (v.busy || v.closed) return;
    if (v.demo) { drop(v); say(done); status.focus(); if (O.sent) O.sent(done); show(); v.demo(reply); return; }
    function busy(on) { v.busy = on; v.root.setAttribute('aria-busy', String(on)); }
    function failed(text) { v.fail = text; if (here(v)) sayFailed(text); } // else said when its session is back
    busy(true); v.fail = ''; say('Sending');
    sendCall('/api/reply', { id: v.card.id, reply: reply }).then(function (r) {
      var up = cur === v.card.id; // still the card on screen: its sheet may close
      if (r.status === 200) {
        settled[v.card.id] = 1;
        v.done = reply.kind !== 'released';
        if (!here(v)) { if (!keeps(v)) drop(v); }
        else if (keeps(v) || waitingAfter(v)) setClosed(v, done); // never another card's live buttons in its place
        else { var had = focusIn(v.root); drop(v); say(done); if (had) status.focus(); }
      } else if (r.status === 410) {
        settled[v.card.id] = 1;
        if (here(v)) setClosed(v, v.tried ? MAYBE : GONE);
      } else if (r.status === 403) {
        unpair();
        failed('Not sent. Turn on answering again, then send. Your answer is still here.');
      } else if (r.status === 400) failed('Claude Code can\'t take this answer. Answer it in the terminal.');
      else { v.tried = true; failed('Not sent: the cockpit didn\'t answer. Your answer is still here. Try again.'); }
      if (r.status === 200 && up && O.sent) O.sent(done);
      sync(); // still busy, so a card that failed to send is kept
      busy(false);
      if (r.status === 200) refresh();
    });
  }
  function card(c, demo) {
    var v = { card: c, demo: demo || null, busy: false, closed: false, tried: false, fail: '', done: false, closedAt: 0, placed: false, place: null, inputs: [], titles: [], dirty: null, scroll: null, top: 0 };
    v.badge = h('p', 'rp-badge'); v.badge.hidden = true; v.badge.tabIndex = -1;
    v.dismiss = button('Dismiss', '', function () { drop(v); show(); });
    v.next = button('Next question', 'rp-main', function () { var id = waitingAfter(v); if (!keeps(v)) drop(v); goTo(id); });
    v.more = h('p');
    v.after = h('div', 'rp-actions', [v.next, v.more, v.dismiss]); v.after.hidden = true;
    v.actions = h('div', 'rp-actions');
    v.kicker = h('p', 'rp-kicker'); v.frees = h('p', 'rp-frees');
    v.root = h('section', 'rp-card');
    (c.tool === 'ExitPlanMode' ? planCard : questionCard)(v);
    v.root.appendChild(v.actions);
    v.root.appendChild(v.after);
    return v;
  }
  function inTerminal(v) {
    return button('Answer in the terminal', '', function () { submit(v, { kind: 'released' }, 'Answer this in the terminal'); });
  }

  // Sets the session aside in the list; the card stays, and Claude hears nothing.
  function later(v) {
    return O.later && !v.demo ? button('Later', '', function () { O.later(v.card); say('Set aside until Claude asks something new'); }) : null;
  }

  function questionCard(v) {
    var sel = v.card.questions.map(function () { return { options: [], other: false, text: '' }; });
    var hint = h('p', 'rp-hint'), send = button('Send answer', 'rp-main', function () {
      if (!problem(sel)) submit(v, { kind: 'answer', picks: toPicks(sel) }, 'Sent to Claude');
    });
    function changed() { var p = problem(sel); send.disabled = !!p; setText(hint, p); }
    v.root.setAttribute('aria-label', 'Claude has a question');
    v.root.appendChild(v.kicker);
    v.root.appendChild(v.badge);
    v.card.questions.forEach(function (q, qi) {
      var title = h('span', 'rp-title', q.question), s = sel[qi], name = 'rp-' + ++uid, picks = [], opts = h('div', 'rp-opts' + (q.options.length < 4 ? ' rp-side' : ''));
      function option(label, description, i) { // i: the option's index, or -1 for "Something else"
        var input = h('input'), id = 'rp-' + ++uid;
        input.type = q.multiSelect ? 'checkbox' : 'radio'; input.name = name; input.id = id;
        input.addEventListener('change', read);
        picks.push({ input: input, i: i }); v.inputs.push(input);
        var l = h('label', 'rp-opt', [input, h('span', '', [h('span', 'rp-opt-label', label), description ? h('span', 'rp-opt-note', description) : null])]);
        l.setAttribute('for', id);
        return l;
      }
      function read() {
        s.options = picks.filter(function (p) { return p.i >= 0 && p.input.checked; }).map(function (p) { return p.i; });
        s.other = picks.some(function (p) { return p.i < 0 && p.input.checked; });
        changed();
      }
      q.options.forEach(function (o, i) {
        var one = option(o.label, o.description, i);
        if (o.preview) one = h('div', 'rp-optbox', [one, h('details', 'rp-more', [h('summary', '', 'Preview of ' + o.label), h('pre', '', o.preview)])]);
        opts.appendChild(one);
      });
      var own = option('Something else', '', -1);
      var f = field('Your own answer', true), other = picks[picks.length - 1].input;
      f.input.placeholder = 'Type your own answer'; f.input.rows = 1;
      f.input.addEventListener('input', function () {
        s.text = f.input.value;
        if (!!s.text.trim() !== other.checked) { other.checked = !other.checked; read(); } else changed(); // emptied: no longer picked
      });
      v.inputs.push(f.input); v.titles.push(title);
      v.root.appendChild(h('fieldset', 'rp-q', [
        h('legend', '', [q.header ? h('span', 'rp-head', q.header) : null, title]),
        q.multiSelect ? h('p', 'rp-hint', 'Pick one or more.') : null, opts, h('div', 'rp-own', [own, f.label, f.input])]));
    });
    v.dirty = function () { return sel.some(function (s) { return s.options.length || s.text.trim(); }); };
    v.main = send;
    [send, later(v), inTerminal(v), hint, v.frees].forEach(function (x) { if (x) v.actions.appendChild(x); });
    changed();
  }

  function planCard(v) {
    var c = v.card, comments = [], picked = '';
    var title = h('h2', 'rp-title', 'Claude wants you to review a plan');
    var plan = h('div', 'rp-plan'), changes = h('div', 'rp-diff'), notes = h('div');
    plan.innerHTML = Plan.render(c.plan); // escaped in plan.js
    changes.hidden = true;
    var toggle = button('', '', function () {
      var on = toggle.getAttribute('aria-pressed') !== 'true';
      toggle.setAttribute('aria-pressed', String(on));
      setHidden(plan, on); setHidden(changes, !on);
    });
    toggle.hidden = true; toggle.setAttribute('aria-pressed', 'false');
    var matches = h('ul'), match = h('details', 'rp-more', [h('summary', '', 'Possible matches to tasks'), matches]);
    match.addEventListener('toggle', function () {
      if (!match.open) return;
      var st = stateFor(c.sid), m = Plan.match(c.plan, st && st.tasks && st.mission ? Core.missionTasks(st, st.mission) : []);
      matches.textContent = '';
      function line(s) { matches.appendChild(h('li', '', s)); }
      m.steps.forEach(function (s) { line(s.text + ': ' + (s.task ? 'possible match, #' + s.task.id + ' ' + s.task.subject : 'no matching task')); });
      m.unplanned.forEach(function (t) { line('#' + t.id + ' ' + t.subject + ': not in the plan'); });
      if (!m.steps.length && !m.unplanned.length) line('No steps or tasks to compare yet.');
    });
    v.scroll = h('div', 'rp-scroll', [plan, changes, match, notes]);
    v.scroll.tabIndex = 0; v.scroll.setAttribute('role', 'region'); v.scroll.setAttribute('aria-label', 'The plan');

    var hint = h('p', 'rp-hint'), warn = h('div', 'rp-warn'), warnText = h('p');
    var back = button('Send back', '', function () {
      changed();
      if (!back.disabled) submit(v, { kind: 'sendback', text: joinComments(comments) }, 'Sent back to Claude');
    });
    function approved() { submit(v, { kind: 'approve' }, 'Plan approved'); }
    var approve = button('Approve plan', 'rp-main', function () {
      var n = comments.filter(function (x) { return x.text.trim(); }).length;
      if (!n) return approved();
      setText(warnText, n === 1 ? 'Your comment won\'t be sent if you approve.' : 'Your ' + n + ' comments won\'t be sent if you approve.');
      setHidden(warn, false); arm(); keep.focus();
    });
    var keep = button('Keep reviewing', '', function () { setHidden(warn, true); arm(); approve.focus(); });
    [warnText, button('Approve without comments', '', approved), keep].forEach(function (x) { warn.appendChild(x); });
    warn.setAttribute('role', 'group'); warn.setAttribute('aria-label', 'Unsent comments'); warn.hidden = true;
    function changed() {
      var text = joinComments(comments), over = text.length - MAX_REPLY;
      back.disabled = !text || over > 0;
      setText(hint, over > 0 ? 'Your comments are ' + over + ' characters too long to send.' : text ? '' : 'Add a comment to send the plan back. Select text to quote it.');
      if (!text) setHidden(warn, true);
    }
    function select(q) { picked = q; setText(add, q ? 'Comment on selection' : 'Add a comment'); }
    var add = button('Add a comment', '', function () {
      var x = { quote: picked, text: '' }, f = field(picked ? 'Comment on this part' : 'Comment on the plan');
      var row = h('div', 'rp-comment', [picked ? h('blockquote', '', picked) : null, f.label, f.input,
        button('Remove comment', '', function () {
          if (v.closed || v.busy) return;
          comments.splice(comments.indexOf(x), 1); v.inputs.splice(v.inputs.indexOf(f.input), 1);
          row.remove(); changed(); add.focus();
        })]);
      f.input.addEventListener('input', function () { x.text = f.input.value; changed(); });
      comments.push(x); v.inputs.push(f.input); notes.appendChild(row);
      select('');
      f.input.focus();
    });
    // Kept when the selection only moves away: a tap on the button may clear it first.
    v.onSelect = function (s) {
      if (s.anchorNode && s.focusNode && [plan, changes].some(function (el) { return el.contains(s.anchorNode) && el.contains(s.focusNode); })) select(s.isCollapsed ? '' : quoteOf(selected(s)));
    };
    v.main = approve;
    v.dirty = function () { return comments.length > 0; };
    v.root.className += ' rp-plancard';
    v.root.setAttribute('aria-label', 'Plan to review');
    [v.kicker, h('div', 'rp-planhead', [title, toggle]), v.badge, v.scroll].forEach(function (x) { v.root.appendChild(x); });
    [warn, approve, back, add, later(v), inTerminal(v), hint, v.frees].forEach(function (x) { if (x) v.actions.appendChild(x); });
    changed();

    // The card names its saved version; without that the newest one is this plan. Both
    // sides of the comparison are saved texts: they are masked alike.
    function versions(list) {
      if (!list || !list.length) return;
      var at = list.length - 1;
      list.forEach(function (x, i) { if (x.version === c.version) at = i; }); // a newer one may be saved by now
      var last = list[at], prev = list[at - 1];
      if (cur === v.card.id) arm(); // the header may grow a line
      setText(title, 'Review plan version ' + last.version);
      if (!prev) return;
      setText(toggle, 'Changes since version ' + prev.version);
      hunks(Plan.diff(prev.text, last.text), 3).forEach(function (d) {
        changes.appendChild(d.op === 'skip' ? h('p', 'rp-skip', d.n + (d.n === 1 ? ' unchanged line' : ' unchanged lines'))
          : h(d.op === 'add' ? 'ins' : d.op === 'del' ? 'del' : 'div', '', (d.op === 'add' ? '+ ' : d.op === 'del' ? '- ' : '  ') + d.line));
      });
      toggle.hidden = false;
    }
    if (v.demo) versions(c.versions);
    else sendCall('/api/s/' + encodeURIComponent(c.sid) + '/plans').then(function (r) { if (r.status === 200) versions(r.body); });
  }

  // ---- pairing ----
  function buildPair() {
    var p = pairUi = { root: h('section', 'rp-card rp-pair'), title: h('h2', 'rp-title'), code: h('p', 'rp-code'), left: h('p', 'rp-hint') };
    p.start = button('Turn on answering', 'rp-main', startPair);
    p.text = h('p', '', 'This page can only watch until you turn on answering. It takes one code, once per browser.');
    function command(label) {
      var code = h('code', 'rp-cmd'), copy = button('Copy', '', function () { copyText(code, copy); }, true);
      copy.setAttribute('aria-label', 'Copy the command for ' + (label.indexOf('Type') ? 'a terminal' : 'Claude Code'));
      return { code: code, root: h('div', '', [h('p', '', label), h('div', 'rp-cmdrow', [code, copy])]) };
    }
    p.claude = command('Type this in Claude Code:');
    p.terminal = command('If a question is open there, run this in another terminal instead:');
    p.steps = h('div', 'rp-steps', [p.code, p.claude.root, p.terminal.root, p.left, button('Cancel', '', function () { pair = null; show(); p.start.focus(); })]);
    p.code.tabIndex = -1;
    [p.title, p.text, p.start, p.steps].forEach(function (x) { p.root.appendChild(x); });
    p.root.setAttribute('aria-label', 'Turn on answering');
    return p.root;
  }
  // Shows or hides the pairing panel. Returns who is asking ({sid, agent}) while it shows, else null.
  function pairing(kept) {
    var found = null, kind = null, on = !!pair && !pair.starting && !pair.over;
    if (paired === false && !demoOn && O.pageKey()) {
      var sid = O.sid(), all = {};
      if (sid) all[sid] = stateFor(sid); else all = O.states() || {};
      Object.keys(all).forEach(function (k) {
        var is = !kind && asks(all[k]);
        if (is) { kind = is; found = { sid: k, agent: all[k].waiting.agent || null }; }
      });
      if (!found && (pair || kept || lostNote)) found = { sid: sid, agent: null };
    }
    setHidden(pairUi.root, !found);
    setText(pairUi.title, kind === 'question' ? 'Claude has a question' : kind === 'plan' ? 'Claude wants you to review a plan' : 'Turn on answering');
    setHidden(pairUi.start, on); setHidden(pairUi.text, on); setHidden(pairUi.steps, !on);
    if (on) setText(pairUi.left, 'Waiting for the code. It expires in ' + countdown(pair.until - now()) + '.');
    return found;
  }
  function pairCall(method, path, extra) {
    var o = { method: method, headers: Object.assign({ 'x-cockpit': O.pageKey() }, extra) };
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) o.signal = AbortSignal.timeout(15e3);
    return fetch(path, o)
      .then(function (r) { if (!r.ok) throw new Error('refused'); return r.json(); });
  }
  function startPair() {
    if (pair && !pair.over) return;
    var mine = pair = { starting: true };
    pairCall('POST', '/api/pair/start').then(function (r) {
      if (pair !== mine) return;
      var c = commands(r.code, r.cli);
      pair = { ticket: r.ticket, until: now() + CODE_MS, n: 0 };
      setText(pairUi.start, 'Turn on answering');
      setText(pairUi.code, r.code);
      setText(pairUi.claude.code, c.claude);
      setText(pairUi.terminal.code, c.terminal || ''); setHidden(pairUi.terminal.root, !c.terminal);
      arm(); show();
      pairUi.code.focus();
    }).catch(function () { if (pair !== mine) return; pair = null; sayFailed('No code: the cockpit didn\'t answer. Try again.'); });
  }
  // Pairing with no question open: the panel shows, with a code.
  function turnOn() {
    if (pair && !pair.starting && !pair.over) { pairUi.code.focus(); return; }
    lostNote = true; show(); startPair();
  }
  function codeOver() {
    var had = focusIn(pairUi.root);
    setText(pairUi.start, 'Get a new code');
    say('That code has expired. Get a new one.');
    arm(); show();
    if (had) pairUi.start.focus();
  }
  function pollPair() {
    var mine = pair;
    if (!mine || mine.starting) return;
    // Over by our own clock too, in case no poll gets through. A code confirmed at the last second is kept
    // for the page for as long again, so keep asking until then.
    if (!mine.over && now() > mine.until + 2000) { mine.over = true; codeOver(); }
    if (now() > mine.until + CODE_MS) { pair = null; return; }
    if (mine.asking || ++mine.n % 2) return; // every other second
    mine.asking = true;
    pairCall('GET', '/api/pair', { 'x-cockpit-ticket': mine.ticket }).then(function (r) {
      mine.asking = false;
      if (r.state === 'granted') { // said once, so it counts even after Cancel
        memKey = r.key;
        try { localStorage.setItem(SEND_KEY, r.key); } catch (e) {} // no storage: it lasts until the page closes
        var had = focusIn(pairUi.root);
        pair = null;
        say('Answering is on for this page');
        return refresh().then(function () { if (had) status.focus(); }); // the panel it was in is gone
      }
      if (r.state !== 'expired' || pair !== mine) return;
      pair = null;
      if (!mine.over) codeOver();
    }).catch(function () { mine.asking = false; }); // away for a moment: the next poll tries again
  }
  function copyText(el, b) {
    function told(text) { setText(b, text); setTimeout(function () { setText(b, 'Copy'); }, 2500); }
    function byHand() { window.getSelection().selectAllChildren(el); told('Selected, now copy it'); }
    if (!navigator.clipboard) return byHand();
    navigator.clipboard.writeText(el.textContent).then(function () { told('Copied'); }, byHand);
  }

  // ---- notes ----
  // A note written elsewhere on the page (the comments on a diff). Resolves { ok, message }.
  function note(text, taskKey) {
    var tk = taskKey == null ? null : O.state().tasks[taskKey];
    if (unreachable(O.sid())) return Promise.resolve({ ok: false, message: NO_NOTES });
    return sendCall('/api/note', { sid: O.sid(), task: tk ? String(tk.id) : null, text: text }).then(function (r) {
      if (r.status === 200) { refresh(); return { ok: true }; }
      if (r.status === 403) { unpair(); lostNote = true; show(); } // offers pairing with no question open
      return { ok: false, message: (r.status === 403 ? 'Not sent. Turn on answering again.'
        : r.status ? 'Not sent: ' + (r.body && r.body.error || 'the cockpit refused it.')
        : 'The cockpit didn\'t answer, so this may have gone through.') + ' Your comments are still here.' };
    });
  }
  // A session's changes, for CockpitReview.load: shaped like fetch's answer, so the key stays in here.
  function getChanges(sid) {
    return sendCall('/api/s/' + encodeURIComponent(sid) + '/changes').then(function (r) {
      if (r.status === 0) throw new Error('no answer');
      if (r.status === 403) { unpair(); show(); }
      return { status: r.status, json: function () { return Promise.resolve(r.body); } };
    });
  }
  // Phone alerts, for alerts.js: the settings, or with a body one action. Resolves { status, body }; the key stays in here.
  function push(body) {
    return sendCall('/api/push', body).then(function (r) {
      if (r.status === 403) { unpair(); show(); }
      return r;
    });
  }
  // The note control for a task's row (null: the session as a whole), or null when this page can't send.
  // The same element comes back every time, so a draft survives a rebuilt row.
  function noteButton(taskKey) {
    var st = O && O.state(), sid = O && O.sid(), id = sid + '|' + taskKey, v = noteViews[id];
    if (v && unsentNote(v)) return v.root;
    if (!paired || demoOn || !sid || !st || st.meta.status === 'ended') return null;
    var tk = taskKey == null ? null : st.tasks[taskKey];
    if (taskKey != null && !tk) return null;
    if (v) return v.root;
    var f = field(tk ? 'Note to Claude about task #' + tk.id : 'Note to Claude'), hint = h('p', 'rp-hint'), list = h('ul', 'rp-notes'), blocked = h('p', 'rp-hint');
    blocked.id = 'rp-' + ++uid; f.input.setAttribute('aria-describedby', blocked.id);
    function changed() {
      var over = f.input.value.length - MAX_NOTE;
      setText(blocked, unreachable(sid) ? NO_NOTES : '');
      send.disabled = v.busy || unreachable(sid) || !f.input.value.trim() || over > 0;
      setText(hint, over > 0 ? 'Your note is ' + over + ' characters too long.' : '');
    }
    // The draft leaves the box at once, so what is typed meanwhile is the next note. A failure puts it back in front.
    var send = button('Send note', 'rp-main', function () {
      var text = f.input.value, check = v.unsure;
      if (v.busy) return;
      v.busy = true; send.disabled = true;
      f.input.value = '';
      // The last try got no answer: look whether it went through before sending it again.
      (check ? sendCall('/api/replies') : Promise.resolve(null)).then(function (r) {
        if (r && r.status !== 200) return r;
        if (r) {
          live = r.body;
          if (wentThrough(v)) text = without(text, check.text);
          v.unsure = null;
          if (!text.trim()) return { status: 200 };
        }
        v.trying = { text: text, known: noteIds(v) };
        return sendCall('/api/note', { sid: sid, task: v.task, text: text });
      }).then(function (r) {
        v.busy = false;
        if (r.status === 200) {
          v.unsure = null;
          changed(); if (sid === O.sid()) say('Note queued for Claude', true);
          return refresh();
        }
        if (r.status === 0 && !v.unsure) v.unsure = v.trying;
        f.input.value = text + (f.input.value ? '\n' + f.input.value : '');
        changed();
        var why = r.status === 403 ? 'Not sent. Turn on answering again. Your note is still here.'
          : r.status === 409 ? r.body.error + ' Your note is still here.'
          : r.status ? 'Not sent: ' + (r.body && r.body.error || 'the cockpit refused it') + '. Your note is still here.'
          : 'The cockpit didn\'t answer, so your note may have gone through. Send checks that before it tries again.';
        if (r.status === 403) { unpair(); lostNote = true; show(); } // offers pairing with no question open
        setText(hint, why); if (sid === O.sid()) sayFailed(why, true);
      });
    });
    f.input.addEventListener('input', changed);
    var form = h('div', 'rp-noteform', [f.label, f.input, send, blocked, hint]);
    form.hidden = true;
    var open = button('Write a note to Claude', '', function () {
      setHidden(form, !form.hidden); open.setAttribute('aria-expanded', String(!form.hidden));
      if (form.hidden) return;
      var state = O.state(), t = tk && state && state.tasks[taskKey];
      if (!f.input.value && t) { f.input.value = Core.recoveryPrompt(state, t, Date.now()) || ''; changed(); }
      f.input.focus();
    }, 'once');
    open.setAttribute('aria-expanded', 'false');
    v = noteViews[id] = { root: h('div', 'rp rp-note', [open, form, list]), input: f.input, list: list, sid: sid, task: tk ? String(tk.id) : null, sig: '[]', off: false, changed: changed, busy: false, unsure: null, trying: null };
    changed(); noteStates(v);
    return v.root;
  }
  // No notes waiter has shown up there yet (VS Code, the desktop app, claude -p). An older server doesn't say.
  function unreachable(sid) { return !!live.canNote && live.canNote[sid] === false; }
  function notesOf(v) { return ((live.notes || {})[v.sid] || []).filter(function (n) { return n.task === v.task; }); }
  function noteIds(v) { return notesOf(v).map(function (n) { return n.id; }); }
  function wentThrough(v) { return notesOf(v).some(function (n) { return n.text === v.unsure.text && v.unsure.known.indexOf(n.id) < 0; }); }
  function without(text, sent) { return text.indexOf(sent) === 0 ? text.slice(sent.length) : text; }
  function noteStates(v) {
    if (!paired) return;
    var mine = notesOf(v).slice(-5);
    var sig = JSON.stringify(mine), before = JSON.parse(v.sig), off = unreachable(v.sid);
    if (off !== v.off) v.changed(); // the draft stays as it is
    if (sig === v.sig && off === v.off) return;
    v.sig = sig; v.off = off; v.list.textContent = '';
    mine.forEach(function (n) {
      v.list.appendChild(h('li', '', [h('b', 'rp-' + n.state, NOTE_WORD[n.state]), off && n.state === 'queued' ? h('div', '', [h('span', '', n.text), h('p', 'rp-hint', NO_NOTES)]) : h('span', '', n.text)]));
      if (n.state === 'picked' && v.sid === O.sid() && before.some(function (o) { return o.id === n.id && o.state !== 'picked'; })) say('Claude picked up your note', true);
    });
  }

  function tick() {
    if (retryAt && now() > retryAt) { retryAt = 0; refresh(); }
    pollPair();
    sync();
  }
  function init(opts) {
    O = opts;
    status = h('p', 'rp-status'); status.setAttribute('role', 'status'); status.tabIndex = -1;
    count = h('span');
    nav = h('div', 'rp-nav', [button('Previous', '', function () { step(-1); }, true), count, button('Next', '', function () { step(1); }, true)]);
    nav.setAttribute('role', 'group'); nav.setAttribute('aria-label', 'Waiting for you');
    where = h('p', 'rp-where'); holder = h('div');
    // Whatever comes and goes sits under the card, so nothing pushes its buttons from under the pointer.
    box = h('div', 'rp', [where, holder, status, nav, buildPair()]);
    ['input', 'change'].forEach(function (type) { box.addEventListener(type, function () { seenAt = spot(); }); });
    document.addEventListener('selectionchange', function () {
      var v = views[cur];
      if (v && v.onSelect && !v.closed) v.onSelect(window.getSelection());
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { arm(); tick(); } });
    watchPresses();
    window.addEventListener('storage', function (e) { if (e.key === SEND_KEY) refresh(); }); // paired in another tab
    setInterval(tick, 1000);
    sync();
  }
  // Would leaving this page lose something the user picked or typed? page.js asks before it navigates by itself.
  // all: also what waits in sessions that are not open now. but: not what belongs to this one.
  function hasDraft(all, but) {
    var any = false;
    each(views, function (v) { any = any || (all || here(v)) && (but == null || v.card.sid !== but) && keeps(v); });
    each(noteViews, function (v) { any = any || (all || v.sid === O.sid()) && unsentNote(v); });
    return any;
  }
  function unsentNote(v) { return v.busy || !!v.input.value.trim(); }
  // Whether a task's note (null: the session's) has something in it that was not sent.
  function noteDraft(taskKey) { var v = noteViews[O.sid() + '|' + taskKey]; return !!v && unsentNote(v); }
  // The words of the questions that are open, by session, for the session list; '' for a plan. Only a paired page has them.
  function questions() {
    var out = Object.create(null);
    if (paired) live.cards.forEach(function (c) { var q = c.questions && c.questions[0]; if (!settled[c.id] && !out[c.sid]) out[c.sid] = q ? q.question : ''; });
    return out;
  }
  // The card on screen that can still be answered: who asks, with what, and its element. null when there is none.
  function showing() {
    var v = views[cur];
    return v && !v.closed ? { sid: v.card.sid, agent: v.card.agent, tool: v.card.tool, t: v.card.t, el: v.root } : null;
  }
  // For a page that has the card out of sight: an answer that did not go out, or text left on a question that is over.
  // { sid, text } or null.
  function failed() {
    var f = null;
    each(views, function (v) {
      var text = v.fail || (v.closed && keeps(v) ? v.badge.textContent.replace(/\.$/, '') + '. What you typed is still here.' : '');
      if (!f && text && here(v)) f = { sid: v.card.sid, text: text };
    });
    return f;
  }
  // Brings a session's card forward, on All sessions. False when it has none here.
  function showFor(sid) {
    var ids = ordered().filter(function (i) { return views[i].card.sid === sid && (!views[i].closed || keeps(views[i])); });
    var id = ids.filter(function (i) { return !views[i].closed; })[0] || ids[0]; // else one that is over, with text in it
    if (id) { askedFor = sid; goTo(id); } else show();
    return !!id;
  }
  // Demo: a card that sends nothing; onAnswer(reply) gets the pick. A new one replaces the last, null removes it.
  // From then on this page neither asks the server for cards nor offers pairing. A plan card may carry `versions`.
  function demo(c, onAnswer) {
    demoOn = true; pair = null;
    each(views, function (v) { if (v.demo || !waits(v)) drop(v); }); // what is not sent waits for the live page
    if (c) views[c.id] = card(c, onAnswer || function () {});
    show();
  }

  return { init: init, refresh: refresh, moved: moved, noteButton: noteButton, noteDraft: noteDraft, questions: questions, hasDraft: hasDraft, demo: demo, note: note, getChanges: getChanges, push: push, turnOn: turnOn, showing: showing, failed: failed, showFor: showFor, carry: carry, watch: watch, arm: arm,
    paired: function () { return paired; }, // true, false, or null until the server has said
    heldUp: heldUp, taskOf: taskOf, rank: rank, asks: asks, toPicks: toPicks, problem: problem,
    joinComments: joinComments, quoteOf: quoteOf, original: original, hunks: hunks, commands: commands, countdown: countdown };
});
