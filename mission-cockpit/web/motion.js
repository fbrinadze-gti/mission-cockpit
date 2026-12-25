/*
 * Mission Cockpit — how the page moves (v1.14.0): session change, rows gliding, the sheet, two swipes.
 * No CSS is assumed for the movement itself. The page's stylesheet lays the parts out:
 *   .sheet-scrim, .sheet, .sheet-grab   fixed layers; the grab handle is where a pull starts (at least 44 px high)
 *   [data-swipe], [data-back]           need `touch-action: pan-y`, so up and down still scrolls
 */
(function () {
  'use strict';

  var MOVE = 'cubic-bezier(0.32, 0.72, 0, 1)', REVEAL = 88, PULL = 110, EDGE = 40, FLICK = 0.5;
  var FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex]';
  var current = null; // the open sheet

  function calm() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function wide() { return matchMedia('(min-width: 1050px)').matches; }
  function move(el, frames, ms) { return calm() || !el.animate ? null : el.animate(frames, { duration: ms, easing: MOVE }); }
  function each(list, f) { Array.prototype.forEach.call(list, f); }

  // A newly drawn view fades in and rises into place.
  function swap(el) { move(el, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], 420); }

  // Runs redraw(); each [data-key] row that was there before travels from its old place.
  function glide(container, redraw) {
    if (calm()) return redraw();
    var was = Object.create(null);
    each(container.querySelectorAll('[data-key]'), function (r) { was[r.getAttribute('data-key')] = r.getBoundingClientRect().top; });
    redraw();
    each(container.querySelectorAll('[data-key]'), function (r) {
      if (r.gliding) r.gliding.cancel(); // a kept row mid-glide would be measured where it is passing
      var from = was[r.getAttribute('data-key')], d = from === undefined ? 0 : from - r.getBoundingClientRect().top;
      if (d) r.gliding = move(r, [{ transform: 'translateY(' + d + 'px)' }, { transform: 'none' }], 500);
    });
  }

  /*
   * content in a modal sheet (a centred dialog from 1050 px). Focus goes in, stays in, and returns to opener.
   * guard, optional: called when the person tries to leave (Escape, a press outside, a pull down). Return false
   * to stay open; ask here when an answer is half typed, e.g.
   *   function () { return !box.value.trim() || confirm('Close without sending?'); }
   * close() does not call it: that is the page's own decision, after sending for one.
   */
  function sheet(content, opener, guard) {
    if (current) current.close(); // one at a time
    var scrim = document.createElement('div'), box = document.createElement('div'), grab = document.createElement('div');
    var big = wide(), ms = big ? 420 : 500, from = null, y = 0, open = true;
    // translate and scale, not transform: the stylesheet stays free to centre the dialog with one.
    var away = big ? { opacity: 0, scale: '0.94' } : { translate: '0 100%' }, here = big ? { opacity: 1, scale: '1' } : { translate: '0 0' };
    scrim.className = 'sheet-scrim';
    box.className = 'sheet';
    grab.className = 'sheet-grab';
    grab.style.touchAction = 'none';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Answer Claude');
    box.setAttribute('tabindex', '-1');
    box.appendChild(grab);
    box.appendChild(content);
    document.body.appendChild(scrim);
    document.body.appendChild(box);

    function stops() {
      return Array.prototype.filter.call(box.querySelectorAll(FOCUSABLE), function (e) {
        return !e.disabled && e.getAttribute('tabindex') !== '-1' && !e.closest('[hidden]');
      });
    }
    function enter() { (stops()[0] || box).focus({ preventScroll: true }); }
    function key(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); }
      if (e.key !== 'Tab') return;
      var list = stops(), end = e.shiftKey ? list[0] : list[list.length - 1], at = document.activeElement;
      if (at !== end && at !== box && box.contains(at)) return;
      e.preventDefault();
      (list[e.shiftKey ? list.length - 1 : 0] || box).focus();
    }
    function inside(e) { if (!box.contains(e.target)) enter(); }
    function close() {
      if (!open) return;
      open = false;
      current = null;
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', inside);
      scrim.style.pointerEvents = box.style.pointerEvents = 'none';
      var at = box.style.translate;
      var out = move(box, [at ? { translate: at } : here, away], ms);
      var fade = move(scrim, [{ opacity: 1 }, { opacity: 0 }], ms);
      // held at the end, or the sheet flashes back for a frame before it is removed
      if (out) { box.style.translate = away.translate || ''; box.style.opacity = away.opacity === 0 ? '0' : ''; scrim.style.opacity = '0'; out.onfinish = function () { box.remove(); }; } else box.remove();
      if (fade) fade.onfinish = function () { scrim.remove(); }; else scrim.remove();
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    }
    function dismiss() { if (!guard || guard() !== false) close(); }
    function release(e) {
      if (!from) return;
      var pulled = e.type === 'pointerup' && (y >= PULL || y / (e.timeStamp - from.t + 1) > FLICK);
      from = null;
      if (pulled) dismiss();
      if (open) {
        var at = box.style.translate;
        box.style.translate = '';
        if (at) move(box, [{ translate: at }, { translate: '0 0' }], ms);
      }
      y = 0;
    }

    scrim.addEventListener('click', dismiss);
    grab.addEventListener('pointerdown', function (e) { from = { y: e.clientY, t: e.timeStamp }; if (grab.setPointerCapture) grab.setPointerCapture(e.pointerId); });
    grab.addEventListener('pointermove', function (e) {
      if (!from) return;
      y = e.clientY - from.y;
      box.style.translate = '0 ' + (y > 0 ? y : y / 6) + 'px';
    });
    grab.addEventListener('pointerup', release);
    grab.addEventListener('pointercancel', release);
    document.addEventListener('keydown', key, true);
    document.addEventListener('focusin', inside);
    move(box, [away, here], ms);
    move(scrim, [{ opacity: 0 }, { opacity: 1 }], ms);
    enter();
    return (current = { close: close });
  }

  /*
   * Phone gestures on app, below 1050 px.
   * A [data-back] page dragged from the left edge calls back().
   * A [data-swipe="key"] row dragged left stays open over its Later button; a press on [data-later="key"]
   * calls later(key) at any width.
   */
  function swipes(app, on) {
    var g = null, shown = null, dragged = false;

    function settle(el, x) {
      el.style.transition = calm() ? 'none' : 'transform 500ms ' + MOVE;
      el.style.transform = x ? 'translateX(' + x + 'px)' : '';
    }
    function shut() { if (shown) settle(shown, 0); shown = null; }

    app.addEventListener('pointerdown', function (e) {
      dragged = false;
      g = null;
      if (e.button > 0 || wide()) return;
      var page = e.target.closest('[data-back]'), row = e.target.closest('[data-swipe]');
      if (page && e.clientX - app.getBoundingClientRect().left < EDGE) g = { el: page, back: true };
      else if (row) g = { el: row, start: row === shown ? -REVEAL : 0 };
      else return;
      g.id = e.pointerId; g.x = e.clientX; g.y = e.clientY; g.t = e.timeStamp;
    });
    app.addEventListener('pointermove', function (e) {
      if (!g || e.pointerId !== g.id) return;
      var x = e.clientX - g.x, y = e.clientY - g.y;
      if (!g.on) {
        if (Math.abs(x) < 6 && Math.abs(y) < 6) return;
        if (Math.abs(y) > Math.abs(x)) { g = null; return; } // a scroll, not a swipe
        g.on = dragged = true;
        if (shown && shown !== g.el) shut();
        if (app.setPointerCapture) app.setPointerCapture(e.pointerId);
      }
      if (g.back) x = Math.max(0, x);
      else {
        x = Math.min(0, g.start + x);
        if (x < -REVEAL) x = -REVEAL + (x + REVEAL) / 4;
      }
      g.at = x;
      g.el.style.transition = 'none';
      g.el.style.transform = 'translateX(' + x + 'px)';
    });
    function up(e) {
      if (!g || e.pointerId !== g.id) return;
      var k = g, x = e.clientX - k.x, done = e.type === 'pointerup';
      g = null;
      if (!k.on) return;
      if (!k.back) {
        var keep = done && k.at < -REVEAL / 2;
        settle(k.el, keep ? -REVEAL : 0);
        shown = keep ? k.el : null;
        return;
      }
      var go = done && (x > k.el.getBoundingClientRect().width * 0.35 || x / (e.timeStamp - k.t + 1) > FLICK);
      // the stylesheet's own transition carries the page on from where the finger left it
      k.el.style.transition = calm() ? 'none' : '';
      void k.el.offsetWidth;
      k.el.style.transform = '';
      if (go) on.back();
      if (calm()) { void k.el.offsetWidth; k.el.style.transition = ''; }
    }
    app.addEventListener('pointerup', up);
    app.addEventListener('pointercancel', up);
    // Capture: a swipe that ends on a button, or a tap on the open row, must not reach it.
    app.addEventListener('click', function (e) {
      var swiped = dragged && e.detail !== 0;
      dragged = false;
      if (swiped || (shown && shown.contains(e.target) && !e.target.closest('[data-later]'))) {
        e.preventDefault();
        e.stopPropagation();
        if (!swiped) shut();
        return;
      }
      var later = e.target.closest('[data-later]');
      if (!later) return;
      shut();
      on.later(later.getAttribute('data-later'));
    }, true);
  }

  window.CockpitMotion = { swap: swap, glide: glide, sheet: sheet, swipes: swipes, calm: calm };
})();
