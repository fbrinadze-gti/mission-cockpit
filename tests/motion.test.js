'use strict';
// web/motion.js in a small DOM, loaded the way tests/reply.test.js loads its cards.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'motion.js'), 'utf8');

const one = (el, s) => (s[0] === '.' ? el.className.split(' ').includes(s.slice(1))
  : s[0] === '[' ? s.slice(1, -1) in el.attrs : el.tag === s.replace(/\[.*/, '') && (!s.includes('[') || s.slice(s.indexOf('[') + 1, -1) in el.attrs));

class El {
  constructor(tag, doc) { Object.assign(this, { tag, doc, childNodes: [], parentNode: null, attrs: {}, on: {}, className: '', style: {}, disabled: false, top: 0, anims: [] }); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  get children() { return this.childNodes; }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = this.doc.body; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f, capture) { (this.on[t] = this.on[t] || []).push({ f, capture }); }
  removeEventListener(t, f) { this.on[t] = (this.on[t] || []).filter(x => x.f !== f); }
  appendChild(c) { c.remove(); c.parentNode = this; this.childNodes.push(c); return c; }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(c => c !== this); this.parentNode = null; }
  contains(x) { for (; x; x = x.parentNode) if (x === this) return true; return false; }
  get isConnected() { return this.doc.body.contains(this); }
  get all() { return [this, ...this.childNodes.flatMap(c => c.all)]; }
  closest(sel) { for (let x = this; x; x = x.parentNode) if (sel.split(',').some(s => one(x, s))) return x; return null; }
  querySelectorAll(sel) { return this.all.slice(1).filter(e => sel.split(',').some(s => one(e, s))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() { this.doc.activeElement = this; this.doc.fire('focusin', this); }
  setPointerCapture(id) { this.captured = id; }
  getBoundingClientRect() { return { top: this.top, left: 0, width: 400 }; }
  animate(frames, o) { const a = { frames, ...o, cancelled: false, cancel() { this.cancelled = true; }, finish() { if (this.onfinish) this.onfinish(); } }; this.anims.push(a); return a; }
}

function load(media = {}) {
  const doc = { on: {} }, watchers = [];
  doc.addEventListener = El.prototype.addEventListener; doc.removeEventListener = El.prototype.removeEventListener;
  doc.createElement = t => new El(t, doc);
  doc.body = doc.activeElement = new El('body', doc);
  // an event from a target up to the document; returns it, to see what was stopped
  doc.fire = (type, target, more) => {
    const e = { type, target, button: 0, detail: 1, pointerId: 1, isPrimary: true, timeStamp: 0, stopped: false, prevented: false, ...more,
      stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    const chain = [];
    for (let x = target; x; x = x.parentNode) chain.push(x);
    chain.push(doc);
    const run = (n, capture) => (n.on[type] || []).filter(l => !!l.capture === capture).forEach(l => l.f(e));
    for (let i = chain.length - 1; i >= 0 && !e.stopped; i--) run(chain[i], true);
    for (let i = 0; i < chain.length && !e.stopped; i++) run(chain[i], false);
    return e;
  };
  const ctx = { document: doc, matchMedia: q => ({ matches: !!(/reduced-motion/.test(q) ? media.calm : /min-width: ?1050px/.test(q) && media.wide) }),
    MutationObserver: class { constructor(f) { this.f = f; } observe() { watchers.push(this.f); } } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'motion.js' });
  const el = (tag, parent = doc.body, attrs = {}) => { const e = parent.appendChild(doc.createElement(tag)); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); return e; };
  return { M: ctx.CockpitMotion, doc, el, media, redrawn: () => watchers.forEach(f => f()) };
}

/* ---------- sheet ---------- */
function sheet(media, guard, onClose) {
  const p = load(media), opener = p.el('button'), content = p.doc.createElement('div');
  const first = p.el('button', content), text = p.el('textarea', content), off = p.el('button', content), last = p.el('button', content);
  off.disabled = true;
  opener.focus();
  const closed = []; // for each onClose call: was the content still in the document?
  const handle = p.M.sheet(content, opener, { guard, onClose: () => { closed.push(content.isConnected); if (onClose) onClose(); } });
  const part = c => p.doc.body.childNodes.find(e => e.className === c);
  const box = part('sheet'), scrim = part('sheet-scrim');
  const open = () => !!part('sheet') && part('sheet').style.pointerEvents !== 'none';
  const done = () => [box, scrim].forEach(e => e.anims.slice(-1).forEach(a => a.finish()));
  const pull = (y, ms = 1000) => {
    const grab = box.childNodes[0];
    p.doc.fire('pointerdown', grab, { clientX: 100, clientY: 100 });
    p.doc.fire('pointermove', grab, { clientX: 100, clientY: 100 + y, timeStamp: ms });
    p.doc.fire('pointerup', grab, { clientX: 100, clientY: 100 + y, timeStamp: ms });
  };
  return { ...p, opener, content, first, text, off, last, handle, box, scrim, open, done, pull, part, closed };
}
const escape = s => s.doc.fire('keydown', s.doc.activeElement, { key: 'Escape' });

test('a sheet is a modal dialog that takes focus and closes on Escape, giving focus back', () => {
  const s = sheet();
  assert.equal(s.box.getAttribute('role'), 'dialog');
  assert.equal(s.box.getAttribute('aria-modal'), 'true');
  assert.ok(s.box.contains(s.content));
  assert.equal(s.doc.activeElement, s.first);
  let seen = 0;
  s.doc.addEventListener('keydown', () => seen++);
  escape(s);
  assert.ok(!s.open());
  assert.equal(s.doc.activeElement, s.opener);
  assert.equal(seen, 0, 'the page\'s own Escape does not also run');
  s.done();
  assert.equal(s.part('sheet'), undefined);
  assert.equal(s.part('sheet-scrim'), undefined);
  escape(s);
  assert.equal(seen, 1, 'the sheet\'s listeners are gone');
});
test('a press outside closes; a press inside does not', () => {
  const s = sheet();
  s.doc.fire('click', s.text);
  assert.ok(s.open());
  s.doc.fire('click', s.scrim);
  assert.ok(!s.open());
  assert.equal(s.doc.activeElement, s.opener);
});
test('a pull of 110 px closes; a shorter one springs back; a flick closes', () => {
  const s = sheet();
  s.pull(109);
  assert.ok(s.open());
  assert.equal(s.box.style.translate, '');
  assert.equal(s.box.anims.at(-1).frames[0].translate, '0 109px');
  s.pull(110);
  assert.ok(!s.open());
  assert.equal(s.doc.activeElement, s.opener);
  const f = sheet();
  f.pull(60, 50);
  assert.ok(!f.open());
});
test('focus stays inside while the sheet is open', () => {
  const s = sheet();
  const tab = shiftKey => s.doc.fire('keydown', s.doc.activeElement, { key: 'Tab', shiftKey });
  assert.ok(tab(true).prevented);
  assert.equal(s.doc.activeElement, s.last, 'back from the first goes to the last');
  assert.ok(tab(false).prevented);
  assert.equal(s.doc.activeElement, s.first);
  assert.ok(!tab(false).prevented, 'in the middle the browser moves it');
  s.opener.focus();
  assert.equal(s.doc.activeElement, s.first, 'focus that gets out is brought back');
});
test('the guard is asked before every dismissal and can refuse; close() does not ask', () => {
  let typed = true, asked = 0;
  const s = sheet({}, () => { asked++; return !typed; });
  escape(s); s.doc.fire('click', s.scrim); s.pull(200);
  assert.equal(asked, 3);
  assert.ok(s.open());
  assert.equal(s.box.style.translate, '', 'a refused pull springs back');
  typed = false; escape(s);
  assert.ok(!s.open());
  const sent = sheet({}, () => false);
  sent.handle.close(); sent.handle.close();
  assert.ok(!sent.open());
  assert.equal(sent.doc.activeElement, sent.opener);
});
test('one sheet at a time', () => {
  const s = sheet();
  s.M.sheet(s.doc.createElement('div'), s.opener);
  s.done();
  assert.equal(s.doc.body.childNodes.filter(e => e.className === 'sheet').length, 1);
});
test('the sheet rises on a phone and grows on a computer', () => {
  assert.equal(sheet().box.anims[0].duration, 500);
  assert.equal(sheet().box.anims[0].frames[0].translate, '0 100%');
  const wide = sheet({ wide: true }).box.anims[0];
  assert.equal(wide.duration, 420);
  assert.equal(wide.frames[0].scale, '0.94');
});

test('onClose runs once for every way of closing, with the content still in the document', () => {
  for (const leave of [escape, s => s.doc.fire('click', s.scrim), s => s.pull(200), s => s.handle.close(), s => s.M.sheet(s.doc.createElement('div'), s.opener)]) {
    const s = sheet();
    leave(s);
    s.done(); s.handle.close(); s.done();
    assert.deepEqual(s.closed, [true]);
  }
});
test('the content can be moved back by onClose and opened again while the old sheet is fading', () => {
  let s, home;
  s = sheet({}, null, () => home.appendChild(s.content));
  home = s.el('div');
  s.handle.close();
  s.M.sheet(s.content, s.opener, { onClose: () => home.appendChild(s.content) });
  assert.deepEqual(s.closed, [true]);
  s.done();
  assert.equal(s.content.parentNode.className, 'sheet', 'the old sheet does not take it back out of the new one');
});
test('a redrawn opener is found by the function given, at close', () => {
  const p = load(), old = p.el('button'), content = p.doc.createElement('div');
  p.el('button', content);
  let now = old;
  const h = p.M.sheet(content, () => now);
  old.remove();
  now = p.el('button');
  h.close();
  assert.equal(p.doc.activeElement, now);
});
test('with the opener gone, nothing in the fading sheet keeps focus', () => {
  const s = sheet();
  s.opener.remove();
  s.text.focus();
  escape(s);
  assert.equal(s.doc.activeElement, s.doc.body);
  assert.equal(s.box.getAttribute('inert'), '');
});
test('a second sheet asks the first one\'s guard and does not open when refused', () => {
  const s = sheet({}, () => false);
  assert.equal(s.M.sheet(s.doc.createElement('div'), s.opener), null);
  assert.ok(s.open());
  assert.equal(s.doc.body.childNodes.filter(e => e.className === 'sheet').length, 1);
  assert.deepEqual(s.closed, []);
});
test('a second finger or another mouse button does not disturb a pull', () => {
  const s = sheet(), grab = s.box.childNodes[0];
  const at = (type, y, more) => s.doc.fire(type, grab, { clientY: y, timeStamp: 1000, ...more });
  at('pointerdown', 100, { button: 2 });
  at('pointermove', 300);
  assert.equal(s.box.style.translate, undefined, 'a right button does not pull');
  at('pointerdown', 100, { timeStamp: 0 });
  at('pointermove', 150);
  const other = { pointerId: 2, isPrimary: false };
  at('pointerdown', 400, other); at('pointermove', 600, other); at('pointerup', 600, other);
  assert.equal(s.box.style.translate, '0 50px');
  assert.ok(s.open());
  at('pointerup', 150);
  assert.equal(s.box.style.translate, '');
});
test('a cancelled pull springs back and asks nothing', () => {
  let asked = 0;
  const s = sheet({}, () => { asked++; }), grab = s.box.childNodes[0];
  s.doc.fire('pointerdown', grab, { clientY: 100 });
  s.doc.fire('pointermove', grab, { clientY: 300 });
  s.doc.fire('pointercancel', grab, { clientY: 300 });
  assert.equal(s.box.style.translate, '');
  assert.ok(s.open());
  assert.equal(asked, 0);
});
test('after close() during a pull, letting go asks nothing', () => {
  let asked = 0;
  const s = sheet({}, () => { asked++; }), grab = s.box.childNodes[0];
  s.doc.fire('pointerdown', grab, { clientY: 100 });
  s.doc.fire('pointermove', grab, { clientY: 300 });
  s.handle.close();
  s.doc.fire('pointerup', grab, { clientY: 300, timeStamp: 1000 });
  assert.equal(asked, 0);
});
test('Escape that ends an input method composition does not close', () => {
  const s = sheet();
  s.doc.fire('keydown', s.text, { key: 'Escape', isComposing: true });
  assert.ok(s.open());
});
test('the rest of the page is inert while a sheet is open, then as it was', () => {
  const p = load(), app = p.el('div'), already = p.el('div', p.doc.body, { inert: 'was' });
  assert.equal(p.M.sheetOpen(), false);
  const h = p.M.sheet(p.doc.createElement('div'), app);
  assert.equal(p.M.sheetOpen(), true);
  assert.equal(app.getAttribute('inert'), '');
  assert.ok(p.doc.body.childNodes.filter(e => /^sheet/.test(e.className)).every(e => e.getAttribute('inert') === null));
  h.close();
  assert.equal(p.M.sheetOpen(), false);
  assert.equal(app.getAttribute('inert'), null);
  assert.equal(already.getAttribute('inert'), 'was');
});
test('Reduce Motion switched on while a sheet is open closes it at once', () => {
  const s = sheet();
  s.media.calm = true;
  s.handle.close();
  assert.equal(s.part('sheet'), undefined);
  assert.equal(s.part('sheet-scrim'), undefined);
  assert.deepEqual(s.closed, [true]);
});

test('close() on a sheet that is already fading finishes at once', () => {
  const s = sheet();
  escape(s);
  assert.deepEqual(s.closed, []);
  s.handle.close();
  assert.deepEqual(s.closed, [true]);
  assert.equal(s.part('sheet'), undefined);
  s.done();
  assert.equal(s.closed.length, 1);
});
test('a failing onClose leaves no faded sheet behind', () => {
  const s = sheet({}, null, () => { throw new Error('page'); });
  s.handle.close();
  assert.throws(() => s.done(), /page/);
  assert.equal(s.part('sheet'), undefined); assert.equal(s.part('sheet-scrim'), undefined);
});
test('a pull that was never released is dropped by the next one', () => {
  const s = sheet(), grab = s.box.childNodes[0];
  s.doc.fire('pointerdown', grab, { clientY: 100 });
  s.doc.fire('pointermove', grab, { clientY: 150 });
  const next = { pointerId: 7 };
  s.doc.fire('pointerdown', grab, { clientY: 200, ...next });
  s.doc.fire('pointermove', grab, { clientY: 330, ...next });
  assert.equal(s.box.style.translate, '0 130px');
  s.doc.fire('pointerup', grab, { clientY: 330, timeStamp: 1000, ...next });
  assert.ok(!s.open());
});

/* ---------- swap and glide ---------- */
test('swap fades and rises in 420 ms', () => {
  const p = load(), d = p.el('div');
  p.M.swap(d);
  assert.equal(d.anims[0].duration, 420);
  assert.equal(d.anims[0].easing, 'cubic-bezier(0.32, 0.72, 0, 1)');
  assert.equal(d.anims[0].frames[0].opacity, 0);
});
test('glide moves rows from old place to new, through rows added, removed and moved', () => {
  const p = load(), list = p.el('div');
  const rows = keys => { list.childNodes.slice().forEach(c => c.remove()); return keys.map((k, i) => { const r = p.el('div', list, { 'data-key': k }); r.top = i * 50; return r; }); };
  rows(['a', 'b', 'constructor']);
  let now;
  p.M.glide(list, () => (now = rows(['constructor', 'new', 'a', 'toString'])));
  assert.deepEqual(now.map(r => r.anims.map(a => a.frames[0].transform)), [['translateY(100px)'], [], ['translateY(-100px)'], []]);
  assert.equal(now[0].anims[0].duration, 500);
  // nodes that are kept: an unfinished glide is cancelled before the new place is measured
  p.M.glide(list, () => {});
  assert.ok(now[0].anims[0].cancelled);
});

/* ---------- swipes ---------- */
function swiping(opts) {
  const p = load(opts), app = p.el('div'), calls = [];
  const row = p.el('div', app, { 'data-swipe': 's1' }), answer = p.el('button', row);
  const later = p.el('button', app, { 'data-later': 's1' });
  const page = p.el('div', app, { 'data-back': '' }), inPage = p.el('button', page);
  later.addEventListener('click', () => calls.push('later'));
  p.M.swipes(app, { back: () => calls.push('back') });
  const drag = (target, dx, dy = 0, from = 200, ms = 1000) => {
    p.doc.fire('pointerdown', target, { clientX: from, clientY: 100 });
    const moved = p.doc.fire('pointermove', target, { clientX: from + dx, clientY: 100 + dy, timeStamp: ms });
    p.doc.fire('pointerup', target, { clientX: from + dx, clientY: 100 + dy, timeStamp: ms });
    return moved;
  };
  let pressed = 0;
  answer.addEventListener('click', () => pressed++);
  const press = (t, more) => p.doc.fire('click', t, more); // the click alone, as one that ends a drag
  const tap = t => { p.doc.fire('pointerdown', t, { clientX: 200, clientY: 100 }); p.doc.fire('pointerup', t, { clientX: 200, clientY: 100 }); return press(t); };
  return { ...p, app, row, answer, later, page, inPage, calls, drag, press, tap, pressed: () => pressed };
}

test('swiping a row left shows Later, and pressing Later sets it aside', () => {
  const p = swiping();
  p.drag(p.row, -60);
  assert.equal(p.row.style.transform, 'translateX(-88px)');
  assert.deepEqual(p.calls, [], 'the swipe itself sets nothing aside');
  p.tap(p.later);
  assert.deepEqual(p.calls, ['later']);
  assert.equal(p.row.style.transform, '');
  p.drag(p.row, -30);
  assert.equal(p.row.style.transform, '', 'too short');
});
test('a swipe that turns vertical lets the page scroll', () => {
  const p = swiping();
  p.doc.fire('pointerdown', p.row, { clientX: 200, clientY: 100 });
  p.doc.fire('pointermove', p.row, { clientX: 190, clientY: 140 });
  p.doc.fire('pointermove', p.row, { clientX: 60, clientY: 140 }); // the same finger, sideways after all
  p.doc.fire('pointerup', p.row, { clientX: 60, clientY: 140 });
  assert.equal(p.row.style.transform, undefined);
  assert.equal(p.row.captured, undefined);
  assert.equal(p.app.captured, undefined);
  p.press(p.answer);
  assert.equal(p.pressed(), 1, 'even the click that ends it is not swallowed');
});
test('a button under a swipe is not pressed', () => {
  const p = swiping();
  p.drag(p.answer, -70);
  assert.ok(p.press(p.answer).prevented);
  assert.equal(p.pressed(), 0);
  assert.ok(p.tap(p.answer).prevented, 'a tap on the open row only closes it');
  assert.equal(p.row.style.transform, '');
  p.tap(p.answer);
  assert.equal(p.pressed(), 1);
  p.drag(p.answer, -70);
  p.press(p.answer, { detail: 0 });
  assert.equal(p.pressed(), 1, 'the keyboard closes the open row first too');
});
test('swiping from the left edge goes back', () => {
  const p = swiping();
  p.drag(p.inPage, 200, 0, 200);
  assert.deepEqual(p.calls, [], 'not from the middle');
  p.drag(p.inPage, 100, 0, 10);
  assert.deepEqual(p.calls, [], 'too short and slow');
  p.drag(p.inPage, 150, 0, 10);
  assert.deepEqual(p.calls, ['back']);
  assert.equal(p.page.style.transform, '');
  assert.equal(p.page.style.transition, '');
  assert.ok(p.press(p.inPage).prevented);
});
test('no swipes on a computer', () => {
  const p = swiping({ wide: true });
  p.drag(p.row, -80); p.drag(p.inPage, 300, 0, 10);
  assert.equal(p.row.style.transform, undefined);
  assert.deepEqual(p.calls, []);
});

test('a second finger leaves a swipe and an edge drag alone', () => {
  const other = { pointerId: 2, isPrimary: false };
  for (const [target, x, end] of [['row', 200, -60], ['inPage', 10, 150]]) {
    const p = swiping(), el = target === 'row' ? p.row : p.page;
    p.doc.fire('pointerdown', p[target], { clientX: x, clientY: 100 });
    p.doc.fire('pointermove', p[target], { clientX: x + end, clientY: 100, timeStamp: 1000 });
    const held = el.style.transform;
    p.doc.fire('pointerdown', p[target], { clientX: 5, clientY: 100, ...other });
    p.doc.fire('pointermove', p[target], { clientX: 300, clientY: 100, ...other });
    p.doc.fire('pointerup', p[target], { clientX: 300, clientY: 100, ...other });
    assert.equal(el.style.transform, held);
    p.doc.fire('pointerup', p[target], { clientX: x + end, clientY: 100, timeStamp: 1000 });
    assert.equal(el.style.transform, target === 'row' ? 'translateX(-88px)' : '');
    assert.deepEqual(p.calls, target === 'row' ? [] : ['back']);
  }
});
test('a swipe or edge drag that was never released is dropped by the next primary pointer', () => {
  const p = swiping();
  for (const [t, el, x, dx] of [[p.row, p.row, 200, -60], [p.inPage, p.page, 10, 150]]) {
    p.doc.fire('pointerdown', t, { clientX: x, clientY: 100 });
    p.doc.fire('pointermove', t, { clientX: x + dx, clientY: 100 });
    assert.notEqual(el.style.transform, '');
    p.doc.fire('pointerdown', p.answer, { clientX: 200, clientY: 100, pointerId: 9 });
    assert.equal(el.style.transform, '', 'back in its place');
    p.doc.fire('pointermove', p.answer, { clientX: 130, clientY: 100, pointerId: 9 });
    p.doc.fire('pointerup', p.answer, { clientX: 130, clientY: 100, pointerId: 9, timeStamp: 1000 });
    assert.equal(p.row.style.transform, 'translateX(-88px)', 'and the new one works');
    p.tap(p.row);
  }
  assert.deepEqual(p.calls, []);
});
test('slide moves each bar from its old place and width to the new one, at once under Reduce Motion', () => {
  const draw = (p, svg, at) => { svg.childNodes.slice().forEach(c => c.remove()); return Object.entries(at).map(([k, [x, width]]) => p.el('rect', svg, { 'data-bar': k, x, width })); };
  const p = load(), svg = p.el('svg');
  draw(p, svg, { 'a:past': [10, 50] });
  const [a, b] = p.M.slide(svg, () => draw(p, svg, { 'a:past': [100, 5], 'b:past': [30, 9] }));
  assert.equal(JSON.stringify(a.anims[0].frames), JSON.stringify([{ x: '10px', width: '50px' }, { x: '100px', width: '5px' }]));
  assert.equal(a.anims[0].duration, 500);
  assert.equal(b.anims.length, 0, 'a bar that was not there just appears');
  const c = load({ calm: true }), s = c.el('svg');
  draw(c, s, { 'a:past': [10, 50] });
  assert.equal(c.M.slide(s, () => draw(c, s, { 'a:past': [100, 5] }))[0].anims.length, 0);
});
test('a cancelled swipe puts the row or page back and does nothing', () => {
  const p = swiping();
  for (const [t, x, dx] of [[p.row, 200, -80], [p.inPage, 10, 300]]) {
    p.doc.fire('pointerdown', t, { clientX: x, clientY: 100 });
    p.doc.fire('pointermove', t, { clientX: x + dx, clientY: 100 });
    p.doc.fire('pointercancel', t, { clientX: x + dx, clientY: 100 });
  }
  assert.equal(p.row.style.transform, '');
  assert.equal(p.page.style.transform, '');
  assert.deepEqual(p.calls, []);
});
test('a redraw keeps the Later row open, found by its key', () => {
  const p = swiping();
  p.drag(p.row, -60);
  p.row.remove();
  const row = p.el('div', p.app, { 'data-swipe': 's1' });
  p.redrawn();
  assert.equal(row.style.transform, 'translateX(-88px)');
  assert.ok(p.tap(row).prevented, 'and a tap still only closes it');
  assert.equal(row.style.transform, '');
  p.redrawn();
  assert.equal(row.style.transform, '', 'a closed row stays closed');
});
test('a row redrawn in the middle of its swipe ends up open', () => {
  const p = swiping();
  p.doc.fire('pointerdown', p.row, { clientX: 200, clientY: 100 });
  p.doc.fire('pointermove', p.row, { clientX: 130, clientY: 100 });
  p.row.remove();
  const row = p.el('div', p.app, { 'data-swipe': 's1' });
  p.redrawn();
  p.doc.fire('pointerup', p.app, { clientX: 130, clientY: 100 });
  assert.equal(row.style.transform, 'translateX(-88px)');
});
test('a press elsewhere closes the open row', () => {
  const p = swiping(), outside = p.el('div');
  for (const t of [p.inPage, outside]) {
    p.drag(p.row, -60);
    p.doc.fire('pointerdown', p.later, { clientX: 300, clientY: 100 });
    assert.equal(p.row.style.transform, 'translateX(-88px)', 'not a press on Later');
    p.doc.fire('pointerdown', t, { clientX: 200, clientY: 300 });
    assert.equal(p.row.style.transform, '');
    p.doc.fire('pointerup', t, { clientX: 200, clientY: 300 });
  }
});

/* ---------- Reduce Motion ---------- */
test('calm() makes each change at once', () => {
  const p = load({ calm: true }), d = p.el('div'), list = p.el('div'), r = p.el('div', list, { 'data-key': 'a' });
  assert.equal(p.M.calm(), true);
  assert.equal(load().M.calm(), false);
  p.M.swap(d);
  let drawn = false;
  p.M.glide(list, () => { drawn = true; r.top = 80; });
  assert.ok(drawn);
  const s = sheet({ calm: true });
  s.pull(50);
  s.handle.close();
  assert.equal(s.part('sheet'), undefined, 'gone at once');
  assert.equal(s.part('sheet-scrim'), undefined);
  assert.deepEqual([d, r, s.box, s.scrim].map(e => e.anims.length), [0, 0, 0, 0]);
  const w = swiping({ calm: true });
  w.drag(w.row, -60);
  assert.equal(w.row.style.transition, 'none');
});
