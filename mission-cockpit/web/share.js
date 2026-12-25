/*
 * Mission Cockpit — the finish moment and the picture to share, "Rings" (v1.14.0).
 * The picture holds a mission's numbers and shapes. Its name only when somebody asks for it, and never a task,
 * project, branch, path or prompt otherwise. It is made in the page and leaves only by Copy image or Save image.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.CockpitShare = factory(root.CockpitCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var REPO = 'github.com/fbrinadze-gti/mission-cockpit', MAX_RINGS = 8, OUTER = 287;
  var FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Display',system-ui,'Segoe UI',Roboto,sans-serif";

  // seg without the parts already taken on this ring.
  function cut(ring, seg) {
    return ring.reduce(function (parts, p) {
      return [].concat.apply([], parts.map(function (s) {
        if (p.to <= s.from || p.from >= s.to) return [s];
        return [{ from: s.from, to: p.from, answered: s.answered }, { from: p.to, to: s.to, answered: s.answered }].filter(function (x) { return x.to > x.from; });
      }));
    }, [seg]);
  }

  // What the picture shows of a finished mission, or null. from and to are parts (0 to 1) of the mission's time.
  function model(st, m) {
    if (!st.missions[m - 1] || Core.missionState(st, m) !== 'done') return null;
    var tasks = Core.missionTasks(st, m), begin = st.missions[m - 1].started, lanes = {}, rings = [];
    var end = tasks.reduce(function (a, tk) { return Math.max(a, tk.done); }, begin), ms = end - begin;
    // An answer about no task after the last one finished is about what comes next.
    var answers = st.answers.filter(function (a) { return a.mission === m && (a.task || a.t <= end); });
    function part(t) { return Math.min(1, Math.max(0, (t - begin) / ms)); }
    tasks.slice().sort(function (a, b) { return a.started - b.started; }).forEach(function (tk) {
      var who = tk.agentKey || tk.owner || 'main', mine = lanes['$' + who] = lanes['$' + who] || [];
      var seg = { from: ms ? part(tk.started) : 0, to: ms ? part(tk.done) : 1, answered: answers.some(function (a) { return a.task === tk.key; }) };
      var ring = mine.filter(function (r) { return r[r.length - 1].to <= seg.from; })[0];
      if (!ring) { ring = []; mine.push(ring); rings.push(ring); }
      ring.push(seg);
    });
    if (rings.length > MAX_RINGS) { // the rest share the last ring; the answered tasks go first, so none is covered
      var last = [];
      [].concat.apply([], rings.splice(MAX_RINGS - 1)).sort(function (a, b) { return b.answered - a.answered; }).forEach(function (s) { last = last.concat(cut(last, s)); });
      rings.push(last.sort(function (a, b) { return a.from - b.from; }));
    }
    return { ms: ms, tasks: tasks.length, agents: Core.missionAgents(st, m).length, answers: answers.length, rings: rings };
  }

  // Where each mark of a ring sits on its line, size long, as [start, end]: true to its time where there is room,
  // wide enough to see, and never touching the next, however short the tasks were.
  function spread(segs, size) {
    var slot = size / segs.length, gap = Math.min(4, slot * .35), min = Math.min(7, slot - gap), at = -gap;
    var out = segs.map(function (s) {
      var a = Math.max(at + gap, s.from * size), b = Math.max(a + min, s.to * size - gap);
      at = b;
      return [a, b];
    });
    at = size;
    for (var i = out.length - 1; i >= 0; i--) {
      if (out[i][1] > at - gap) { out[i][1] = at - gap; out[i][0] = Math.min(out[i][0], out[i][1] - min); }
      at = out[i][0];
    }
    return out;
  }

  function took(ms) {
    var m = Math.round(ms / 60e3), h = Math.floor(m / 60);
    return ms < 59500 ? Math.round(ms / 1000) + ' sec' : h ? h + ' h' + (m % 60 ? ' ' + m % 60 + ' min' : '') : m + ' min';
  }
  function count(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  // A name as people see it: one line, nothing invisible.
  function clean(name) {
    var text = Core.segments(name).filter(function (x) { return !x.hidden; }).map(function (x) { return x.text; }).join('');
    return text.replace(/[\p{Cs}\uFFFE\uFFFF]/gu, '').replace(/\s+/g, ' ').trim();
  }
  // The mission's name on one line beside the dial.
  // ponytail: widths are guessed per letter, on the wide side, so it works without a canvas.
  function fitName(name) {
    var left = 560, out = '', all = Array.from(clean(name));
    for (var i = 0; i < all.length; i++) {
      var c = all[i];
      left -= c.codePointAt(0) >= 0x1100 ? 32 : /[mwMW@%]/.test(c) ? 28 : /[A-Z]/.test(c) ? 21 : /[iljtf.,:;' ]/.test(c) ? 10 : 18;
      if (left < 0) return out.trim() + '…';
      out += c;
    }
    return out;
  }

  function svg(m, opts) {
    var name = fitName(opts && opts.name), y = name ? 0 : 16, time = took(m.ms), n = m.rings.length;
    // Few rings are drawn wider, so one agent's mission fills the dial too.
    var W = n === 1 ? 54 : n === 2 ? 42 : Math.min(30, 190 / n - 5), agents = m.agents ? count(m.agents, 'agent') : '', answers = m.answers ? count(m.answers, 'answer') + ' from me' : '';
    if (agents && answers) agents += ', ';
    var dial = m.rings.map(function (ring, i) {
      var R = OUTER - W / 2 - i * (W + 6), C = 2 * Math.PI * R;
      return '<circle r="' + R.toFixed(2) + '" fill="none" stroke="#1c1c1e" stroke-width="' + W + '"/>' + spread(ring, C).map(function (s, j) {
        var color = ring[j].answered ? '#ff9f0a' : ['#0a84ff', '#30d158', '#64d2ff'][i % 3], len = s[1] - s[0];
        var draw = '" stroke="' + color + '" stroke-linecap="round" data-at="' + (s[0] / C).toFixed(4);
        if (len > W) return '<circle class="arc" fill="none" r="' + R.toFixed(2) + draw + '" stroke-width="' + W + '" stroke-dasharray="' + (len - W).toFixed(2) + ' ' + C.toFixed(2) + '" stroke-dashoffset="' + (-s[0] - W / 2).toFixed(2) + '"/>';
        // Shorter than the ring is wide: the same pill, standing across the ring.
        return '<path class="arc" d="M' + (R - (W - len) / 2).toFixed(2) + ' 0H' + (R + (W - len) / 2 + .01).toFixed(2) + draw + '" stroke-width="' + len.toFixed(2) + '" transform="rotate(' + ((s[0] + s[1]) / 2 / C * 360).toFixed(3) + ')"/>';
      }).join('');
    }).join('');
    var said = time + ', ' + count(m.tasks, 'task') + ' finished' + (agents || answers ? ', ' + agents + answers : '');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="' + Core.esc((name ? name + ': ' : '') + said) + '">' +
      '<rect width="1200" height="630" fill="#000"/><g transform="translate(860 315) rotate(-90)">' + dial + '</g>' +
      '<g class="words" fill="#fff" font-family="' + FONT + '">' + (name ? '<text x="68" y="100" font-size="30" font-weight="600">' + Core.esc(name) + '</text>' : '') +
      '<text x="64" y="' + (236 + y) + '" font-size="' + (time.length > 10 ? 72 : time.length > 8 ? 84 : 104) + '" font-weight="700" letter-spacing="-4">' + time + '</text>' +
      '<text x="68" y="' + (296 + y) + '" font-size="38" font-weight="600">' + count(m.tasks, 'task') + ' finished</text>' +
      (agents || answers ? '<text x="68" y="' + (344 + y) + '" font-size="28" fill="#a1a1a8">' + agents + (answers && '<tspan fill="#ffb340">' + answers + '</tspan>') + '</text>' : '') +
      '<text x="68" y="542" font-size="26" font-weight="700">Mission Cockpit</text><text x="68" y="580" font-size="24" fill="#a1a1a8">' + REPO + '</text></g></svg>';
  }

  // Draws the mission round the dial once, in about 1.5 seconds. Under Reduce Motion the picture is just there.
  function play(el) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var ease = 'cubic-bezier(.32,.72,0,1)';
    [].forEach.call(el.querySelectorAll('.arc'), function (a) {
      var dash = (a.getAttribute('stroke-dasharray') || '').split(' '), delay = a.getAttribute('data-at') * 1000;
      if (dash.length < 2) a.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: delay, fill: 'backwards' });
      else a.animate([{ strokeDasharray: '0 ' + dash[1], opacity: 0 }, { strokeDasharray: '0 ' + dash[1], opacity: 1, offset: .01 }, { strokeDasharray: dash.join(' '), opacity: 1 }], { duration: 500, delay: delay, easing: ease, fill: 'backwards' });
    });
    el.querySelector('.words').animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: 1100, easing: ease, fill: 'backwards' });
  }

  function png(text) {
    return new Promise(function (resolve, reject) {
      function no() { reject(new Error('The picture could not be made.')); }
      var img = new Image();
      img.onerror = no;
      img.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = 1200; c.height = 630;
          c.getContext('2d').drawImage(img, 0, 0, 1200, 630);
          c.toBlob(function (b) { if (b) resolve(b); else no(); }, 'image/png');
        } catch (e) { no(); }
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
    });
  }

  function button(text, cls, fn) {
    var b = document.createElement('button');
    b.className = 'btn' + cls; b.type = 'button'; b.textContent = text;
    b.addEventListener('click', fn);
    return b;
  }
  function make(tag, cls, kids) {
    var e = document.createElement(tag);
    e.className = cls;
    (kids || []).forEach(function (k) { e.appendChild(k); });
    return e;
  }

  // Share may be folded away or gone by now: then the first of the page's own controls that takes the focus.
  function refocus(opener) {
    [opener, document.getElementById('menu-btn'), document.getElementById('theme-btn')].some(function (e) { if (e) e.focus(); return e && document.activeElement === e; });
  }

  // The dialog behind Share. The picture in it is the one that is copied or saved.
  function open(m, name, opener) {
    var shown, pic = make('div', 'share-pic'), tick = document.createElement('input'), label = make('label', '', [tick]), field = document.createElement('input'), said = make('p', 'share-said');
    var copy = button('Copy image', ' share-go', function () {
      // The promise goes in unsettled: Safari allows the clipboard only inside the click itself.
      var made = png(shown);
      made.catch(function () {}); // a ClipboardItem that refuses a promise never looks at it; the message below covers both
      new Promise(function (done) { done(navigator.clipboard.write([new ClipboardItem({ 'image/png': made })])); }).then(function () { said.textContent = 'Image copied'; }, function () { said.textContent = 'The image could not be copied. Use Save image.'; });
    });
    var save = button('Save image', '', function () {
      png(shown).then(function (blob) {
        var a = document.createElement('a'), url = URL.createObjectURL(blob);
        a.href = url; a.download = 'mission-rings.png';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        said.textContent = 'Image saved';
      }).catch(function (e) { said.textContent = e.message; });
    });
    var naming = make('label', '', [document.createTextNode('Name on the picture'), field]);
    var d = make('dialog', 'share', [pic, label, naming, make('div', 'share-act', [copy, save, button('Close', '', function () { d.close(); })]), said]);
    function show() { naming.hidden = !tick.checked; shown = svg(m, { name: tick.checked ? field.value : '' }); pic.innerHTML = shown; }
    copy.hidden = typeof ClipboardItem === 'undefined' || !navigator.clipboard || !navigator.clipboard.write;
    tick.type = 'checkbox'; tick.checked = false;
    tick.addEventListener('change', show);
    field.type = 'text'; field.setAttribute('autocomplete', 'off'); field.value = clean(name); // the first words of a prompt: theirs to shorten or change
    field.addEventListener('input', show);
    label.appendChild(document.createTextNode("Add the mission's name"));
    said.setAttribute('role', 'status');
    d.setAttribute('aria-label', 'Share this mission');
    d.addEventListener('close', function () { d.remove(); refocus(opener); });
    show();
    document.body.appendChild(d);
    d.showModal();
  }

  // The moment itself: a card in the corner that never takes the focus or blocks the page.
  var moment = null; // {box, pic, opener} while it is there
  function finish(m, name, opener) {
    dismiss();
    var pic = make('div', 'share-pic'), box = make('section', 'share-moment', [pic, make('div', 'share-act', [
      button('Share', ' share-go', function () { dismiss(); open(m, name, opener); }), button('Close', '', dismiss)])]);
    box.setAttribute('aria-label', 'Mission finished');
    pic.innerHTML = svg(m, {});
    document.body.appendChild(box);
    moment = { box: box, pic: pic, opener: opener };
    if (document.hidden) document.addEventListener('visibilitychange', seen); else play(pic); // drawn when somebody can see it
  }
  function seen() { document.removeEventListener('visibilitychange', seen); play(moment.pic); }
  function dismiss() {
    if (!moment) return;
    var was = moment, had = was.box.contains(document.activeElement);
    moment = null;
    document.removeEventListener('visibilitychange', seen);
    was.box.remove();
    if (had) refocus(was.opener);
  }
  // Another session is on screen: nothing of this one's picture stays.
  function clear() {
    dismiss();
    var d = document.querySelector('dialog.share');
    if (d) d.remove();
  }

  return { model: model, spread: spread, svg: svg, play: play, png: png, open: open, finish: finish, dismiss: dismiss, clear: clear };
});
