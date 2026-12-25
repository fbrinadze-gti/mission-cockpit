/*
 * Mission Cockpit: the Alerts panel (v1.14.0). Desktop notifications and phone alerts in one place.
 * page.js calls init() once; open(from) shows the panel in a dialog, and from gets the focus back when it closes.
 * Everything the server or the browser says goes in as textContent. The sending key stays in reply.js, and the phone
 * link, which holds the page's key, is only ever drawn as a QR code or copied: it is never on the page as text.
 */
(function (root) {
  'use strict';

  var SENT = 'An alert says that Claude needs you, the project\'s name, and whether it is a question or a plan. Never the question\'s text, a file name or a command. ' +
    'It goes out when one has waited 30 seconds, encrypted, through the push service of your browser\'s maker (Apple, Google, Mozilla or Microsoft). They can see that something was sent and when, not what it says. The computer that runs the cockpit must be awake.';
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); // an iPad says it is a Mac
  var phone = ios || /Android/.test(ua); // a page there can't show a notification of its own, nor scan its own screen
  var installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  var here = phone ? 'this device' : 'this computer';

  var O = null, ui = null, from = null, giveBack = true; // giveBack: whether closing returns the focus
  var seq = 0, busy = false, sure = false, late = false; // sure: Remove all was clicked once; late: the worker was not ready in time
  var READY_MS = 10e3, NO_ACCESS = 'Phone access is off. It goes through Tailscale, your own private network. Type /cockpit phone in Claude Code to see how to turn it on.';
  // What the last look found. mode is what the phone part shows; see MODES.
  var S = { mode: 'loading', devices: 0, sub: null, publicKey: '', host: null, error: '' };

  function h(tag, cls, kids) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (typeof kids === 'string') e.textContent = kids;
    else (kids || []).forEach(function (k) { e.appendChild(k); });
    return e;
  }
  // free: may be clicked while something is under way.
  function button(text, cls, fn, free) {
    var b = h('button', 'btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', function (e) { if (e.detail > 1 || (busy && !free)) return; fn(); });
    return b;
  }
  function text(e, s) { if (e.textContent !== s) e.textContent = s; }
  function say(s) { text(ui.said, s); }
  function why(r) {
    return r.status === 403 ? 'Turn on answering again first.' : r.body && r.body.error || 'The cockpit didn\'t answer. Try again.';
  }

  /* ---------- what is so ---------- */
  function canPush() { return typeof Notification !== 'undefined' && typeof PushManager !== 'undefined' && !!navigator.serviceWorker; }
  function bytes(base64url) {
    return Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), function (c) { return c.charCodeAt(0); });
  }
  // Whether the browser signed up with the key the server uses now. One that doesn't say is taken at its word.
  function fits(sub, publicKey) {
    var k = sub.options && sub.options.applicationServerKey;
    return !k || String(new Uint8Array(k)) === String(bytes(publicKey));
  }
  async function subscription() {
    try {
      var reg = canPush() && await navigator.serviceWorker.getRegistration('/');
      return reg && await reg.pushManager.getSubscription() || null;
    } catch (e) { return null; } // storage is off in this browser: nothing was signed up
  }
  async function remoteHost() {
    try { return (await (await fetch('/api/phone', { headers: { 'x-cockpit': O.pageKey() } })).json()).remoteHost || ''; }
    catch (e) { return null; } // not known: the panel leaves that part out
  }
  async function look() {
    var s = { mode: 'nokey', devices: 0, sub: null, publicKey: '', host: null, error: '' };
    if (!O.pageKey()) return s;
    s.host = await remoteHost();
    s.sub = await subscription();
    var r = await CockpitReply.push(), c = null;
    if (r.status === 200 && r.body.enabled && s.sub) c = await CockpitReply.push({ action: 'check', subscription: { endpoint: s.sub.endpoint } });
    if (r.status === 200) { s.devices = r.body.devices; s.publicKey = r.body.publicKey; }
    s.mode = r.status === 200 && !r.body.enabled ? 'disabled'
      : ios && !installed ? 'ios'
      : !canPush() ? 'unsupported'
      : r.status === 403 || c && c.status === 403 ? 'unpaired'
      : r.status !== 200 || c && c.status !== 200 ? 'away'
      : Notification.permission === 'denied' ? 'denied'
      : !s.sub ? 'off'
      : c.body.wrongKey || !fits(s.sub, s.publicKey) ? 'wrongKey'
      : c.body.on ? 'on' : 'gone';
    if (s.mode === 'away') s.error = why(r.status === 200 ? c : r);
    return s;
  }
  // Whether a phone alert would reach this browser now. Never rejects; false when that is not known.
  async function live() {
    try { return !!await subscription() && (await look()).mode === 'on'; } catch (e) { return false; }
  }
  // Look again, then draw. A later look wins over one still under way.
  async function load() {
    var n = ++seq, s = await look();
    if (n === seq) { S = s; render(); }
  }

  /* ---------- what the phone part shows ---------- */
  var others = function () { return S.devices ? ' On for ' + S.devices + ' other device' + (S.devices > 1 ? 's' : '') + '.' : ''; };
  // mode: [its words, the main button, what that does]
  var MODES = {
    loading: function () { return ['Checking.']; },
    nokey: function () { return ['This page has no key for the cockpit yet. Close this and paste the link first.']; },
    disabled: function () { return ['']; },
    ios: function () {
      return S.host ? ['On an iPhone or iPad, alerts work in the Home Screen app (iOS 16.4 or later).', 'Copy link', copyLink]
        : S.host === '' ? [NO_ACCESS] : ['The cockpit did not give the link that the Home Screen app needs.', 'Try again', again];
    },
    unsupported: function () { return [ios ? 'Alerts need iOS 16.4 or later.' : 'This browser can\'t receive alerts while the page is closed.']; },
    unpaired: function () { return ['This page can only watch until you turn on answering. That takes one code. Then open Alerts again.', 'Turn on answering', pair]; },
    away: function () { return [S.error, 'Try again', again]; },
    denied: function () { return ['The browser blocks notifications from this page. Allow them in its settings, then open Alerts again.']; },
    off: function () { return ['Off for ' + here + '.' + others(), 'Turn on phone alerts', turnOn]; },
    wrongKey: function () { return ['Alerts for ' + here + ' were turned on with a key that no longer fits, so none arrive. Turn alerts on again.', 'Turn on again', turnOn]; },
    gone: function () { return ['Alerts for ' + here + ' were removed, here or by the push service. Turn alerts on again if you want them.' + others(), 'Turn on again', turnOn]; },
    on: function () { return ['On for ' + here + '.' + (S.devices > 1 ? ' ' + S.devices + ' devices in all.' : '') + ' While this page is hidden, a question or a plan comes only as a phone alert.']; }
  };

  /* ---------- actions ---------- */
  // One at a time. fn may return what to say when it is done.
  async function act(doing, fn) {
    if (busy) return;
    busy = true; sure = false; ui.dialog.setAttribute('aria-busy', 'true'); say(doing); render();
    var said;
    try { said = await fn(); } catch (e) { said = 'That did not work. Try again.'; }
    if (fn !== load) await load();
    busy = false; ui.dialog.setAttribute('aria-busy', 'false');
    say(said || '');
  }
  function again() { act('Checking', load); }
  function pair() {
    giveBack = false; // the code gets it
    ui.dialog.close();
    CockpitReply.turnOn();
  }
  // The worker once it runs, or null after READY_MS: the browser's own wait has no end.
  function worker() {
    var timer, sw = navigator.serviceWorker;
    return Promise.race([sw.register('/sw.js', { scope: '/' }).then(function () { return sw.ready; }),
      new Promise(function (done) { timer = setTimeout(function () { done(null); }, READY_MS); })]).finally(function () { clearTimeout(timer); });
  }
  function turnOn() {
    var asked = Notification.requestPermission(), key = S.publicKey; // inside the click: Safari allows it nowhere else
    late = false;
    act('Turning on', async function () {
      var p = await asked;
      if (p === 'denied') return 'Not turned on: notifications were not allowed.';
      if (p !== 'granted') return 'Not turned on: the browser\'s question was closed.';
      var sub;
      try {
        var reg = await worker();
        if (!reg) { late = true; return 'Not turned on: the browser was not ready in time.'; }
        var old = await reg.pushManager.getSubscription();
        // One from before has another key, or the server dropped it. A browser won't take a new key beside it.
        if (old) {
          await CockpitReply.push({ action: 'remove', subscription: { endpoint: old.endpoint } });
          await old.unsubscribe();
        }
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
      } catch (e) { return 'The browser could not turn alerts on: ' + (e && e.message || 'no reason given'); }
      var r = await CockpitReply.push({ action: 'add', subscription: sub.toJSON() });
      if (r.status === 200) return 'Phone alerts are on for ' + here + '. Send a test to see one.';
      await forget(sub);
      return why(r);
    });
  }
  // The server no longer uses it, so a browser that can't let go of it does no harm.
  function forget(sub) { return sub.unsubscribe().catch(function () {}); }
  function sendTest() {
    act('Sending a test', async function () {
      var r = await CockpitReply.push({ action: 'test', subscription: { endpoint: S.sub.endpoint } });
      return r.status === 200 ? 'Test sent. It can take a few seconds to arrive.' : why(r);
    });
  }
  // The server first: while it still has the device, the browser keeps it too.
  function remove(all) {
    var sub = S.sub;
    act('Removing', async function () {
      var r = await CockpitReply.push(all ? { action: 'removeAll' } : { action: 'remove', subscription: { endpoint: sub.endpoint } });
      if (r.status !== 200) return why(r);
      if (sub) await forget(sub);
      return all ? 'Phone alerts are off on every device.' : 'Phone alerts are off for ' + here + '.';
    });
  }
  function removeAll() {
    if (sure) return remove(true);
    sure = true; render(); say('Alerts stop on every device. Click again to remove them.');
  }
  function desktop() {
    if (O.desktop.on()) { O.desktop.set(false); return render(); }
    Notification.requestPermission().then(function (p) { if (p === 'granted') O.desktop.set(true); render(); });
  }
  function link() { return 'https://' + S.host + '/#k=' + O.pageKey(); }
  function copyLink() {
    function no() { say('The link could not be copied. Type /cockpit phone in Claude Code to get it.'); }
    if (!navigator.clipboard) return no();
    navigator.clipboard.writeText(link()).then(function () { say('Link copied. It holds your key, so keep it private.'); }, no);
  }

  /* ---------- drawing ---------- */
  function build() {
    ui = {};
    ui.title = h('h2', '', 'Alerts'); ui.title.id = 'alerts-title'; ui.title.tabIndex = -1;
    ui.desk = h('p', 'al-state'); ui.deskGo = button('Turn on', '', desktop);
    ui.desktop = h('section', '', [h('h3', '', 'While this page is open'), ui.desk, h('div', 'al-act', [ui.deskGo])]);
    ui.state = h('p', 'al-state');
    ui.steps = h('ol', '', ['Tap Copy link. The app asks for the link once.', 'Tap Share, then Add to Home Screen.', 'Open Cockpit from the Home Screen and paste the link.', 'Open Alerts there and turn phone alerts on.'].map(function (s) { return h('li', '', s); }));
    ui.go = button('', 'al-go', function () { MODES[S.mode]()[2](); });
    ui.test = button('Send a test', '', sendTest);
    ui.remove = button('Remove this device', '', function () { remove(false); });
    ui.all = button('Remove all', '', removeAll);
    ui.phone = h('section', '', [h('h3', '', 'Phone alerts'), h('p', '', SENT), ui.state, ui.steps, h('div', 'al-act', [ui.go, ui.test, ui.remove, ui.all])]);
    ui.linkSay = h('p'); ui.qr = h('div', 'al-qr'); ui.copy = button('Copy link', '', copyLink);
    ui.link = h('section', '', [h('h3', '', 'Set up your phone'), ui.linkSay, ui.qr, h('div', 'al-act', [ui.copy])]);
    ui.said = h('p', 'al-said'); ui.said.setAttribute('role', 'status'); ui.said.tabIndex = -1;
    ui.dialog = h('dialog', 'alerts', [
      h('div', 'al-head', [ui.title, button('Close', '', function () { ui.dialog.close(); }, true), ui.said]), ui.desktop, ui.phone, ui.link]);
    ui.dialog.id = 'alerts';
    ui.dialog.setAttribute('aria-labelledby', 'alerts-title');
    ui.dialog.addEventListener('close', function () { // also Escape, and page.js opening another session
      var at = document.activeElement; // somebody else may have it by now: this comes a moment after the closing
      if (giveBack && from && from.focus && (!at || at === document.body || ui.dialog.contains(at))) from.focus();
      from = null;
    });
    document.body.appendChild(ui.dialog);
  }
  // Four light modules all round. Only numbers go into the markup.
  function drawCode() {
    var m = root.QR.matrix(link()), n = m.length + 8, d = '';
    m.forEach(function (line, y) { line.forEach(function (dark, x) { if (dark) d += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z'; }); });
    ui.qr.innerHTML = '<svg viewBox="0 0 ' + n + ' ' + n + '" role="img" aria-label="QR code of the phone link" shape-rendering="crispEdges"><path fill="#000" d="' + d + '"/></svg>';
  }
  function render() {
    var had = document.activeElement, m = MODES[S.mode](), on = S.mode === 'on';
    var can = typeof Notification !== 'undefined', desk = can && O.desktop.on(), denied = can && Notification.permission === 'denied';
    ui.desktop.hidden = phone;
    text(ui.desk, !can ? 'This browser can\'t show notifications.'
      : denied ? 'Notifications are blocked by the browser. Allow them in its settings.'
      : (desk ? 'On' : 'Off') + '. A notification on this computer when the open session needs you and you are looking at something else.');
    ui.deskGo.hidden = !can || denied;
    text(ui.deskGo, desk ? 'Turn off' : 'Turn on');

    ui.phone.hidden = S.mode === 'disabled';
    text(ui.state, m[0]);
    ui.steps.hidden = S.mode !== 'ios' || !S.host;
    ui.go.hidden = !m[1]; text(ui.go, late && m[2] === turnOn ? 'Try again' : m[1] || '');
    ui.test.hidden = ui.remove.hidden = !on;
    ui.all.hidden = S.devices < (on ? 2 : 1); // alone, this device has its own button
    text(ui.all, !sure ? 'Remove all' : S.devices > 1 ? 'Yes, remove all ' + S.devices : 'Yes, remove it');

    ui.link.hidden = S.mode === 'disabled' || S.host === null || phone;
    ui.copy.hidden = ui.qr.hidden = !S.host;
    text(ui.linkSay, !S.host ? NO_ACCESS
      : 'Point the phone\'s camera at this code, with Tailscale on. The code and the link hold your key, so show them to nobody else.');
    if (S.host && !ui.link.hidden) drawCode(); else ui.qr.textContent = '';
    // The button that was clicked may be gone.
    if (had && ui.dialog.contains(had) && had.closest('[hidden]')) ui.said.focus();
  }

  function init(opts) { O = opts; }
  function open(opener) {
    if (!O || !O.available()) return; // the demo, a replay, or a page no cockpit sent
    if (!ui) build();
    if (ui.dialog.hasAttribute('open')) return;
    from = opener || document.activeElement; giveBack = true; sure = late = false;
    if (!busy) { say(''); S = Object.assign({}, S, { mode: 'loading', devices: 0, host: null }); }
    render();
    ui.dialog.showModal(); ui.title.focus();
    if (!busy) load();
  }

  root.CockpitAlerts = { init: init, open: open, live: live };
})(window);
