'use strict';
// A stub browser for the cockpit page: runs core.js, gantt.js and page.js in a vm over the real markup of
// index.html, with just enough DOM to read back what was drawn. An id the markup lacks is null, as in a
// browser. Promises settle at once, so a test needs no waiting.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const WEB = path.join(__dirname, '..', '..', 'mission-cockpit', 'web');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#96': '`' };
const decode = s => s.replace(/&(amp|lt|gt|quot|#39|#96);/g, (_, e) => ENT[e]);
const encode = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const VOID = /^(meta|link|input|br|img|hr)$/;

function parse(html, parent) {
  const re = /<!--[\s\S]*?-->|<!\w[^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|[^<]+|</g;
  let at = parent, m;
  while ((m = re.exec(html))) {
    if (!m[2]) { if (m[0][1] !== '!') at.nodes.push(decode(m[0])); continue; }
    if (m[1]) { let up = at; while (up && up !== parent && up.tag !== m[2]) up = up.parentNode; if (up && up !== parent) at = up.parentNode; continue; }
    const el = new El(m[2], at.doc);
    for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) el.attrs[a[1]] = decode(a[2] || '');
    el.parentNode = at; at.nodes.push(el);
    if (/^(script|style)$/.test(el.tag)) { const end = html.indexOf('</' + el.tag, re.lastIndex); el.nodes.push(html.slice(re.lastIndex, end)); re.lastIndex = html.indexOf('>', end) + 1; }
    else if (!m[4] && !VOID.test(el.tag)) at = el;
  }
}

// One compound selector: tag, #id, .class, [attr], [attr="v"], :not(.class).
function matches(el, sel) {
  const not = [...sel.matchAll(/:not\(([^)]*)\)/g)].map(m => m[1]), rest = sel.replace(/:not\([^)]*\)/g, '');
  if (not.some(n => matches(el, n))) return false;
  return (rest.match(/[#.]?[\w-]+|\[[^\]]*\]/g) || []).every(p => {
    if (p[0] === '#') return el.id === p.slice(1);
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '[') { const a = /\[([\w-]+)(?:="([^"]*)")?\]/.exec(p); return a[1] in el.attrs && (a[2] === undefined || el.attrs[a[1]] === a[2]); }
    return el.tag === p;
  });
}
function fits(el, sel) {
  return sel.split(',').some(one => {
    const parts = one.trim().split(/\s*>\s*|\s+/);
    if (!matches(el, parts.pop())) return false;
    let up = el.parentNode;
    while (parts.length) { while (up && !matches(up, parts[parts.length - 1])) up = up.parentNode; if (!up) return false; parts.pop(); up = up.parentNode; }
    return true;
  });
}

class El {
  constructor(tag, doc) {
    Object.assign(this, { tag, doc, attrs: {}, parentNode: null, style: {}, on: {}, value: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0, clientWidth: 1200, offsetLeft: 0, offsetWidth: 0 });
    this._nodes = []; this.pending = this.drawn = null; this.writes = 0;
    // With motion on: each animation is kept in doc.motion, and lasts until a test calls its onfinish.
    if (doc.motion) this.animate = frames => { const a = { el: this, frames, cancel() {} }; doc.motion.push(a); return a; };
    const has = () => (this.attrs.class || '').split(/\s+/).filter(Boolean);
    const set = l => { this.attrs.class = l.join(' '); };
    this.classList = { contains: c => has().includes(c), add: c => { if (!has().includes(c)) set(has().concat(c)); }, remove: c => set(has().filter(x => x !== c)),
      toggle: (c, f) => { const want = f === undefined ? !has().includes(c) : !!f; this.classList[want ? 'add' : 'remove'](c); return want; } };
  }
  // A string set as innerHTML is parsed only when something looks inside it.
  get nodes() { if (this.pending != null) { const h = this.pending; this.pending = null; this._nodes = []; parse(h, this); } return this._nodes; }
  get children() { return this.nodes.filter(n => n instanceof El); }
  get firstChild() { return this.nodes[0] || null; }
  get nextSibling() { const s = this.parentNode ? this.parentNode.nodes : []; return s[s.indexOf(this) + 1] || null; }
  get isConnected() { let e = this; while (e.parentNode) e = e.parentNode; return e.tag === '#root'; }
  get ownerDocument() { return this.doc; }
  get id() { return this.attrs.id || ''; } set id(v) { this.attrs.id = String(v); }
  get className() { return this.attrs.class || ''; } set className(v) { this.attrs.class = String(v); }
  get title() { return this.attrs.title || ''; } set title(v) { this.attrs.title = String(v); }
  get hidden() { return 'hidden' in this.attrs; } set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get innerHTML() { return this.pending != null ? this.pending : this._nodes.map(n => (n instanceof El ? n.outerHTML : encode(n))).join(''); }
  set innerHTML(v) { this.writes++; this.doc.lost(this); this.pending = this.drawn = String(v); }
  get outerHTML() { return '<' + this.tag + Object.keys(this.attrs).map(k => ` ${k}="${encode(this.attrs[k]).replace(/"/g, '&quot;')}"`).join('') + '>' + this.innerHTML + '</' + this.tag + '>'; }
  get textContent() { return this.nodes.map(n => (n instanceof El ? n.textContent : n)).join(''); }
  set textContent(v) { this.writes++; this.doc.lost(this); this.pending = null; this._nodes = v === '' ? [] : [String(v)]; }
  insertAdjacentHTML(_, html) { const box = new El('div', this.doc); parse(html, box); box.nodes.slice().forEach(n => { if (n instanceof El) this.appendChild(n); else this.nodes.push(n); }); }
  insertBefore(n, ref) {
    n.remove(); // as in a browser, moving an element takes the focus out of it
    const at = ref ? this.nodes.indexOf(ref) : this.nodes.length;
    if (at < 0) throw new Error('insertBefore: not a child');
    this.nodes.splice(at, 0, n); n.parentNode = this; this.drawn = null; return n;
  }
  appendChild(n) { return this.insertBefore(n, null); }
  removeChild(n) { n.remove(); return n; }
  // Out of the page an element loses its scroll. What is not parsed yet never had one.
  unscroll() { this.scrollTop = 0; if (this.pending == null) this._nodes.forEach(n => { if (n instanceof El) n.unscroll(); }); }
  remove() { if (!this.parentNode) return; this.unscroll(); this.doc.lost(this, true); const s = this.parentNode.nodes; s.splice(s.indexOf(this), 1); this.parentNode = null; }
  *all() { for (const c of this.children) { yield c; yield* c.all(); } }
  querySelectorAll(sel) { return [...this.all()].filter(e => fits(e, sel)); }
  querySelector(sel) { for (const e of this.all()) if (fits(e, sel)) return e; return null; }
  closest(sel) { let e = this; while (e && !fits(e, sel)) e = e.parentNode; return e || null; }
  contains(e) { while (e && e !== this) e = e.parentNode; return !!e; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  // Runs the handlers here and up the tree, like a bubbling event.
  emit(type, ev) {
    let stop = false; const e = Object.assign({ target: this, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() { stop = true; } }, ev);
    for (let n = this; n && !stop; n = n.parentNode) (n.on[type] || []).forEach(fn => fn.call(n, e));
  }
  click() { this.emit('click'); }
  focus() { this.doc.activeElement = this; }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = null; }
  select() {} scrollIntoView() {} setSelectionRange() {}
  showModal() { this.attrs.open = ''; } close() { if (!('open' in this.attrs)) return; delete this.attrs.open; this.emit('close'); }
  // Every block stacks: an element is as tall as its children, a line of text 20 px. Enough to see a chart move.
  get offsetHeight() {
    if (this.hidden) return 0;
    if (this.drawn != null) return this.drawn ? 20 * (1 + (this.drawn.match(/<li/g) || []).length) : 0;
    return this.children.length ? this.children.reduce((n, c) => n + c.offsetHeight, 0) : this._nodes.length ? 20 : this.classList.contains('bar-slot') ? 40 : 0;
  }
  get offsetTop() {
    if (!this.parentNode || this.id === 'rows') return 0;
    const s = this.parentNode.children;
    return s.slice(0, s.indexOf(this)).reduce((n, c) => n + c.offsetHeight, 0) + this.parentNode.offsetTop;
  }
  getBoundingClientRect() { return { left: 0, top: this.doc.motion ? this.offsetTop : 0, bottom: 0, width: 0, height: 0 }; }
}

// A thenable that runs its callbacks at once. It does not catch: a throw in the page fails the test.
function now(value) {
  if (value && typeof value.then === 'function') return value;
  const p = { then: fn => now(fn(value)), catch: () => p };
  return p;
}

// A fetch that failed: then() is skipped, catch() runs.
const failed = { then: () => failed, catch: fn => now(fn(new Error('no server'))) };

// events: what the stream's init carries. path: the page's location.pathname.
// health: false is a host with no cockpit behind it (GitHub Pages); up() brings one back.
// key: the saved page key, or null for a browser that never got one.
// store: what localStorage already holds. phone: a narrow screen. search: the page's location.search.
// motion: true is a browser without Reduce Motion; what moved is in doc.motion.
// api: (path, options) => [status, body], for every request but the health check and the session list.
// browser: the page's navigator, Notification and PushManager, for a test that needs them.
function openPage({ browser = {}, api = null, motion = false, phone = false, search = '', events = [], path: pathname = '/', protocol = 'http:', hostname = '127.0.0.1', health = true, key = 'a'.repeat(64), store: saved = {} } = {}) {
  const doc = { activeElement: null, hidden: false, title: '', on: {}, motion: motion ? [] : null };
  doc.lost = (el, self) => { const a = doc.activeElement; if (a && (self || a !== el) && el.contains(a)) doc.activeElement = null; };
  const root = new El('#root', doc);
  parse(fs.readFileSync(path.join(WEB, 'index.html'), 'utf8'), root);
  const byId = {}; // ids are looked up on every frame: remember where each one was
  const $ = id => { if (byId[id] && root.contains(byId[id])) return byId[id]; return (byId[id] = root.querySelector('#' + id)); };
  Object.assign(doc, {
    getElementById: $, createTextNode(s) { const e = new El('#text', doc); e.nodes.push(String(s)); return e; }, createElement: tag => new El(tag, doc), querySelector: s => root.querySelector(s), querySelectorAll: s => root.querySelectorAll(s),
    addEventListener(type, fn) { (doc.on[type] = doc.on[type] || []).push(fn); }, removeEventListener(type, fn) { doc.on[type] = (doc.on[type] || []).filter(f => f !== fn); }, hasFocus: () => true,
    body: root.querySelector('body'), documentElement: root.querySelector('html')
  });
  const store = Object.assign(key ? { 'cockpit-key': key } : {}, saved);
  const timers = [];
  const storage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  const calls = [];
  let ahead = 0, ids = 0; // how far advance() has moved the page's clock; timers handed out
  const streams = [], frames = [], intervals = [], winOn = {};
  class EventSource {
    constructor(url) { this.url = url; this.readyState = 1; this.on = {}; streams.push(this); }
    addEventListener(type, fn) { this.on[type] = fn; }
    emit(type, data) { this.on[type]({ data: JSON.stringify(data) }); }
    init(extra) { this.emit('init', Object.assign({ events, opts: {} }, extra)); }
    close() { this.readyState = 2; }
  }
  // A browser's history: entries of {url, state}; go() moves at once, where a browser takes a moment.
  const at = { pathname, search, hash: '' }, entries = [{ url: pathname + search, state: null }];
  let entry = 0;
  const address = url => { const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url); Object.assign(ctx.location, { pathname: m[1], search: m[2] || '', hash: m[3] || '' }); };
  const history = {
    get state() { return entries[entry].state; }, get length() { return entries.length; },
    replaceState(state, _, url) { entries[entry] = { url, state }; address(url); },
    pushState(state, _, url) { entries.splice(++entry, Infinity, { url, state }); address(url); },
    go(by) { if (!by || !entries[entry + by]) return; entry += by; address(entries[entry].url); (winOn.popstate || []).forEach(fn => fn({ state: entries[entry].state })); },
    back() { this.go(-1); }, forward() { this.go(1); }
  };
  const answers = { '/api/health': { app: 'mission-cockpit' }, '/api/sessions': [] };
  const ctx = {
    document: doc,
    location: { protocol, hostname, ...at },
    localStorage: storage, sessionStorage: storage, history, navigator: {},
    matchMedia: q => ({ matches: (!motion && /reduced-motion/.test(q)) || (phone && /max-width:(720|1049)px/.test(q)), addEventListener() {} }),
    fetch: (url, o = {}) => {
      if (!health) return failed;
      const at = url.split('?')[0], known = at in answers;
      if (!known) calls.push({ url, method: o.method || 'GET', headers: o.headers || {}, body: o.body && JSON.parse(o.body) });
      const [status, body] = known ? [200, answers[at]] : api ? api(url, o) : [404, {}];
      return now({ status, ok: status === 200, json: () => now(body == null ? body : JSON.parse(JSON.stringify(body))) });
    },
    performance: { now: () => Date.now() + ahead },
    getSelection: () => ({ isCollapsed: true, anchorNode: null, focusNode: null, toString: () => '' }),
    EventSource, addEventListener(type, fn) { (winOn[type] = winOn[type] || []).push(fn); }, innerWidth: 1600, innerHeight: 900,
    requestAnimationFrame: fn => { frames.push(fn); },
    setInterval: fn => intervals.push(fn), clearInterval() {}, setTimeout: (fn, ms) => { timers.push({ fn, ms, at: ahead + (ms || 0), id: ++ids }); return ids; },
    clearTimeout: id => { const t = timers.find(x => x.id === id); if (t) t.fn = () => {}; },
    atob, TextEncoder, ...browser
  };
  ctx.window = ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext('(ahead => { const real = Date.now; Date.now = () => real() + ahead(); })', ctx)(() => ahead);
  for (const s of root.querySelectorAll('script')) vm.runInContext(fs.readFileSync(path.join(WEB, s.getAttribute('src')), 'utf8'), ctx, { filename: s.getAttribute('src') });
  const frame = () => frames.splice(0).forEach(fn => fn());
  frame(); // the browser draws the empty page before the stream answers
  return {
    $, doc, store, streams, win: ctx, calls, page: ctx.CockpitPage, frame, timers, get stream() { return streams[0]; },
    tick() { intervals.forEach(fn => fn()); frame(); },
    up() { health = true; },
    // An event on window; says whether a handler prevented it.
    emitWin(type, ev) { let held = false; (winOn[type] || []).forEach(fn => fn({ preventDefault() { held = true; }, ...ev })); return held; },
    // Move the page's clock on, running what falls due in order. Its intervals run once, at the end.
    advance(ms) {
      const end = ahead + ms;
      for (;;) {
        const t = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!t) break;
        timers.splice(timers.indexOf(t), 1); ahead = Math.max(ahead, t.at); t.fn();
      }
      ahead = end; this.tick();
    },
    // Run the pending timeouts of one length, e.g. the page's retry.
    fire(ms) { timers.filter(t => t.ms === ms).forEach(t => { timers.splice(timers.indexOf(t), 1); t.fn(); }); frame(); }
  };
}

module.exports = { openPage };
