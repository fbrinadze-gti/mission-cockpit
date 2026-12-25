/*
 * Mission Cockpit — the Flight Plan renderer (v1.7.0).
 * Pure: state in, SVG string out. No DOM, no globals, so the cockpit page and the team board
 * draw the same chart, and Node tests can check it byte for byte.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.CockpitGantt = factory(root.CockpitCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var esc = Core.label, dur = Core.dur, clockStr = Core.clockStr, hhmmss = Core.hhmmss;
  // Light theme: the renderer writes colors straight into SVG attributes, so swap them on the way out.
  var LIGHT = { '#3ee08f': '#1a7f37', '#ffb347': '#a35a00', '#ff5d5d': '#cf222e', '#4fd1ff': '#0969da', '#a78bfa': '#8250df',
    '#7b8a99': '#57606a', '#46525e': '#8c959f', '#e6edf3': '#1f2933', '#8fa0b0': '#57606a', '#2b3743': '#c4cdd5',
    '#2c6e4f': '#8fd3a8', '#141c25': '#eef1f4', '#0a0f14': '#f0f3f6', '#1b2530': '#d8dee4', '#03121a': '#ffffff',
    '#fff': '#0d1117', '#ffffff': '#0d1117', '#ff6bd6': '#bf3989', '#b6f35a': '#456f0c', '#ffa94d': '#bc4c00',
    '#5eead4': '#0f766e', '#f87171': '#b91c1c', '#facc15': '#8a5c00', '#2a1d05': '#fff4e0' };
  var PALETTE = ['#4fd1ff', '#ff6bd6', '#b6f35a', '#ffa94d', '#a78bfa', '#5eead4', '#f87171', '#facc15'];
  var TICKS = [5e3, 10e3, 15e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3, 7200e3, 14400e3];

  // Swap colours only inside the attributes that carry them. Walking attributes in order keeps a
  // title tooltip whole, and esc() leaves no quotes in user text, so '#fff' in a task name stays as typed.
  function th(html, theme) {
    if (theme !== 'light') return html;
    return html.replace(/([\w-]+)="([^"]*)"/g, function (a, name, val) {
      return /^(fill|stroke|style)$/.test(name) ? name + '="' + val.replace(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi, function (m) { return LIGHT[m.toLowerCase()] || m; }) + '"' : a;
    });
  }
  function shortType(t) { t = String(t || 'agent').split(':').pop(); return t.toUpperCase().slice(0, 16); }
  function color(st, key) {
    if (key === 'main' || !key) return '#e6edf3';
    if (key === 'user') return '#ffffff';
    var a = st.agents[key]; return a ? PALETTE[a.idx % PALETTE.length] : '#e6edf3';
  }
  function ownerOf(st, tk) {
    if (tk.agentKey && st.agents[tk.agentKey]) return { key: tk.agentKey, name: shortType(st.agents[tk.agentKey].type) };
    if (tk.owner) return { key: null, name: String(tk.owner).toUpperCase().slice(0, 16) };
    return tk.status === 'pending' ? null : { key: 'main', name: 'MAIN' };
  }
  function sdur(ms) { return (ms < 0 ? '−' : '+') + dur(Math.abs(ms)); }
  // Plan vs. actual for mission m. REPLAY squeezes the gaps between events, so its own times can't be
  // held against forecasts made in real time: pass the recording (`truth`) and this returns its real
  // figures, with each ghost drawn in proportion to the replayed bar (`shown`).
  function pvaFor(st, m, truth) {
    var p = Core.planVsActual(st, m);
    if (!p || !truth) return p;
    var r = Core.planVsActual(truth, m);
    if (!r) return p;
    Object.keys(r.tasks).forEach(function (k) { var tk = st.tasks[k], x = r.tasks[k]; if (tk && tk.done && tk.started && x.ratio > 0) x.shown = (tk.done - tk.started) / x.ratio; });
    return r;
  }
  // One event mark: a small glyph at (xm, cy); its full-height line [y1, y2] shows on hover or focus (D11).
  // Failures are a red triangle, an agent looping an amber circle, a context compaction a violet diamond.
  // quiet: no keyboard stop. On the page a mark's words are in its row's Details, and a long mission has hundreds.
  function markGlyph(mk, xm, cy, y1, y2, quiet) {
    var k = mk.kind, c = k === 'err' ? '#ff5d5d' : k === 'compact' ? '#a78bfa' : '#ffb347';
    var sq = '<rect x="' + (xm - 3.5) + '" y="' + (cy - 3.5) + '" width="7" height="7" ';
    var shape = k === 'err' ? '<path d="M' + (xm - 4.5) + ',' + (cy - 3) + ' l4.5,7 l4.5,-7 z" fill="' + c + '"/>'
      : k === 'loop' ? '<circle cx="' + xm + '" cy="' + cy + '" r="4" fill="' + c + '"/>'
      : sq + 'fill="' + c + '" transform="rotate(45 ' + xm + ' ' + cy + ')"/>';
    var label = hhmmss(mk.t) + '  ' + mk.text;
    return '<g class="mark"' + (quiet ? '' : ' tabindex="0"') + ' role="img" aria-label="' + esc(label) + '"><title>' + esc(label) + '</title><line class="mline" x1="' + xm + '" y1="' + y1 + '" x2="' + xm + '" y2="' + y2 +
      '" stroke="' + c + '" stroke-opacity=".5"' + (k === 'compact' ? ' stroke-dasharray="6 3"' : '') + '/>' +
      '<rect x="' + (xm - 7) + '" y="' + (cy - 7) + '" width="14" height="14" fill="transparent"/>' + shape + '</g>';
  }
  function tickStep(chartW, span, steps) {
    for (var i = 0; i < steps.length; i++) if (chartW / (span / steps[i]) >= 78) return steps[i];
    return steps[steps.length - 1];
  }
  // The clock axis goes on to 8 h, 12 h and a day, for a long mission on a narrow chart. The elapsed one stays as it was.
  var CLOCK_TICKS = TICKS.filter(function (s) { return s >= 60e3; }).concat([28800e3, 43200e3, 86400e3]);
  var GAP = 7.99; // px at least between two clock labels, taken as 7 px a letter
  function zone(t) { return new Date(t).getTimezoneOffset() * 60e3; }
  // The axis from lo to lo + span as [time, label] pairs. clock: round local times as this browser writes them, with
  // the date in place of midnight; seconds only when the ticks are under a minute apart. Else: the time since t0.
  function ticks(t0, lo, span, chartW, clock) {
    var out = [], v;
    if (!clock) {
      var step = tickStep(chartW, span, TICKS);
      for (v = t0; v - lo <= span; v += step) out.push([v, clockStr(v - t0).replace(/^T\+/, '+')]);
      return out;
    }
    var fine = tickStep(chartW, span, TICKS), by = fine < 60e3 ? fine : tickStep(chartW, span, CLOCK_TICKS);
    var time = new Intl.DateTimeFormat([], by < 60e3 ? { hour: 'numeric', minute: '2-digit', second: '2-digit' } : { hour: 'numeric', minute: '2-digit' });
    var day = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
    // Stepped on the wall clock and turned back one by one, so a clock change does not move the later ticks off the hour.
    for (var w = Math.ceil((lo - zone(lo)) / by) * by; (v = w + zone(w + zone(lo))) - lo <= span; w += by) {
      var d = new Date(v);
      out.push([v, (d.getHours() || d.getMinutes() || d.getSeconds() ? time : day).format(v)]);
    }
    return out;
  }
  // MAIN, then this mission's sub-agents in launch order: {key, s, e}.
  function lanesOf(st, m, t) {
    var ms = st.missions[m - 1], end = st.missions[m] ? st.missions[m].started : t;
    return [{ key: 'main', s: ms.started, e: end }].concat(Core.missionAgents(st, m).map(function (a) { return { key: a.key, s: a.launched, e: a.stopped || t }; }));
  }

  // What "Now" shows: from the present as far ahead as the forecast finish (`end`), and as far back again, at least
  // 30 minutes and never before the mission's start.
  function windowOf(t0, now, end) {
    var ahead = Math.max(0, end - now);
    return { from: Math.max(t0, now - Math.max(1800e3, ahead)), to: Math.max(end, now) };
  }

  // TASKS view: one row per task. opts = { now, width (of the chart's box), theme, truth }.
  // opts.layout (the cockpit page) hands the drawing to desk(), below: { left, height, over (nothing is going on any
  // more), rows: { task key: { y, h, cy, tone, color, folded (it shares a row with others: bar only) } } }. Without
  // it the chart draws its own rows and labels, as on the team board.
  // Returns null when the mission has no tasks, else { svg, width, height, sch, fc, kinds, pva }.
  function tasks(st, m, opts) {
    var list = Core.missionTasks(st, m);
    if (!list.length) return null;
    var t = opts.now, fc = Core.forecast(st, m, t), sch = fc.sch, crit = fc.critical;
    var mission = st.missions[m - 1];
    var t0 = Math.min.apply(null, list.map(function (x) { return x.created; }).concat([mission ? mission.started : t]));
    var t1 = t0;
    var pva = pvaFor(st, m, opts.truth); // ghosts only once the mission is done (P2)
    list.forEach(function (x) { t1 = Math.max(t1, sch[x.key].e); if (pva && pva.tasks[x.key]) t1 = Math.max(t1, x.started + x.predicted); });
    t1 = Math.max(t1, t, t0 + 30e3);
    if (opts.layout) return desk(st, list, opts, { fc: fc, pva: pva, t0: t0, t1: t1 });
    var W = Math.max(640, opts.width - 2);
    var labelW = Math.min(330, Math.max(230, W * 0.32)), rightPad = 96, top = 30, rowH = 30;
    var chartW = W - labelW - rightPad;
    var span = (t1 - t0) * 1.03;
    function X(v) { return labelW + (v - t0) / span * chartW; }
    var H = top + list.length * rowH + 14;
    var idx = {}; list.forEach(function (x, i) { idx[x.key] = i; });
    function Y(i) { return top + i * rowH + rowH / 2; }

    var out = [];
    out.push('<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#7b8a99" stroke-opacity=".35" stroke-width="2"/></pattern>' +
      '<pattern id="hatchA" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,179,71,.35)" stroke-width="2"/></pattern>' +
      '<marker id="arrA" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#ffb347"/></marker>' +
      '<marker id="arrG" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#2c6e4f"/></marker></defs>');

    // time grid
    out.push('<rect x="0" y="0" width="' + W + '" height="' + (top - 6) + '" fill="#0a0f14"/>');
    ticks(t0, t0, span, chartW).forEach(function (tick) {
      var x = X(tick[0]), lbl = tick[1];
      out.push('<line x1="' + x + '" y1="' + (top - 6) + '" x2="' + x + '" y2="' + H + '" stroke="#141c25"/>');
      out.push('<text x="' + (x + 4) + '" y="16" fill="#7b8a99" font-size="11">' + lbl + '</text>');
    });
    out.push('<text x="12" y="16" fill="#7b8a99" font-size="11" letter-spacing="1.5">TASK</text>');
    out.push('<line x1="' + labelW + '" y1="0" x2="' + labelW + '" y2="' + H + '" stroke="#1b2530"/>');

    // dependency arrows (under bars)
    list.forEach(function (tk) {
      tk.blockedBy.forEach(function (bk) {
        if (idx[bk] == null) return;
        var b = st.tasks[bk], sb = sch[bk], s2 = sch[tk.key];
        var x1 = X(sb.e), y1 = Y(idx[bk]), x2 = Math.max(X(s2.s), labelW + 4), y2 = Y(idx[tk.key]);
        var ok = b.status === 'completed';
        var d;
        if (x2 - x1 >= 14) d = 'M' + x1 + ',' + y1 + ' H' + (x1 + 7) + ' V' + y2 + ' H' + (x2 - 1);
        else { var ym = y2 + (y2 > y1 ? -rowH / 2 : rowH / 2); d = 'M' + x1 + ',' + y1 + ' h7 V' + ym + ' H' + (x2 - 9) + ' V' + y2 + ' H' + (x2 - 1); }
        out.push('<path class="dep ' + (ok ? 'ok' : 'wait') + (crit[bk] && crit[tk.key] ? ' crit' : '') + '" data-from="' + Core.esc(bk) + '" data-to="' + Core.esc(tk.key) + '" d="' + d + '" marker-end="url(#' + (ok ? 'arrG' : 'arrA') + ')"/>');
      });
    });

    // rows
    var maxChars = Math.floor((labelW - 78) / 7);
    list.forEach(function (tk, i) {
      var y = top + i * rowH, cy = Y(i), s = sch[tk.key];
      var blocked = Core.isBlocked(st, tk);
      var own = ownerOf(st, tk), oc = own ? color(st, own.key) : '#7b8a99';
      var word = tk.status === 'completed' ? 'done' : tk.status === 'in_progress' ? 'in flight' : blocked ? 'blocked' : 'ready';
      var g = ['<g class="row" data-key="' + Core.esc(tk.key) + '" tabindex="0" role="button" aria-label="' + esc('Task #' + tk.id + ': ' + tk.subject + ', ' + word) + '">'];
      g.push('<rect class="row-bg" x="0" y="' + y + '" width="' + W + '" height="' + rowH + '"/>');
      // status glyph
      var gc = tk.status === 'completed' ? '#3ee08f' : tk.status === 'in_progress' ? '#ffb347' : blocked ? '#ff5d5d' : '#7b8a99';
      if (tk.status === 'completed') g.push('<path d="M10,' + cy + ' l3,3 l6,-7" stroke="' + gc + '" stroke-width="2" fill="none"/>');
      else if (tk.status === 'in_progress') g.push('<circle class="pulse" cx="15" cy="' + cy + '" r="4.5" fill="' + gc + '"/>');
      else if (blocked) g.push('<rect x="10.5" y="' + (cy - 4.5) + '" width="9" height="9" fill="none" stroke="' + gc + '" stroke-width="1.5"/><line x1="11" y1="' + (cy + 4) + '" x2="19" y2="' + (cy - 4) + '" stroke="' + gc + '" stroke-width="1.5"/>');
      else g.push('<circle cx="15" cy="' + cy + '" r="4" fill="none" stroke="' + gc + '" stroke-width="1.5"/>');
      g.push('<text x="28" y="' + (cy + 4) + '" fill="#7b8a99" font-size="11">#' + esc(tk.id) + '</text>');
      var label = tk.status === 'in_progress' && tk.activeForm ? tk.activeForm : tk.subject;
      g.push('<text x="' + (34 + (String(tk.id).length + 1) * 7) + '" y="' + (cy + 4) + '" fill="' + (tk.status === 'completed' ? '#8fa0b0' : '#e6edf3') + '" font-size="12">' + esc(Core.trunc(label, maxChars - String(tk.id).length)) + '</text>');

      // queue wait
      var xs = X(s.s), xe = Math.max(X(s.e), xs + 3), bh = 14, by = cy - bh / 2;
      var pv = pva && pva.tasks[tk.key], xg = xe;
      if (pv) { xg = X(tk.started + (pv.shown != null ? pv.shown : pv.predicted)); g.push('<rect x="' + xs + '" y="' + (by - 3) + '" width="' + Math.max(3, xg - xs) + '" height="' + (bh + 6) + '" fill="none" stroke="#e6edf3" stroke-opacity=".7" stroke-dasharray="3 2"/>'); }
      if (tk.started && tk.started - tk.created > 1000) g.push('<line x1="' + X(tk.created) + '" y1="' + cy + '" x2="' + X(tk.started) + '" y2="' + cy + '" stroke="#2b3743" stroke-dasharray="1 3"/>');
      if (tk.status === 'completed') {
        g.push('<rect x="' + xs + '" y="' + by + '" width="' + (xe - xs) + '" height="' + bh + '" fill="#3ee08f" opacity=".78"/>');
      } else if (tk.status === 'in_progress') {
        var xn = X(t), stalled = Core.isStalled(st, tk, t);
        g.push('<rect x="' + xs + '" y="' + by + '" width="' + Math.max(3, xn - xs) + '" height="' + bh + '" fill="#ffb347"' + (stalled ? ' stroke="#ff5d5d" stroke-width="2" opacity=".55"' : '') + '/>');
        var lp = own && own.key ? st.loops[own.key] : null; // STALLED wins: nothing is happening, so nothing is going round
        if (stalled) g.push('<text x="' + (xn + 8) + '" y="' + (by - 2) + '" fill="#ff5d5d" font-size="11" letter-spacing="1">STALLED ' + esc(dur(t - Core.lastActivity(st, tk))) + '</text>');
        else if (lp) g.push('<text x="' + (xn + 8) + '" y="' + (by - 2) + '" fill="#ffb347" font-size="11" font-weight="700" letter-spacing="1"><title>' + esc(lp.text) + '</title>LOOPING</text>');
        if (xe > xn) g.push('<rect x="' + xn + '" y="' + by + '" width="' + (xe - xn) + '" height="' + bh + '" fill="url(#hatchA)" stroke="#ffb347" stroke-dasharray="3 2" stroke-opacity=".6"/>');
        g.push('<circle class="pulse" cx="' + xn + '" cy="' + cy + '" r="3" fill="#fff"/>');
      } else {
        g.push('<rect x="' + xs + '" y="' + by + '" width="' + (xe - xs) + '" height="' + bh + '" fill="url(#hatch)" stroke="' + (blocked ? '#ff5d5d' : '#7b8a99') + '" stroke-opacity="' + (blocked ? '.8' : '.5') + '" stroke-dasharray="3 2"/>');
      }
      if (crit[tk.key]) g.push('<rect class="crit-bar" x="' + xs + '" y="' + (by + bh + 2) + '" width="' + (xe - xs) + '" height="2"/>'); // critical path: an underline (D12)
      if (own) {
        g.push('<rect x="' + xs + '" y="' + by + '" width="3" height="' + bh + '" fill="' + oc + '"/>');
      }
      if (own || pv) {
        var diff = pv ? pv.actual - pv.predicted : 0;
        g.push('<text x="' + (Math.max(xe, xg) + 6) + '" y="' + (cy + 4) + '" font-size="11" letter-spacing="1">' + (own ? '<tspan fill="' + oc + '">' + esc(own.name) + '</tspan>' : '') +
          (pv ? '<tspan fill="' + (diff > 0 ? '#ffb347' : '#3ee08f') + '"' + (own ? ' dx="8"' : '') + '>' + esc(sdur(diff)) + '</tspan>' : '') + '</text>');
      }
      g.push('</g>');
      out.push(g.join(''));
    });

    // event marks: on the row of the task their agent was running, else on the axis strip (S7)
    st.marks.forEach(function (mk) {
      if (mk.t < t0 || mk.t > t1) return;
      var rk = Core.markRow(st, mk), ym = rk != null && idx[rk] != null ? top + idx[rk] * rowH + 5 : top - 9.5;
      out.push(markGlyph(mk, X(mk.t), ym, top - 6, H));
    });

    // now line
    var xn2 = X(t);
    out.push('<line x1="' + xn2 + '" y1="' + (top - 8) + '" x2="' + xn2 + '" y2="' + H + '" stroke="#4fd1ff" stroke-dasharray="2 3" opacity=".8"/>');
    out.push('<rect x="' + (xn2 - 18) + '" y="' + (top - 18) + '" width="36" height="14" fill="#4fd1ff"/><text x="' + xn2 + '" y="' + (top - 7) + '" text-anchor="middle" fill="#03121a" font-size="11" font-weight="700" letter-spacing="1">NOW</text>');

    // Only the kinds this view shows go in the legend (D10).
    var kinds = {};
    list.forEach(function (x) {
      kinds[x.status === 'completed' ? 'done' : x.status === 'in_progress' ? 'inflight' : Core.isBlocked(st, x) ? 'blocked' : 'forecast'] = 1;
      if (sch[x.key].proj) kinds.forecast = 1;
      if (crit[x.key]) kinds.critical = 1;
    });
    st.marks.forEach(function (mk) { if (mk.t >= t0 && mk.t <= t1) kinds[mk.kind] = 1; });
    if (pva) kinds.ghost = 1;
    return { svg: th(out.join(''), opts.theme), width: W, height: H, sch: sch, fc: fc, kinds: kinds, pva: pva };
  }

  // The cockpit page's axis: the clock on the wall, but not where "Now" would cover it. xn: where now is, or null.
  function clockAxis(t0, lo, span, X, left, W, xn) {
    var out = ['<g class="axis">'], nowX = xn === null ? null : Math.min(Math.max(xn, left + 14), W - 30), free = -Infinity;
    ticks(t0, lo, span, W - left - 16, true).forEach(function (tick) {
      var half = tick[1].length * 3.5, x = Math.min(Math.max(X(tick[0]), left + half), W - 16 - half);
      if ((nowX !== null && Math.abs(x - nowX) < half + 22) || x - half < free) return;
      free = x + half + GAP;
      out.push('<text x="' + x + '" y="16" fill="#7b8a99" font-size="12">' + tick[1] + '</text>');
    });
    if (nowX !== null) out.push('<text x="' + nowX + '" y="16" class="now" font-size="12">Now</text>');
    return out.join('') + '</g>';
  }

  // The cockpit page's timeline (v1.14.0): one rounded track per row behind the rows the page lays out itself, which
  // say in words what each bar is. Solid is what happened, pale is the forecast, the upright mark is now. Colours are
  // the page's own, by class or in at.color. opts.window shows windowOf instead of the whole mission: bars are cut at
  // the left edge, and what ended before it is not drawn. d: what tasks() worked out.
  function desk(st, list, opts, d) {
    var L = opts.layout, t = opts.now, sch = d.fc.sch, pva = d.pva, W = opts.width, H = L.height, top = 24, bh = 16;
    var win = opts.window && !L.over ? windowOf(d.t0, t, d.t1) : { from: d.t0, to: d.t1 }, lo = win.from, hi = win.to;
    var chartW = W - L.left - 16, span = (hi - lo) * 1.03, xn = X(t), out = [], kinds = {}, rows = {}, lines = [];
    function X(v) { return Math.max(L.left, L.left + (v - lo) / span * chartW); }
    function bar(name, cls, x, w, cy, more) { return '<rect x="' + x + '" y="' + (cy - bh / 2) + '" width="' + w + '" height="' + bh + '" ' + more + ' rx="8" class="' + cls + '" data-bar="' + Core.esc(name) + '"/>'; }
    out.push('<defs><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z"/></marker></defs>');

    out.push(clockAxis(d.t0, lo, span, X, L.left, W, L.over ? null : xn));

    list.forEach(function (tk) { rows[tk.key] = L.rows[tk.key]; if (lines.indexOf(rows[tk.key].cy) < 0) lines.push(rows[tk.key].cy); });
    lines.forEach(function (cy) { out.push('<rect class="trk" x="' + L.left + '" y="' + (cy - bh / 2) + '" width="' + chartW + '" height="' + bh + '" rx="8"/>'); });

    // What waits for what: drawn, and shown while its row is pointed at or in focus.
    var deps = [];
    list.forEach(function (tk) {
      tk.blockedBy.forEach(function (bk) {
        if (!rows[bk] || sch[bk].e < lo || sch[tk.key].e < lo) return; // one end is not here
        var x1 = X(sch[bk].e), y1 = rows[bk].cy, x2 = Math.max(X(sch[tk.key].s), L.left + 4), y2 = rows[tk.key].cy, ok = st.tasks[bk].status === 'completed';
        var path = x2 - x1 >= 14 ? 'M' + x1 + ',' + y1 + ' H' + (x1 + 7) + ' V' + y2 + ' H' + (x2 - 1)
          : 'M' + x1 + ',' + y1 + ' h7 V' + (y2 + (y2 > y1 ? -15 : 15)) + ' H' + (x2 - 9) + ' V' + y2 + ' H' + (x2 - 1);
        deps.push('<path class="dep ' + (ok ? 'ok' : 'wait') + '" data-from="' + Core.esc(bk) + '" data-to="' + Core.esc(tk.key) + '" d="' + path + '" marker-end="url(#arr)"/>');
      });
    });

    list.forEach(function (tk) {
      var at = rows[tk.key], cy = at.cy, s = sch[tk.key], fill = 'fill="' + at.color + '"', pv = pva && pva.tasks[tk.key], xs = X(s.s), xe = Math.max(X(s.e), xs + 5);
      kinds[at.tone] = 1;
      if (s.proj) kinds.forecast = 1;
      out.push('<g class="row" data-key="' + Core.esc(tk.key) + '"' + (at.folded ? '>' : ' tabindex="0" role="button" aria-label="' + esc('Task #' + tk.id + ': ' + tk.subject + ', files and timing') + '">') +
        '<rect class="row-bg" x="0" y="' + at.y + '" width="' + W + '" height="' + at.h + '"/>');
      if (s.e >= lo) { // else it was over before the window: the row, no bar
        if (pv) out.push('<rect class="ghost" x="' + xs + '" y="' + (cy - 11) + '" width="' + Math.max(5, X(tk.started + (pv.shown != null ? pv.shown : pv.predicted)) - xs) + '" height="22" rx="6" fill="none"/>');
        var solid = tk.status === 'completed' ? xe : tk.status === 'in_progress' ? Math.max(xn, xs + 5) : xs;
        if (xe > solid) out.push(bar(tk.key + ':next', 'next', solid > xs ? solid - 8 : xs, xe - (solid > xs ? solid - 8 : xs), cy, fill));
        if (solid > xs) out.push(bar(tk.key + ':past', 'past', xs, solid - xs, cy, fill));
      }
      out.push('</g>');
    });
    if (!L.over) lines.forEach(function (cy, i) { out.push('<rect class="nowm" x="' + (xn - 1) + '" y="' + (cy - 12) + '" width="2" height="24" rx="1" data-bar="now:' + i + '"/>'); });
    out = out.concat(deps);

    // Event marks: on the row of the task their agent was running, else beside the axis (S7).
    st.marks.forEach(function (mk) {
      if (mk.t < lo || mk.t > hi) return;
      kinds[mk.kind] = 1;
      var rk = Core.markRow(st, mk);
      out.push(markGlyph(mk, X(mk.t), rk != null && rows[rk] ? rows[rk].cy - 14 : top, top, H, true).replace(/#ff5d5d/g, 'var(--dim)').replace(/#ffb347/g, 'var(--stuck)')); // red is for stuck alone
    });
    if (pva) kinds.ghost = 1;
    return { svg: out.join(''), width: W, height: H, sch: sch, fc: d.fc, kinds: kinds, pva: pva };
  }

  // AGENTS view (#14): one lane per agent. Same opts as tasks(). opts.layout (the cockpit page) hands the drawing
  // to deskLanes(), below: { phone, over (nothing is going on any more), tone(key) -> [word, colour, class] }.
  // Returns null before the mission starts, else { svg, width, height, fc, kinds, pva }.
  function lanes(st, m, opts) {
    var ms = st.missions[m - 1];
    if (!ms) return null;
    var t = opts.now, runC = '#ffb347', lns = lanesOf(st, m, t), fc = Core.forecast(st, m, t);
    var t0 = ms.started, t1 = t0;
    lns.forEach(function (ln) { t1 = Math.max(t1, ln.e); });
    Core.missionTasks(st, m).forEach(function (tk) { if (fc.sch[tk.key]) t1 = Math.max(t1, fc.sch[tk.key].e); });
    t1 = Math.max(t1, t0 + 30e3);
    if (opts.layout) return deskLanes(st, m, lns, opts, { fc: fc, t0: t0, t1: t1 });
    var W = Math.max(640, opts.width - 2), labelW = Math.min(300, Math.max(210, W * 0.26)), rightPad = 40, strip = 34, top = 30 + strip, rowH = 34;
    var chartW = W - labelW - rightPad;
    var span = (t1 - t0) * 1.03, H = top + lns.length * rowH + 14, kinds = { busy: 1 }, idx = {};
    function X(v) { return labelW + (v - t0) / span * chartW; }
    lns.forEach(function (ln, i) { idx[ln.key] = i; });
    var out = ['<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#7b8a99" stroke-opacity=".35" stroke-width="2"/></pattern></defs>'];
    out.push('<rect x="0" y="0" width="' + W + '" height="24" fill="#0a0f14"/>');
    ticks(t0, t0, span, chartW).forEach(function (tick) {
      var gx = X(tick[0]);
      out.push('<line x1="' + gx + '" y1="24" x2="' + gx + '" y2="' + H + '" stroke="#141c25"/><text x="' + (gx + 4) + '" y="16" fill="#7b8a99" font-size="11">' + tick[1] + '</text>');
    });
    out.push('<text x="12" y="16" fill="#7b8a99" font-size="11" letter-spacing="1.5">AGENT</text><line x1="' + labelW + '" y1="0" x2="' + labelW + '" y2="' + H + '" stroke="#1b2530"/>');
    // busy at once (S6): how many agents were making tool calls at each moment
    var bao = Core.busyAtOnce(st, lns.map(function (l) { return l.key; }), t0, t1), sy = 30, sh = strip - 10, maxN = Math.max(1, lns.length);
    var d = 'M' + X(t0) + ',' + (sy + sh);
    bao.steps.forEach(function (p) { d += ' H' + X(p[0]) + ' V' + (sy + sh - p[1] / maxN * sh); });
    d += ' H' + X(t1) + ' V' + (sy + sh) + ' Z';
    out.push('<text x="12" y="' + (sy + 15) + '" fill="#7b8a99" font-size="11" letter-spacing="1">BUSY AT ONCE</text><path d="' + d + '" fill="#4fd1ff" fill-opacity=".22" stroke="#4fd1ff" stroke-opacity=".6"/>');
    if (bao.peak.n) out.push('<text x="' + Math.min(X(bao.peak.t) + 4, W - 150) + '" y="' + (sy + 10) + '" fill="#e6edf3" font-size="11">peak ' + bao.peak.n + ' at ' + hhmmss(bao.peak.t) + '</text>');
    lns.forEach(function (ln, i) {
      var y = top + i * rowH, cy = y + rowH / 2, c = color(st, ln.key), a = st.agents[ln.key];
      var run = ln.key === 'main' ? Core.missionState(st, m) === 'live' : a.status === 'running';
      var label = ln.key === 'main' ? 'MAIN' : shortType(a.type), st8 = ln.key === 'main' ? (run ? 'live' : 'idle') : a.status;
      var g = ['<g class="row lane" data-key="lane:' + Core.esc(ln.key) + '" tabindex="0" role="button" aria-label="' + esc('Agent ' + label + ', ' + st8) + '">'];
      g.push('<rect class="row-bg" x="0" y="' + y + '" width="' + W + '" height="' + rowH + '"/>');
      g.push('<circle cx="15" cy="' + cy + '" r="4" fill="' + (run ? c : 'none') + '" stroke="' + c + '" stroke-width="1.5"/>');
      g.push('<text x="28" y="' + (cy + 4) + '" fill="' + c + '" font-size="12" font-weight="700" letter-spacing="1">' + esc(label) + '</text>');
      g.push('<text x="' + (labelW - 10) + '" y="' + (cy + 4) + '" text-anchor="end" fill="#7b8a99" font-size="11">' + esc(ln.key === 'main' ? 'orchestrator' : Core.trunc(a.desc, Math.floor((labelW - 48 - label.length * 8.5) / 7))) + '</text>');
      var xs = X(ln.s), xe = Math.max(X(ln.e), xs + 2), b = Core.busyStats(st, ln.key, ln.s, ln.e);
      g.push('<line x1="' + xs + '" y1="' + cy + '" x2="' + xe + '" y2="' + cy + '" stroke="#2b3743"/>');
      b.idle.forEach(function (gp) { kinds.idle = 1; g.push('<rect x="' + X(gp[0]) + '" y="' + (cy - 8) + '" width="' + Math.max(1, X(gp[1]) - X(gp[0])) + '" height="16" fill="url(#hatch)"/>'); });
      // the agent's tasks (S5): green done, amber in flight, dashed forecast
      Core.missionTasks(st, m).forEach(function (tk) {
        if ((tk.agentKey || 'main') !== ln.key || !tk.started) return;
        var sx = X(tk.started), ex = X(tk.done || t);
        if (tk.status === 'completed') { kinds.done = 1; g.push('<rect x="' + sx + '" y="' + (cy - 6) + '" width="' + Math.max(2, ex - sx) + '" height="9" fill="#3ee08f" opacity=".78"><title>' + esc('#' + tk.id + ' ' + tk.subject) + '</title></rect>'); }
        else if (tk.status === 'in_progress') {
          kinds.inflight = 1;
          g.push('<rect x="' + sx + '" y="' + (cy - 6) + '" width="' + Math.max(2, ex - sx) + '" height="9" fill="' + runC + '"><title>' + esc('#' + tk.id + ' ' + tk.subject) + '</title></rect>');
          var f = fc.sch[tk.key]; if (f && X(f.e) > ex) { kinds.forecast = 1; g.push('<rect x="' + ex + '" y="' + (cy - 6) + '" width="' + (X(f.e) - ex) + '" height="9" fill="none" stroke="' + runC + '" stroke-opacity=".6" stroke-dasharray="3 2"/>'); }
        }
      });
      ((st.busy[ln.key] || {}).iv || []).forEach(function (iv) {
        if (iv[1] < ln.s || iv[0] > ln.e) return;
        g.push('<rect x="' + X(Math.max(iv[0], ln.s)) + '" y="' + (cy + 5) + '" width="' + Math.max(1.5, X(Math.min(iv[1], ln.e)) - X(Math.max(iv[0], ln.s))) + '" height="3" fill="#e6edf3" opacity=".8"/>');
      });
      g.push('<text x="' + Math.min(xe + 6, W - rightPad + 2) + '" y="' + (cy + 4) + '" fill="#7b8a99" font-size="11">' + b.pct + '%</text>');
      g.push('</g>'); out.push(g.join(''));
    });
    st.marks.forEach(function (mk) {
      if (mk.t < t0 || mk.t > t1) return;
      kinds[mk.kind] = 1;
      var li = mk.agent != null ? idx[mk.agent] : null;
      out.push(markGlyph(mk, X(mk.t), li != null ? top + li * rowH + 6 : 24 - 9, 24, H));
    });
    var xn = X(t);
    out.push('<line x1="' + xn + '" y1="24" x2="' + xn + '" y2="' + H + '" stroke="#4fd1ff" stroke-dasharray="2 3" opacity=".8"/>');
    return { svg: th(out.join(''), opts.theme), width: W, height: H, fc: fc, kinds: kinds, pva: pvaFor(st, m, opts.truth) };
  }

  // An agent's name on the page: its type, without the plugin it comes from.
  function agentName(st, key) {
    return key === 'main' ? (st.meta.app === 'codex' ? 'Codex' : 'Claude') : String((st.agents[key] || {}).type || 'agent').split(':').pop();
  }
  // The cockpit page's agents chart (v1.14.0): the timeline's look, one row per agent. The upper bar is the time an agent
  // was there, with its tasks on it; the thin line under it is when it made tool calls. Colours are the page's own. On a
  // phone a row is 44 px: one line of text, and the bar under it. d: what lanes() worked out.
  function deskLanes(st, m, lns, opts, d) {
    var L = opts.layout, t = opts.now, W = opts.width, top = 26, rowH = L.phone ? 44 : 54, bh = L.phone ? 12 : 16;
    var left = L.phone ? 16 : (W - 24) / 2.7 + 24, chartW = W - left - 16, span = (d.t1 - d.t0) * 1.03, H = top + (lns.length + 1) * rowH;
    var xn = X(t), room = (L.phone ? W - 16 : left - 24) - 16, kinds = { busy: 1 }, idx = {}, tasks = Core.missionTasks(st, m);
    function X(v) { return Math.max(left, Math.min(W - 16, left + (v - d.t0) / span * chartW)); }
    function cyOf(i) { return top + i * rowH + (L.phone ? 31 : 25); }
    function bar(cls, x, x2, cy, h, more) { x = Math.min(x, W - 16 - h / 2); return '<rect class="' + cls + '" x="' + x + '" y="' + (cy - h / 2) + '" width="' + Math.max(h / 2, x2 - x) + '" height="' + h + '" rx="' + h / 2 + '"' + (more || ''); }
    // Cut short by an estimate of its width; the box it stands in cuts what a wide script needs beyond that.
    function words(y, name, word, rest) {
      var n = Core.trunc(name, Math.floor(room * (L.phone ? 0.5 : 1) / 8.5)), used = L.phone ? n.length * 8.5 + 8 : 0, w = word ? word + (rest ? '. ' : '') : '';
      var sub = (word ? '<tspan class="wd">' + esc(w) + '</tspan>' : '') + esc(Core.trunc(rest, Math.max(1, Math.floor((room - used) / 7) - w.length)));
      return '<svg x="16" y="' + y + '" width="' + room + '" height="' + (L.phone ? 24 : rowH) + '">' + (L.phone
        ? '<text class="ln" x="0" y="17">' + esc(n) + '<tspan class="ls" dx="8">' + sub + '</tspan></text>'
        : '<text class="ln" x="0" y="23">' + esc(n) + '</text><text class="ls" x="0" y="42">' + sub + '</text>') + '</svg>';
    }
    lns.forEach(function (ln, i) { idx[ln.key] = i + 1; });
    var out = [clockAxis(d.t0, d.t0, span, X, left, W, L.over ? null : xn)];

    // Busy at once (S6): how many agents were making tool calls at each moment.
    var bao = Core.busyAtOnce(st, lns.map(function (l) { return l.key; }), d.t0, d.t1), low = cyOf(0) + bh / 2, high = bh + (L.phone ? 0 : 10);
    out.push(words(top, 'Busy at once', '', bao.peak.n ? 'Most ' + bao.peak.n + ', at ' + new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(bao.peak.t) : 'Nobody yet') + bao.steps.map(function (p, i) {
      var h = p[1] / lns.length * high, x = X(p[0]), next = bao.steps[i + 1];
      return h ? '<rect class="load" x="' + x + '" y="' + (low - h) + '" width="' + Math.max(1, X(next ? next[0] : d.t1) - x) + '" height="' + h + '" rx="3"/>' : '';
    }).join(''));

    lns.forEach(function (ln) {
      var y = top + idx[ln.key] * rowH, cy = cyOf(idx[ln.key]), name = agentName(st, ln.key), tone = L.tone(ln.key), b = Core.busyStats(st, ln.key, ln.s, ln.e);
      var fill = ' fill="' + tone[1] + '"', mine = tasks.filter(function (tk) { return (tk.agentKey || 'main') === ln.key && tk.started; });
      kinds[tone[2].slice(2)] = 1;
      out.push('<path class="sep" d="M16,' + y + ' H' + W + '"/><g class="row lane ' + tone[2] + '" data-key="lane:' + Core.esc(ln.key) + '" tabindex="0" role="button" aria-label="' + esc(name + ', ' + tone[0].toLowerCase() + ', busy ' + b.pct + '%') + '">' +
        '<rect class="row-bg" x="0" y="' + y + '" width="' + W + '" height="' + rowH + '"/>' + words(y, name, tone[0], 'Busy ' + b.pct + '%' + (ln.key === 'main' || L.phone ? '' : '. ' + (st.agents[ln.key].desc || ''))) +
        bar('trk', left, W - 16, cy, bh, '/>'));
      if (mine.length) kinds.life = 1;
      out.push(bar(mine.length ? 'life' : 'past', X(ln.s), X(ln.e), cy, bh, (mine.length ? '' : fill) + '/>'));
      mine.forEach(function (tk) {
        var over = tk.status === 'completed', x = X(tk.started), x2 = X(tk.done || t), f = d.fc.sch[tk.key], title = '><title>' + esc('#' + tk.id + ' ' + tk.subject) + '</title></rect>';
        if (over) kinds.done = 1; else if (tk.status !== 'in_progress') return;
        if (!over && f && X(f.e) > x2) { kinds.ahead = 1; out.push(bar('next', Math.max(x, x2 - bh / 2), X(f.e), cy, bh, fill + title)); }
        out.push(bar('past', x, x2, cy, bh, (over ? ' fill="var(--good)"' : fill) + title));
      });
      ((st.busy[ln.key] || {}).iv || []).forEach(function (iv) {
        if (iv[1] >= ln.s && iv[0] <= ln.e) out.push(bar('call', X(Math.max(iv[0], ln.s)), X(Math.min(iv[1], ln.e)), cy + bh / 2 + 4, 3, '/>'));
      });
      if (!L.over) out.push('<rect class="nowm" x="' + (xn - 1) + '" y="' + (cy - bh / 2 - 4) + '" width="2" height="' + (bh + 8) + '" rx="1"/>');
      out.push('</g>');
    });
    st.marks.forEach(function (mk) {
      if (mk.t < d.t0 || mk.t > d.t1) return;
      kinds[mk.kind] = 1;
      var cy = cyOf(idx[mk.agent] || 0);
      out.push(markGlyph(mk, X(mk.t), L.phone ? cy : cy - 14, top, H, true).replace(/#ff5d5d/g, L.phone ? 'var(--ink)' : 'var(--dim)').replace(/#ffb347/g, 'var(--stuck)').replace(/#a78bfa/g, 'var(--violet)'));
    });
    return { svg: out.join(''), width: W, height: H, fc: d.fc, kinds: kinds };
  }

  return { agentName: agentName, tasks: tasks, windowOf: windowOf, lanes: lanes, lanesOf: lanesOf, pvaFor: pvaFor, th: th, LIGHT: LIGHT, PALETTE: PALETTE,
    color: color, ownerOf: ownerOf, shortType: shortType, sdur: sdur };
});
