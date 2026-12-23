'use strict';
// A stub browser for the cockpit page: runs core.js, gantt.js and page.js in a vm, with just enough
// DOM to read back what was drawn. Promises settle at once, so a test needs no waiting.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const WEB = path.join(__dirname, '..', '..', 'mission-cockpit', 'web');

function element(id) {
  let own = '';
  const attrs = {}, classes = new Set(), on = {};
  let parent = null;
  const el = {
    id, children: [], style: {}, textContent: '', className: '', title: '', value: '', hidden: false,
    scrollTop: 0, scrollHeight: 0, clientHeight: 0, clientWidth: 1200,
    get innerHTML() { return own + el.children.map(c => c.innerHTML).join(''); },
    set innerHTML(v) { own = String(v); },
    insertAdjacentHTML(_, html) { own += html; },
    // Only '.empty', the one child the page looks up in a container it filled with a string.
    querySelector(sel) { return sel === '.empty' && /class="empty"/.test(own) ? { remove() { own = own.replace(/<div class="empty"[\s\S]*<\/div>/, ''); } } : null; },
    querySelectorAll: () => [],
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute: k => (k in attrs ? attrs[k] : null),
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle: (c, f) => { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); } },
    addEventListener(type, fn) { (on[type] = on[type] || []).push(fn); },
    emit(type, ev) { (on[type] || []).forEach(fn => fn.call(el, ev)); },
    contains: () => false, closest: () => null, appendChild() {}, removeChild() {}, remove() {}, focus() {}, select() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, width: 0, height: 0 }),
    get parentNode() { return parent || (parent = element(id + '-parent')); }
  };
  return el;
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
function openPage({ events = [], path: pathname = '/', protocol = 'http:', hostname = '127.0.0.1', health = true, key = 'a'.repeat(64) } = {}) {
  const els = {}, $ = id => els[id] || (els[id] = element(id));
  $('gantt-wrap').children.push($('gantt'));
  $('favicon').setAttribute('href', "data:image/svg+xml,%3Csvg%3E%3C/svg%3E");
  const store = key ? { 'cockpit-key': key } : {};
  const timers = [];
  const storage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const streams = [], frames = [], intervals = [];
  class EventSource {
    constructor(url) { this.url = url; this.readyState = 1; this.on = {}; streams.push(this); }
    addEventListener(type, fn) { this.on[type] = fn; }
    emit(type, data) { this.on[type]({ data: JSON.stringify(data) }); }
    init(extra) { this.emit('init', Object.assign({ events, opts: {} }, extra)); }
    close() { this.readyState = 2; }
  }
  const answers = { '/api/health': { app: 'mission-cockpit' }, '/api/sessions': [] };
  const ctx = {
    document: {
      getElementById: $, createElement: element, querySelector: () => null, querySelectorAll: () => [],
      addEventListener() {}, hasFocus: () => true, hidden: false, activeElement: null, title: '',
      body: element('body'), documentElement: element('html')
    },
    location: { protocol, hostname, pathname, search: '', hash: '' },
    localStorage: storage, sessionStorage: storage, history: { replaceState() {} }, navigator: {},
    matchMedia: q => ({ matches: /reduced-motion/.test(q), addEventListener() {} }),
    fetch: url => (health ? now({ status: 200, json: () => now(answers[url.split('?')[0]]) }) : failed),
    EventSource, addEventListener() {}, innerWidth: 1600, innerHeight: 900,
    requestAnimationFrame: fn => { frames.push(fn); },
    setInterval: fn => intervals.push(fn), clearInterval() {}, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {}
  };
  ctx.window = ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of ['core.js', 'gantt.js', 'page.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, { filename: f });
  const frame = () => frames.splice(0).forEach(fn => fn());
  frame(); // the browser draws the empty page before the stream answers
  return {
    $, timers, get stream() { return streams[0]; },
    tick() { intervals.forEach(fn => fn()); frame(); },
    up() { health = true; },
    // Run the pending timeouts of one length, e.g. the page's retry.
    fire(ms) { timers.filter(t => t.ms === ms).forEach(t => { timers.splice(timers.indexOf(t), 1); t.fn(); }); frame(); }
  };
}

module.exports = { openPage };
