/*
 * Mission Cockpit — plans (v1.13.0): render the markdown, diff two versions, match steps to tasks.
 * Pure, like gantt.js: no DOM. render() is security code: every character of the plan goes through
 * Core.marked (escaped, hidden characters spelled out), and the only markup in its output is the tags written here. No regex here may backtrack
 * over a long run: a plan is up to 256 KB of hostile text.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.CockpitPlan = factory(root.CockpitCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var esc = Core.marked;
  function lines(s) { return String(s == null ? '' : s).split(/\r\n?|\n/); }

  // ---- render ----
  // Code, link or image, bold, italic. Each class excludes its closer (or is bounded), so it stays linear.
  var INLINE = /`([^`]+)`|(!?)\[([^\[\]]{1,500})\]\(([^()\s]{1,2000})\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g;
  // As written, unless the browser would read another host in it: a backslash, or a look-alike letter.
  function realAddress(a) {
    try { var u = new URL(a); return a.indexOf('\\') < 0 && a.toLowerCase().indexOf(u.origin) === 0 ? a : u.href; } catch (_) { return a; }
  }
  function inline(s) {
    var out = '', at = 0, m, re = new RegExp(INLINE.source, 'g'); // its own lastIndex: this recurses
    while ((m = re.exec(s))) {
      out += esc(s.slice(at, m.index));
      at = re.lastIndex;
      if (m[1] != null) out += '<code>' + esc(m[1]) + '</code>';
      else if (m[3] != null) {
        // Only http and https links; images and every other scheme stay text.
        out += !m[2] && /^https?:\/\//i.test(m[4])
          ? '<a href="' + Core.esc(m[4]) + '" target="_blank" rel="noopener noreferrer">' + inline(m[3]) + '</a>' +
            (m[3] === realAddress(m[4]) ? '' : '<span class="rp-addr"> (' + esc(realAddress(m[4])) + ')</span>') : esc(m[0]); // where it really goes
      } else if (m[5] != null) out += '<strong>' + inline(m[5]) + '</strong>';
      else out += '<em>' + inline(m[6]) + '</em>';
    }
    return out + esc(s.slice(at));
  }

  var FENCE = /^([ \t]*)(`{3,}|~{3,})([\s\S]*)$/;
  var HEADING = /^(#{1,6})[ \t]([\s\S]*)$/;
  var ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]([\s\S]*)$/;
  var QUOTE = /^ {0,3}>/;
  var MAX_DEPTH = 8; // nested lists

  // Fences, at any indent (one under a list item is often 4+ spaces in). The opening line is the whole
  // run plus an info string, which is shown; a backtick in a backtick fence's info means it is inline code.
  function fence(line) {
    var m = FENCE.exec(line);
    return m && !(m[2][0] === '`' && m[3].indexOf('`') > -1) ? { indent: m[1].length, mark: m[2], info: m[3].trim() } : null;
  }
  // Only a bare run of the same character, at least as long and not indented 4 past the opener, closes it.
  function closes(line, open) {
    var f = fence(line);
    return !!f && !f.info && f.mark[0] === open.mark[0] && f.mark.length >= open.mark.length && f.indent <= open.indent + 3;
  }
  function heading(line) {
    var m = HEADING.exec(line);
    if (!m) return null;
    var text = m[2].trim(), n = text.length;
    while (n && text[n - 1] === '#') n--; // a loop: /#+$/ is quadratic on a long run
    if (n && !/\s/.test(text[n - 1])) n = text.length; // a closing run follows a space; "C#" keeps its #
    return { level: m[1].length, text: text.slice(0, n).trim() };
  }
  function rule(line) { return /^(-{3,}|\*{3,}|_{3,})$/.test(line.replace(/\s+/g, '')); }
  function cells(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(function (c) { return c.trim().replace(/\\\|/g, '|'); });
  }
  function isTable(all, i) {
    return all[i].indexOf('|') > -1 && i + 1 < all.length && all[i + 1].indexOf('|') > -1 &&
      cells(all[i + 1]).every(function (c) { return /^:?-+:?$/.test(c); });
  }
  function startsBlock(all, i) {
    var l = all[i];
    return !l.trim() || !!fence(l) || HEADING.test(l) || ITEM.test(l) || QUOTE.test(l) || rule(l) || isTable(all, i);
  }
  function row(tag, list) { return '<tr>' + list.map(function (c) { return '<' + tag + '>' + inline(c) + '</' + tag + '>'; }).join('') + '</tr>'; }

  function render(markdown) {
    var all = lines(markdown), out = [], open = [], i = 0, m, h; // open: lists, outermost first
    function closeLists(depth) { while (open.length > depth) out.push('</li></' + open.pop().tag + '>'); }
    // The block opened by f on line i, to its closer or the end of the plan.
    function codeBlock(f) {
      var code = [];
      for (i++; i < all.length && !closes(all[i], f); i++) code.push(all[i]);
      i++;
      if (f.info) out.push('<p><em>' + esc(f.info) + '</em></p>');
      out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
    }
    while (i < all.length) {
      var line = all[i];
      if ((m = ITEM.exec(line)) && !rule(line)) {
        var indent = m[1].length, tag = /\d/.test(m[2]) ? 'ol' : 'ul', top;
        while (open.length && indent < open[open.length - 1].indent) closeLists(open.length - 1);
        top = open[open.length - 1];
        if (top && (indent < top.indent + 2 || open.length >= MAX_DEPTH) && top.tag !== tag) { closeLists(open.length - 1); top = open[open.length - 1]; }
        if (top && top.tag === tag && (indent < top.indent + 2 || open.length >= MAX_DEPTH)) out.push('</li><li>');
        else {
          open.push({ tag: tag, indent: indent });
          var start = tag === 'ol' ? parseInt(m[2], 10) : 1;
          out.push('<' + tag + (start === 1 ? '' : ' start="' + start + '"') + '><li>');
        }
        var opened = fence(m[3]); // "- ```sh": the item is a code block
        if (opened) { opened.indent = indent + m[2].length + 1; codeBlock(opened); continue; }
        out.push(inline(m[3].trim()));
        i++;
        continue;
      }
      if (open.length && line.trim() && /^[ \t]/.test(line) && !fence(line)) { out.push('\n' + inline(line.trim())); i++; continue; }
      if (!line.trim()) { // a blank line ends the list unless the next item follows
        i++;
        if (i < all.length && all[i].trim() && !ITEM.test(all[i])) closeLists(0);
        continue;
      }
      closeLists(0);
      var f = fence(line);
      if (f) codeBlock(f);
      else if ((h = heading(line))) {
        out.push('<h' + h.level + '>' + inline(h.text) + '</h' + h.level + '>');
        i++;
      } else if (rule(line)) {
        out.push('<hr>');
        i++;
      } else if (QUOTE.test(line)) {
        var quote = [];
        // One level, however many > there are: no recursion for hostile nesting to overflow.
        for (; i < all.length && QUOTE.test(all[i]); i++) quote.push(all[i].replace(/^[ >]+/, ''));
        out.push('<blockquote><p>' + inline(quote.join('\n')) + '</p></blockquote>');
      } else if (isTable(all, i)) {
        out.push('<table><thead>' + row('th', cells(line)) + '</thead><tbody>');
        for (i += 2; i < all.length && all[i].indexOf('|') > -1; i++) out.push(row('td', cells(all[i]))); // extra cells are kept: nothing is hidden from review
        out.push('</tbody></table>');
      } else {
        var para = [line.trim()];
        for (i++; i < all.length && !startsBlock(all, i); i++) para.push(all[i].trim());
        out.push('<p>' + inline(para.join('\n')) + '</p>');
      }
    }
    closeLists(0);
    return out.join('');
  }

  // ---- diff ----
  // Cells of the LCS table: two plans of 5,000 lines that share no head or tail still fit.
  var CAP = 26e6;
  // Line based: [{op: 'same' | 'del' | 'add', line}]. The common head and tail are trimmed first. A middle
  // past CAP is not compared: it is listed as all removed, then all added. Under CAP the shorter side
  // is at most 5,100 lines, so the lengths fit in 16 bits.
  function diff(a, b) {
    function split(s) { var l = s ? lines(s) : []; if (l.length && l[l.length - 1] === '') l.pop(); return l; }
    var x = split(a), y = split(b), head = 0, tail = 0, out = [], i, j;
    function put(op, line) { out.push({ op: op, line: line }); }
    while (head < x.length && head < y.length && x[head] === y[head]) head++;
    while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
    var n = x.length - head - tail, m = y.length - head - tail, w = m + 1;
    for (i = 0; i < head; i++) put('same', x[i]);
    i = 0; j = 0;
    if (n && m && (n + 1) * w <= CAP) {
      var len = new Uint16Array((n + 1) * w); // len[i*w+j]: LCS of x from i and y from j
      for (var r = n - 1; r >= 0; r--) {
        var line = x[head + r];
        for (var c = m - 1; c >= 0; c--) {
          len[r * w + c] = line === y[head + c] ? len[(r + 1) * w + c + 1] + 1 : Math.max(len[(r + 1) * w + c], len[r * w + c + 1]);
        }
      }
      while (i < n && j < m) {
        if (x[head + i] === y[head + j]) { put('same', x[head + i]); i++; j++; }
        else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) put('del', x[head + i++]);
        else put('add', y[head + j++]);
      }
    }
    while (i < n) put('del', x[head + i++]);
    while (j < m) put('add', y[head + j++]);
    for (i = x.length - tail; i < x.length; i++) put('same', x[i]);
    return out;
  }

  // ---- match ----
  var FILLER = new Set('a an the to and or of for in on with add update fix make build create implement write'.split(' '));
  // Lower-cased words without the filler, unless that leaves nothing.
  function words(s) {
    var all = String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    var kept = all.filter(function (w) { return !FILLER.has(w); });
    return new Set(kept.length ? kept : all);
  }
  // Half or more of the shorter side's words, and never on one shared word unless the two are the same.
  function overlaps(a, b) {
    var shared = 0;
    a.forEach(function (w) { if (b.has(w)) shared++; });
    return shared * 2 >= Math.min(a.size, b.size) && (shared > 1 || (shared === 1 && a.size === 1 && b.size === 1));
  }

  // The plan's steps: its "Task/Step/Phase N" headings, else its top-level numbered items, else its bullets.
  function steps(markdown) {
    var heads = [], numbered = [], bullets = [], open = null, m, h;
    lines(markdown).forEach(function (line) {
      if (open) { if (closes(line, open)) open = null; return; }
      if ((open = fence(line))) return;
      var item = ITEM.exec(line), f = item && !rule(line) && fence(item[3]);
      if (f) { f.indent = item[1].length + item[2].length + 1; open = f; return; }
      if ((h = heading(line))) { if (/^(task|step|phase)\s*\d/i.test(h.text)) heads.push(h.text); }
      else if ((m = ITEM.exec(line)) && !m[1] && !rule(line)) (/\d/.test(m[2]) ? numbered : bullets).push(m[3]);
    });
    return (heads.length ? heads : numbered.length ? numbered : bullets)
      .map(function (s) { return s.trim().replace(/^\[[ xX]\] /, '').replace(/[*`]/g, ''); }).filter(Boolean);
  }

  // tasks: [{id, subject}]. { steps: [{text, task | null}], unplanned: [task] }. text is raw: escape it to show it.
  function match(markdown, tasks) {
    var list = (tasks || []).map(function (t) { return { task: t, words: words(t.subject), used: false }; });
    var out = steps(markdown).map(function (text) {
      var w = words(text), best = null, score = 0;
      list.forEach(function (t) {
        if (!overlaps(w, t.words)) return;
        t.used = true;
        var n = 0;
        w.forEach(function (x) { if (t.words.has(x)) n++; });
        var s = n / (w.size + t.words.size - n);
        if (s > score) { score = s; best = t.task; }
      });
      return { text: text, task: best };
    });
    return { steps: out, unplanned: list.filter(function (t) { return !t.used; }).map(function (t) { return t.task; }) };
  }

  return { render: render, diff: diff, match: match };
});
