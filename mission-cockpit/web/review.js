/*
 * Mission Cockpit — changes by task, and the recap picture (v1.13.0).
 * Diffs, paths and findings are untrusted: they reach the page only through textContent, and every
 * invisible or direction-changing character in them is spelled out (U+202E) so nothing reads as
 * something else. The text functions are pure, so Node tests can check them.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CockpitReview = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NOTE_MAX = 2000; // MAX_NOTE in scripts/replies.js
  var REPO = 'github.com/fbrinadze-gti/mission-cockpit';
  var HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

  // [{ text, hidden }]: hidden runs are the spelled-out code points. A tab stays a tab.
  function segments(s) {
    s = String(s == null ? '' : s);
    var out = [], at = 0;
    s.replace(HIDDEN, function (ch, i) {
      if (ch === '\t') return ch;
      if (i > at) out.push({ text: s.slice(at, i), hidden: false });
      var hex = ch.codePointAt(0).toString(16).toUpperCase();
      out.push({ text: 'U+' + (hex.length < 4 ? ('000' + hex).slice(-4) : hex), hidden: true });
      at = i + ch.length;
      return ch;
    });
    if (at < s.length) out.push({ text: s.slice(at), hidden: false });
    return out;
  }
  function visible(s) { return segments(s).map(function (x) { return x.text; }).join(''); }

  // A file's hunks as rows with the line number each side shows. kind: hunk | add | del | ctx | meta.
  function rows(hunks) {
    var out = [];
    (hunks || []).forEach(function (h) {
      var o = h.oldStart, n = h.newStart;
      out.push({ kind: 'hunk', text: h.header });
      h.lines.forEach(function (l) {
        var c = l.charAt(0), text = l.slice(1);
        if (c === '+') out.push({ kind: 'add', text: text, line: n++ });
        else if (c === '-') out.push({ kind: 'del', text: text, line: o++ });
        else if (c === ' ') { out.push({ kind: 'ctx', text: text, line: n++ }); o++; }
        else out.push({ kind: 'meta', text: l });
      });
    });
    return out;
  }
  function counts(hunks) {
    var c = { added: 0, removed: 0 };
    (hunks || []).forEach(function (h) {
      h.lines.forEach(function (l) { if (l.charAt(0) === '+') c.added++; else if (l.charAt(0) === '-') c.removed++; });
    });
    return c;
  }

  function taskTitle(task, showMission) {
    if (!task) return 'Not tied to a task';
    return (showMission ? 'Mission ' + task.mission + ', ' : '') + '#' + task.id + ' ' + visible(task.subject);
  }

  // All of one task's comments as the one note that is sent. comments: [{ file, line, removed, text }].
  function noteText(task, comments) {
    if (!comments.length) return '';
    var subject = task ? visible(task.subject) : '';
    if (subject.length > 80) subject = subject.slice(0, 79) + '\u2026';
    var head = task ? 'Review comments on task #' + task.id + ' ' + subject : 'Review comments on changes not tied to a task';
    return [head].concat(comments.slice().sort(function (a, b) { return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line; })
      .map(function (c) { return visible(c.file) + (c.removed ? ' removed line ' : ' line ') + c.line + ': ' + c.text.trim(); })).join('\n');
  }

  // Never rejects: a failure is data with a plain sentence, and the status for the caller.
  function load(sid, sendKey, fetchFn) {
    function none(reason, status) { return { sid: sid, files: [], groups: [], reason: reason, status: status }; }
    return Promise.resolve().then(function () {
      return fetchFn('/api/s/' + encodeURIComponent(sid) + '/changes', { headers: { 'x-cockpit-send': sendKey }, cache: 'no-store' });
    }).then(function (r) {
      if (r.status === 403) return none('This browser is not paired to see changes.', 403);
      if (r.status === 404) return none('There is nothing to show for this session yet.', 404);
      if (r.status !== 200) return none('The changes could not be read.', r.status);
      return r.json().then(function (d) { d.sid = sid; return d; });
    }).catch(function () { return none('The cockpit server did not answer.', 0); });
  }

  // ---- the view ----

  function make(doc, tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  // Untrusted text into e, hidden characters marked.
  function put(e, s) {
    var doc = e.ownerDocument;
    segments(s).forEach(function (x) { e.appendChild(x.hidden ? make(doc, 'span', 'rv-hidden', x.text) : doc.createTextNode(x.text)); });
    return e;
  }
  function button(doc, cls, text, onClick) {
    var b = make(doc, 'button', cls, text);
    b.setAttribute('type', 'button');
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function severityClass(s) { return /^(err|crit|high|fatal)/i.test(s) ? 'bad' : /^(warn|med)/i.test(s) ? 'warn' : 'info'; }
  function severityWord(s) { s = visible(s) || 'note'; return s.charAt(0).toUpperCase() + s.slice(1); }
  function finding(doc, f, withLine) {
    var d = make(doc, 'div', 'rv-finding ' + severityClass(f.severity));
    d.appendChild(make(doc, 'strong', '', severityWord(f.severity) + (withLine && f.line != null ? ', line ' + f.line : '') + ': '));
    put(d, f.text + ' (' + f.source + ')');
    return d;
  }
  function list(obj) { return Object.keys(obj || {}).map(function (k) { return obj[k]; }); }

  // Every line a comment can sit on, as the ids the view uses, per task.
  function lineId(file, r) { return file + '\n' + (r.kind === 'del' ? '-' : '+') + r.line; }
  function present(data) {
    var files = Object.create(null), out = Object.create(null);
    (data.files || []).forEach(function (f) { files[f.file] = f; });
    (data.groups || []).forEach(function (g) {
      var k = g.task ? g.task.key : '';
      g.files.forEach(function (e) {
        rows(files[e.file] && files[e.file].hunks).forEach(function (r) { if (r.line != null) out[k + '\n' + lineId(e.file, r)] = 1; });
      });
    });
    return out;
  }

  // Whether any session's view on el holds a comment that has not been sent.
  function hasDraft(el) {
    return list(el._reviews).some(function (s) {
      return list(s.typed).some(function (t) { return t.text.trim(); }) || list(s.drafts).some(function (d) { return list(d).length; });
    });
  }

  // opts: { state, data, onNote(text, taskKey) }. Calling it again with the same data changes nothing,
  // so open diffs, focus and half-written comments survive the page's redraws. onNote returns a promise:
  // if it rejects or resolves false (or { ok: false, message }) the comments are kept.
  function render(el, opts) {
    var data = opts.data, s = el._review;
    // each session keeps its own comments; "no data yet" forgets nothing
    var all = el._reviews || (el._reviews = Object.create(null));
    if (!s || (data && s.sid !== undefined && s.sid !== data.sid)) {
      if (s) s.cursor = null;
      s = el._review = (data && all[data.sid])
        || { open: {}, drafts: {}, typed: {}, tasks: {}, live: {}, sending: {}, editor: null, status: {} };
    }
    if (data) all[s.sid = data.sid] = s;
    s.onNote = opts.onNote;
    if (s.data === data && s.view && el.children[0] === s.view) return;
    s.data = data;
    var doc = el.ownerDocument;
    var input = s.editor && s.editor.input;
    if (input && doc.activeElement === input) s.cursor = [input.selectionStart, input.selectionEnd];
    if (s.editor) s.editor.input = s.editor.close = null;
    el.textContent = '';
    s.live = {};
    var view = s.view = make(doc, 'div', 'rv');
    el.appendChild(view);
    if (!data) { view.appendChild(make(doc, 'p', 'rv-reason', 'Reading the changes\u2026')); return; }
    // a half-written comment whose line has gone becomes a listed comment, so it can't drop out of sight
    var here = present(data);
    // (not after a failed load: it says nothing about which lines still exist)
    if (!data.reason) Object.keys(s.typed).forEach(function (key) {
      if (here[key]) return;
      var t = s.typed[key], k = key.slice(0, key.indexOf('\n'));
      if (t.text.trim()) (s.drafts[k] || (s.drafts[k] = {}))[key.slice(k.length + 1)] = t;
      delete s.typed[key];
      if (s.editor && s.editor.group + '\n' + s.editor.id === key) { s.editor = null; s.cursor = null; }
    });
    var groups = data.groups || [], byName = Object.create(null);
    (data.files || []).forEach(function (f) { byName[f.file] = f; });
    if (data.reason) view.appendChild(make(doc, 'p', 'rv-reason', data.reason));
    else if (!groups.length) view.appendChild(make(doc, 'p', 'rv-reason', 'Nothing has changed since this session started.'));
    var missions = Object.create(null);
    groups.forEach(function (g) { if (g.task) missions[g.task.mission] = 1; });
    var many = Object.keys(missions).length > 1;
    groups.forEach(function (g) {
      var sec = make(doc, 'section', 'rv-task'), taskKey = g.task ? g.task.key : null, k = taskKey || '';
      sec.appendChild(put(make(doc, 'h3'), taskTitle(g.task, many)));
      var box = make(doc, 'div', 'rv-note');
      var group = s.live[k] = { task: g.task, taskKey: taskKey, k: k, drafts: s.drafts[k] || (s.drafts[k] = {}), box: box };
      s.tasks[k] = { task: g.task, taskKey: taskKey, many: many };
      g.files.forEach(function (entry) { sec.appendChild(fileView(doc, s, group, entry, byName[entry.file], !!data.reason)); });
      sec.appendChild(box);
      drawNote(doc, s, group);
      view.appendChild(sec);
    });
    Object.keys(s.drafts).forEach(function (k) {
      if (s.live[k] || !(list(s.drafts[k]).length || s.sending[k] || s.status[k])) return;
      var t = s.tasks[k], sec = make(doc, 'section', 'rv-task'), box = make(doc, 'div', 'rv-note');
      var group = s.live[k] = { task: t.task, taskKey: t.taskKey, k: k, drafts: s.drafts[k], box: box };
      sec.appendChild(put(make(doc, 'h3'), taskTitle(t.task, t.many) + ' (no longer in the changes)'));
      sec.appendChild(box);
      drawNote(doc, s, group);
      view.appendChild(sec);
    });
    if (s.cursor && s.editor && s.editor.input) {
      s.editor.input.focus({ preventScroll: true });
      s.editor.input.setSelectionRange(s.cursor[0], s.cursor[1]);
    }
    s.cursor = null;
  }

  function fileView(doc, s, group, entry, file, noDiff) {
    var wrap = make(doc, 'div', 'rv-file'), id = group.k + '\n' + entry.file, body = null;
    var head = button(doc, 'rv-head', null, function () { s.open[id] = !s.open[id]; show(); });
    var name = put(make(doc, 'span', 'rv-name'), entry.file);
    head.appendChild(name);
    if (entry.shared) head.appendChild(make(doc, 'span', 'rv-tag', 'shared'));
    if (file && file.status !== 'modified') head.appendChild(make(doc, 'span', 'rv-tag', file.status));
    if (file && file.hunks.length) {
      var c = counts(file.hunks);
      head.appendChild(make(doc, 'span', 'rv-added', c.added + ' added'));
      head.appendChild(make(doc, 'span', 'rv-removed', c.removed + ' removed'));
    }
    var bySeverity = Object.create(null);
    (entry.findings || []).forEach(function (f) { var w = severityWord(f.severity).toLowerCase(); bySeverity[w] = (bySeverity[w] || 0) + 1; });
    Object.keys(bySeverity).forEach(function (w) {
      head.appendChild(make(doc, 'span', 'rv-tag ' + severityClass(w), 'findings: ' + bySeverity[w] + ' ' + w));
    });
    wrap.appendChild(head);
    function show() {
      var open = !!s.open[id];
      head.setAttribute('aria-expanded', String(open));
      if (body) { wrap.removeChild(body); body = null; }
      if (open) wrap.appendChild(body = fileBody(doc, s, group, entry, file, noDiff));
    }
    show();
    return wrap;
  }

  // Drawn only when opened. ponytail: every row of an open diff is built at once; the server's 2 MB cap
  // bounds it, window the rows if opening a huge file is ever slow.
  function fileBody(doc, s, group, entry, file, noDiff) {
    var body = make(doc, 'div', 'rv-body'), all = rows(file && file.hunks), findings = entry.findings || [];
    var shown = Object.create(null);
    all.forEach(function (r) { if (r.line != null && r.kind !== 'del') shown[r.line] = 1; });
    findings.forEach(function (f) { if (!shown[f.line]) body.appendChild(finding(doc, f, true)); });
    var why = file && file.binary ? 'This is a binary file, so there is no diff to show.'
      : file && file.truncated ? 'This file is too large to show here.'
      : file && file.reason ? file.reason + '.'
      : !file ? (noDiff ? '' : 'This file has not changed since the session started.')
      : !all.length ? 'No lines changed.' : '';
    if (why) body.appendChild(make(doc, 'p', 'rv-reason', why));
    if (!all.length) return body;
    var diff = make(doc, 'div', 'rv-diff'), inner = make(doc, 'div', 'rv-lines'), lines = [];
    diff.appendChild(inner);
    all.forEach(function (r) {
      if (r.kind === 'hunk' || r.kind === 'meta') { inner.appendChild(put(make(doc, 'div', 'rv-' + r.kind), r.text)); return; }
      var removed = r.kind === 'del', id = lineId(entry.file, r), key = group.k + '\n' + id;
      var b = button(doc, 'rv-line rv-' + r.kind, null, function () { edit(); });
      var word = removed ? 'Removed line ' : r.kind === 'add' ? 'Added line ' : 'Line ';
      b.setAttribute('aria-label', word + r.line + ': ' + visible(r.text) + '. Add a comment');
      b.setAttribute('tabindex', lines.length ? '-1' : '0');
      b.appendChild(make(doc, 'span', 'rv-num', String(r.line)));
      b.appendChild(make(doc, 'span', 'rv-sign', removed ? '-' : r.kind === 'add' ? '+' : ' '));
      b.appendChild(put(make(doc, 'span', 'rv-code'), r.text));
      var at = lines.length;
      lines.push(b);
      // one Tab stop for the whole diff; the arrow keys move between its lines
      b.addEventListener('keydown', function (ev) {
        var to = ev.key === 'ArrowDown' ? at + 1 : ev.key === 'ArrowUp' ? at - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? lines.length - 1 : null;
        if (to === null || !lines[to]) return;
        ev.preventDefault();
        b.setAttribute('tabindex', '-1');
        lines[to].setAttribute('tabindex', '0');
        lines[to].focus();
      });
      inner.appendChild(b);
      var slot = make(doc, 'div', 'rv-slot');
      inner.appendChild(slot);
      if (!removed) findings.forEach(function (f) { if (f.line === r.line) inner.appendChild(finding(doc, f, false)); });
      function edit() {
        if (s.editor && s.editor.close) s.editor.close();
        s.editor = { group: group.k, id: id };
        open(true);
      }
      function open(focus) {
        var ed = s.editor, box = make(doc, 'div', 'rv-editor');
        var label = make(doc, 'label', '', 'Comment on ' + visible(entry.file) + (removed ? ' removed line ' : ' line ') + r.line);
        var input = make(doc, 'textarea'), left = make(doc, 'span', 'rv-left');
        var kept = s.typed[key] || group.drafts[id];
        input.value = kept ? kept.text : '';
        ed.input = input;
        input.setAttribute('rows', '3');
        label.appendChild(input);
        function draftsWith(text) {
          var next = {};
          Object.keys(group.drafts).forEach(function (key) { next[key] = group.drafts[key]; });
          if (text.trim()) next[id] = { file: entry.file, line: r.line, removed: removed, text: text }; else delete next[id];
          return next;
        }
        function count() {
          var n = NOTE_MAX - noteText(group.task, list(draftsWith(input.value))).length;
          left.textContent = n < 0 ? -n + ' characters over the note limit. Shorten this to add it.' : n + ' characters left in this task\'s note';
          left.className = 'rv-left' + (n < 0 ? ' bad' : '');
          add.disabled = n < 0;
        }
        function close() { slot.textContent = ''; s.editor = null; }
        // what is typed is kept per line until it is added or cancelled
        function keep() {
          var saved = group.drafts[id];
          if (input.value === (saved ? saved.text : '')) delete s.typed[key];
          else s.typed[key] = { file: entry.file, line: r.line, removed: removed, text: input.value };
          count();
        }
        var add = button(doc, 'rv-btn rv-go', 'Add comment', function () {
          if (add.disabled) return;
          var next = draftsWith(input.value);
          if (next[id]) group.drafts[id] = next[id]; else delete group.drafts[id];
          delete s.status[group.k];
          delete s.typed[key];
          close();
          drawNote(doc, s, group);
          b.focus();
        });
        var cancel = button(doc, 'rv-btn', 'Cancel', function () { delete s.typed[key]; close(); b.focus(); });
        var act = make(doc, 'div', 'rv-act');
        act.appendChild(add);
        act.appendChild(cancel);
        act.appendChild(left);
        box.appendChild(label);
        box.appendChild(act);
        input.addEventListener('input', keep);
        input.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { ev.preventDefault(); close(); b.focus(); } });
        slot.appendChild(box);
        ed.close = close;
        count();
        if (focus) input.focus();
      }
      if (s.editor && s.editor.group === group.k && s.editor.id === id) open(false);
    });
    body.appendChild(diff);
    return body;
  }

  // The task's collected comments and the one button that sends them.
  function drawNote(doc, s, group) {
    var box = group.box, comments = list(group.drafts), status = s.status[group.k];
    box.textContent = '';
    if (comments.length) {
      var text = noteText(group.task, comments), left = NOTE_MAX - text.length;
      var ul = make(doc, 'ul');
      Object.keys(group.drafts).forEach(function (id) {
        var c = group.drafts[id], li = make(doc, 'li');
        var what = make(doc, 'span');
        what.appendChild(put(make(doc, 'span', 'rv-name'), c.file));
        what.appendChild(doc.createTextNode((c.removed ? ' removed line ' : ' line ') + c.line + ': '));
        what.appendChild(put(make(doc, 'span', 'rv-said'), c.text));
        li.appendChild(what);
        li.appendChild(button(doc, 'rv-btn', 'Remove', function () { delete group.drafts[id]; delete s.status[group.k]; drawNote(doc, s, group); }));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      var send = button(doc, 'rv-btn rv-go', comments.length === 1 ? 'Send 1 comment' : 'Send ' + comments.length + ' comments', function () {
        if (send.disabled || s.sending[group.k]) return;
        s.sending[group.k] = true;
        delete s.status[group.k];
        send.disabled = true;
        var sent = {};
        Object.keys(group.drafts).forEach(function (id) { sent[id] = group.drafts[id]; });
        function done(ok, why) {
          if (ok) Object.keys(sent).forEach(function (id) { if (group.drafts[id] === sent[id]) delete group.drafts[id]; });
          delete s.sending[group.k];
          s.status[group.k] = ok ? 'Note sent.' : why || 'The note was not sent. Your comments are still here.';
          if (s.live[group.k]) drawNote(doc, s, s.live[group.k]); // the view may have been redrawn since
        }
        new Promise(function (ok) { ok(s.onNote(text, group.taskKey)); })
          .then(function (res) { done(res !== false && !(res && res.ok === false), res && res.message); }, function () { done(false); });
      });
      send.disabled = left < 0 || !!s.sending[group.k];
      var act = make(doc, 'div', 'rv-act');
      act.appendChild(send);
      act.appendChild(make(doc, 'span', 'rv-left' + (left < 0 ? ' bad' : ''), left < 0
        ? -left + ' characters over the note limit. Remove or shorten a comment to send.'
        : left + ' characters left'));
      box.appendChild(act);
    }
    if (s.sending[group.k]) status = 'Sending\u2026';
    if (status) {
      var p = make(doc, 'p', 'rv-reason', status);
      p.setAttribute('role', 'status');
      box.appendChild(p);
    }
  }

  // ---- the recap picture ----

  // Everything the picture says: the title, the numbers that are not null, the product and its address.
  function recapParts(data, title) {
    var stats = [];
    function stat(v, one, many, color, suffix) { if (v != null) stats.push({ value: v + (suffix || ''), label: v === 1 ? one : many, color: color }); }
    stat(data.tasks, 'Task', 'Tasks', '#4fd1ff');
    stat(data.agents || null, 'Agent', 'Agents', '#a78bfa');
    stat(data.minutes, 'Minute', 'Minutes', '#ffb347');
    stat(data.accuracy, 'Estimate accuracy', 'Estimate accuracy', '#3ee08f', '%');
    return { title: visible(String(title == null ? data.title || '' : title)).trim(), stats: stats, repo: REPO };
  }

  var FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
  // At most two lines; the type shrinks before anything is cut, and a cut ends in an ellipsis.
  function fitTitle(ctx, title) {
    var size, lines;
    function wrap() {
      var out = [''];
      title.split(/\s+/).forEach(function (w) {
        var line = out[out.length - 1], next = line ? line + ' ' + w : w;
        if (ctx.measureText(next).width <= 1040) out[out.length - 1] = next;
        else {
          if (line) out.push('');
          Array.from(w).forEach(function (ch) { // a word wider than the picture breaks anywhere
            if (ctx.measureText(out[out.length - 1] + ch).width > 1040) out.push('');
            out[out.length - 1] += ch;
          });
        }
      });
      return out;
    }
    for (size = 68; size >= 40; size -= 4) {
      ctx.font = '700 ' + size + 'px ' + FONT;
      lines = wrap();
      if (lines.length <= 2) return { size: size, lines: lines };
    }
    var last = Array.from(lines[1]);
    while (last.length && ctx.measureText(last.join('') + '\u2026').width > 1040) last.pop();
    return { size: 40, lines: [lines[0], last.join('') + '\u2026'] };
  }
  function draw(ctx, data, title) {
    var p = recapParts(data, title);
    ctx.fillStyle = '#07090c';
    ctx.fillRect(0, 0, 1200, 630);
    ctx.fillStyle = '#0c1117';
    ctx.fillRect(32, 32, 1136, 566);
    ctx.strokeStyle = '#26323f';
    ctx.lineWidth = 2;
    ctx.strokeRect(32, 32, 1136, 566);
    ctx.fillStyle = '#4fd1ff';
    ctx.fillRect(80, 92, 72, 6);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    var t = fitTitle(ctx, p.title);
    ctx.fillStyle = '#ffffff';
    t.lines.forEach(function (line, i) { ctx.fillText(line, 80, 180 + i * t.size * 1.18); });
    var col = 1040 / Math.max(1, p.stats.length);
    p.stats.forEach(function (st, i) {
      var x = 80 + i * col, size = 124;
      do { ctx.font = '700 ' + size + 'px ' + FONT; size -= 4; } while (size > 40 && ctx.measureText(st.value).width > col - 24);
      ctx.fillStyle = st.color;
      ctx.fillText(st.value, x, 432);
      ctx.font = '400 26px ' + FONT;
      ctx.fillStyle = '#7b8a99';
      ctx.fillText(st.label, x, 478);
    });
    ctx.font = '400 24px ' + FONT;
    ctx.fillStyle = '#7b8a99';
    ctx.textAlign = 'right';
    ctx.fillText('Mission Cockpit \u00b7 ' + p.repo, 1120, 556);
  }

  function recap(data, title) {
    return new Promise(function (resolve, reject) {
      var canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 630;
      draw(canvas.getContext('2d'), data, title);
      canvas.toBlob(function (blob) { if (blob) resolve(blob); else reject(new Error('The picture could not be made.')); }, 'image/png');
    });
  }

  // Ask for the title, then download the picture.
  function recapDialog(data) {
    var doc = document, d = make(doc, 'dialog', 'rv rv-dialog'), form = make(doc, 'form');
    var label = make(doc, 'label', '', 'Title on the picture'), input = make(doc, 'input'), status = make(doc, 'p', 'rv-reason');
    // the box shows exactly what will be drawn: invisible characters are taken out, not hidden in it
    function clean() { var v = String(input.value).replace(HIDDEN, ''); if (v !== input.value) input.value = v; }
    input.value = data.title || '';
    clean();
    input.addEventListener('input', clean);
    input.setAttribute('maxlength', '90');
    label.appendChild(input);
    var save = make(doc, 'button', 'rv-btn rv-go', 'Save picture'), act = make(doc, 'div', 'rv-act');
    save.setAttribute('type', 'submit');
    status.setAttribute('role', 'status');
    act.appendChild(save);
    act.appendChild(button(doc, 'rv-btn', 'Cancel', function () { d.close(); }));
    d.setAttribute('aria-label', 'Save recap');
    form.appendChild(label);
    form.appendChild(act);
    form.appendChild(status);
    d.appendChild(form);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      recap(data, input.value).then(function (blob) {
        var a = make(doc, 'a'), url = URL.createObjectURL(blob);
        a.href = url;
        a.download = 'mission-recap.png';
        doc.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        d.close();
      }).catch(function (e) { status.textContent = e.message; });
    });
    d.addEventListener('close', function () { d.remove(); });
    doc.body.appendChild(d);
    d.showModal();
    input.select();
    return d;
  }

  return { render: render, hasDraft: hasDraft, load: load, recap: recap, recapDialog: recapDialog, draw: draw, recapParts: recapParts,
    visible: visible, segments: segments, rows: rows, counts: counts, noteText: noteText, NOTE_MAX: NOTE_MAX };
});
