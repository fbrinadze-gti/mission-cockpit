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
  // opts.layout (the cockpit page, v1.13.0) draws the chart behind rows the page lays out itself: { left, height,
  // names, over (nothing is going on any more), rows: { task key: { y, h, cy, tone, color, fill,
  // folded (it shares a row with others: bar only) } } }. The page writes number, name and state; this draws
  // the bars at cy, in the row's state colour, from x = left. Without it the chart draws its own rows and labels.
  // With a layout, the axis reads clock times, and opts.window shows windowOf instead of the whole mission: bars are
  // cut at the left edge, and what ended before it is not drawn.
  // Returns null when the mission has no tasks, else { svg, width, height, sch, fc, kinds, pva }.
  function tasks(st, m, opts) {
    var list = Core.missionTasks(st, m);
    if (!list.length) return null;
    var t = opts.now, L = opts.layout || null;
    var fc = Core.forecast(st, m, t), sch = fc.sch, crit = fc.critical;
    var W = L ? opts.width : Math.max(640, opts.width - 2);
    var labelW = L ? L.left : Math.min(330, Math.max(230, W * 0.32)), rightPad = !L ? 96 : L.names ? 150 : 52, top = 30, rowH = 30;
    var chartW = W - labelW - rightPad;
    var mission = st.missions[m - 1];
    var t0 = Math.min.apply(null, list.map(function (x) { return x.created; }).concat([mission ? mission.started : t]));
    var t1 = t0;
    var pva = pvaFor(st, m, opts.truth); // ghosts only once the mission is done (P2)
    list.forEach(function (x) { t1 = Math.max(t1, sch[x.key].e); if (pva && pva.tasks[x.key]) t1 = Math.max(t1, x.started + x.predicted); });
    t1 = Math.max(t1, t, t0 + 30e3);
    var win = L && opts.window && !L.over ? windowOf(t0, t, t1) : null;
    var lo = win ? win.from : t0, hi = win ? win.to : t1;
    var span = (hi - lo) * 1.03;
    function X(v) { return labelW + (v - lo) / span * chartW; }
    function cut(v) { return win ? Math.max(X(v), labelW) : X(v); }
    var H = L ? L.height : top + list.length * rowH + 14;
    var idx = {}; list.forEach(function (x, i) { idx[x.key] = i; });
    function row(i) { return L ? L.rows[list[i].key] : { y: top + i * rowH, h: rowH, cy: top + i * rowH + rowH / 2 }; }
    function Y(i) { return row(i).cy; }

    var out = [];
    out.push('<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#7b8a99" stroke-opacity=".35" stroke-width="2"/></pattern>' +
      '<pattern id="hatchA" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,179,71,.35)" stroke-width="2"/></pattern>' +
      '<marker id="arrA" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#ffb347"/></marker>' +
      '<marker id="arrG" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#2c6e4f"/></marker></defs>');

    // time grid
    out.push('<rect x="0" y="0" width="' + W + '" height="' + (top - 6) + '" fill="#0a0f14"/>');
    // The page's axis is the clock on the wall; the board's counts from the start.
    var chw = L ? 7 : 0;
    ticks(t0, lo, span, chartW, !!L).forEach(function (tick) {
      var x = X(tick[0]), lbl = tick[1];
      out.push('<line x1="' + x + '" y1="' + (top - 6) + '" x2="' + x + '" y2="' + H + '" stroke="#141c25"/>');
      // Not where the NOW flag would cover it.
      if (!L || L.over || x + 4 > X(t) + 20 || x + 4 + lbl.length * chw < X(t) - 20) out.push('<text x="' + (x + 4) + '" y="16" fill="#7b8a99" font-size="' + (L ? 12 : 11) + '">' + lbl + '</text>');
    });
    if (!L) out.push('<text x="12" y="16" fill="#7b8a99" font-size="11" letter-spacing="1.5">TASK</text>');
    if (!L) out.push('<line x1="' + labelW + '" y1="0" x2="' + labelW + '" y2="' + H + '" stroke="#1b2530"/>');

    // dependency arrows (under bars)
    list.forEach(function (tk) {
      tk.blockedBy.forEach(function (bk) {
        if (idx[bk] == null) return;
        var b = st.tasks[bk], sb = sch[bk], s2 = sch[tk.key];
        if (sb.e < lo || s2.e < lo) return; // one end is outside the window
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
      var at = row(i), y = at.y, cy = at.cy, s = sch[tk.key];
      var blocked = Core.isBlocked(st, tk);
      var own = ownerOf(st, tk), oc = own ? color(st, own.key) : '#7b8a99';
      var word = tk.status === 'completed' ? 'done' : tk.status === 'in_progress' ? 'in flight' : blocked ? 'blocked' : 'ready';
      var g = ['<g class="row" data-key="' + Core.esc(tk.key) + '"' + (at.folded ? '>' : ' tabindex="0" role="button" aria-label="' + esc('Task #' + tk.id + ': ' + tk.subject + ', ' + (L ? 'files and timing' : word)) + '">')];
      if (at.fill) g.push('<rect x="0" y="' + y + '" width="' + W + '" height="' + at.h + '" fill="' + at.fill + '"/>');
      g.push('<rect class="row-bg" x="0" y="' + y + '" width="' + W + '" height="' + at.h + '"/>');
      // status glyph
      var gc = tk.status === 'completed' ? '#3ee08f' : tk.status === 'in_progress' ? '#ffb347' : blocked ? '#ff5d5d' : '#7b8a99';
      if (L) { /* the page's own row says all this */ }
      else if (tk.status === 'completed') g.push('<path d="M10,' + cy + ' l3,3 l6,-7" stroke="' + gc + '" stroke-width="2" fill="none"/>');
      else if (tk.status === 'in_progress') g.push('<circle class="pulse" cx="15" cy="' + cy + '" r="4.5" fill="' + gc + '"/>');
      else if (blocked) g.push('<rect x="10.5" y="' + (cy - 4.5) + '" width="9" height="9" fill="none" stroke="' + gc + '" stroke-width="1.5"/><line x1="11" y1="' + (cy + 4) + '" x2="19" y2="' + (cy - 4) + '" stroke="' + gc + '" stroke-width="1.5"/>');
      else g.push('<circle cx="15" cy="' + cy + '" r="4" fill="none" stroke="' + gc + '" stroke-width="1.5"/>');
      if (!L) g.push('<text x="28" y="' + (cy + 4) + '" fill="#7b8a99" font-size="11">#' + esc(tk.id) + '</text>');
      var label = tk.status === 'in_progress' && tk.activeForm ? tk.activeForm : tk.subject;
      if (!L) g.push('<text x="' + (34 + (String(tk.id).length + 1) * 7) + '" y="' + (cy + 4) + '" fill="' + (tk.status === 'completed' ? '#8fa0b0' : '#e6edf3') + '" font-size="12">' + esc(Core.trunc(label, maxChars - String(tk.id).length)) + '</text>');

      if (s.e < lo) { g.push('</g>'); out.push(g.join('')); return; } // over before the window: the row, no bar
      // queue wait
      var xs = cut(s.s), xe = Math.max(X(s.e), xs + 3), bh = L ? 20 : 14, by = cy - bh / 2;
      var pv = pva && pva.tasks[tk.key], xg = xe;
      if (pv) { xg = X(tk.started + (pv.shown != null ? pv.shown : pv.predicted)); g.push('<rect x="' + xs + '" y="' + (by - 3) + '" width="' + Math.max(3, xg - xs) + '" height="' + (bh + 6) + '" fill="none" stroke="#e6edf3" stroke-opacity=".7" stroke-dasharray="3 2"/>'); }
      if (tk.started && tk.started - tk.created > 1000) g.push('<line x1="' + cut(tk.created) + '" y1="' + cy + '" x2="' + cut(tk.started) + '" y2="' + cy + '" stroke="#2b3743" stroke-dasharray="1 3"/>');
      if (tk.status === 'completed') {
        g.push('<rect x="' + xs + '" y="' + by + '" width="' + (xe - xs) + '" height="' + bh + '" fill="#3ee08f" opacity=".78"/>');
      } else if (tk.status === 'in_progress') {
        var xn = X(t), stalled = !L && Core.isStalled(st, tk, t), run = L ? at.color : '#ffb347';
        g.push('<rect x="' + xs + '" y="' + by + '" width="' + Math.max(3, xn - xs) + '" height="' + bh + '" fill="' + run + '"' + (stalled ? ' stroke="#ff5d5d" stroke-width="2" opacity=".55"' : '') + '/>');
        var lp = own && own.key ? st.loops[own.key] : null; // the page's own row says it is quiet; on the board STALLED wins: nothing is happening, so nothing is going round
        if (stalled) g.push('<text x="' + (xn + 8) + '" y="' + (by - 2) + '" fill="#ff5d5d" font-size="11" letter-spacing="1">STALLED ' + esc(dur(t - Core.lastActivity(st, tk))) + '</text>');
        else if (lp) g.push('<text x="' + (xn + 8) + '" y="' + (by - 2) + '" fill="#ffb347" font-size="11" font-weight="700" letter-spacing="1"><title>' + esc(lp.text) + '</title>LOOPING</text>');
        if (xe > xn) g.push('<rect x="' + xn + '" y="' + by + '" width="' + (xe - xn) + '" height="' + bh + '" fill="url(#' + (L ? 'hatch' : 'hatchA') + ')" stroke="' + run + '" stroke-dasharray="3 2" stroke-opacity=".6"/>');
        g.push('<circle class="pulse" cx="' + xn + '" cy="' + cy + '" r="3" fill="#fff"/>');
      } else {
        g.push('<rect x="' + xs + '" y="' + by + '" width="' + (xe - xs) + '" height="' + bh + '" fill="url(#hatch)" stroke="' + (blocked && !L ? '#ff5d5d' : '#7b8a99') + '" stroke-opacity="' + (blocked && !L ? '.8' : '.5') + '" stroke-dasharray="3 2"/>');
      }
      if (crit[tk.key]) g.push('<rect class="crit-bar" x="' + xs + '" y="' + (by + bh + 2) + '" width="' + (xe - xs) + '" height="2"/>'); // critical path: an underline (D12)
      if (own) {
        g.push('<rect x="' + xs + '" y="' + by + '" width="3" height="' + bh + '" fill="' + oc + '"' + (L ? ' stroke="#0a0f14"' : '') + '/>');
      }
      if (!at.folded && ((own && (!L || L.names)) || pv)) {
        var diff = pv ? pv.actual - pv.predicted : 0;
        g.push('<text x="' + (Math.max(xe, xg) + 6) + '" y="' + (cy + 4) + '" font-size="11" letter-spacing="1">' + (own && (!L || L.names) ? '<tspan fill="' + oc + '">' + esc(L && own.key === 'main' ? 'CLAUDE' : own.name) + '</tspan>' : '') +
          (pv ? '<tspan fill="' + (diff > 0 ? '#ffb347' : '#3ee08f') + '"' + (own ? ' dx="8"' : '') + '>' + esc(sdur(diff)) + '</tspan>' : '') + '</text>');
      }
      g.push('</g>');
      out.push(g.join(''));
    });

    // event marks: on the row of the task their agent was running, else on the axis strip (S7)
    st.marks.forEach(function (mk) {
      if (mk.t < lo || mk.t > hi) return;
      var rk = Core.markRow(st, mk), ym = rk != null && idx[rk] != null ? (L ? Y(idx[rk]) - 14 : top + idx[rk] * rowH + 5) : top - 9.5;
      out.push(markGlyph(mk, X(mk.t), ym, top - 6, H, !!L));
    });

    // now line; none once the work is over
    var xn2 = X(t);
    if (!L || !L.over) out.push('<line x1="' + xn2 + '" y1="' + (top - 8) + '" x2="' + xn2 + '" y2="' + H + '" stroke="#4fd1ff" stroke-dasharray="2 3" opacity=".8"/>');
    if (!L || !L.over) out.push('<rect x="' + (xn2 - 18) + '" y="' + (top - 18) + '" width="36" height="14" fill="#4fd1ff"/><text x="' + xn2 + '" y="' + (top - 7) + '" text-anchor="middle" fill="#03121a" font-size="11" font-weight="700" letter-spacing="1">NOW</text>');

    // Only the kinds this view shows go in the legend (D10).
    var kinds = {};
    list.forEach(function (x) {
      kinds[L ? L.rows[x.key].tone : x.status === 'completed' ? 'done' : x.status === 'in_progress' ? 'inflight' : Core.isBlocked(st, x) ? 'blocked' : 'forecast'] = 1;
      if (sch[x.key].proj) kinds.forecast = 1;
      if (crit[x.key]) kinds.critical = 1;
    });
    st.marks.forEach(function (mk) { if (mk.t >= lo && mk.t <= hi) kinds[mk.kind] = 1; });
    if (pva) kinds.ghost = 1;
    return { svg: th(out.join(''), opts.theme), width: W, height: H, sch: sch, fc: fc, kinds: kinds, pva: pva };
  }

  // AGENTS view (#14): one lane per agent. Same opts as tasks(), but layout; opts.running recolours work under way,
  // and opts.clock (the cockpit page) gives the axis clock times.
  // Returns null before the mission starts, else { svg, width, height, fc, kinds, pva }.
  function lanes(st, m, opts) {
    var ms = st.missions[m - 1];
    if (!ms) return null;
    var t = opts.now, runC = opts.running || '#ffb347', lns = lanesOf(st, m, t), fc = Core.forecast(st, m, t);
    var W = Math.max(640, opts.width - 2), labelW = Math.min(300, Math.max(210, W * 0.26)), rightPad = 40, strip = 34, top = 30 + strip, rowH = 34;
    var chartW = W - labelW - rightPad, t0 = ms.started, t1 = t0;
    lns.forEach(function (ln) { t1 = Math.max(t1, ln.e); });
    Core.missionTasks(st, m).forEach(function (tk) { if (fc.sch[tk.key]) t1 = Math.max(t1, fc.sch[tk.key].e); });
    t1 = Math.max(t1, t0 + 30e3);
    var span = (t1 - t0) * 1.03, H = top + lns.length * rowH + 14, kinds = { busy: 1 }, idx = {};
    function X(v) { return labelW + (v - t0) / span * chartW; }
    lns.forEach(function (ln, i) { idx[ln.key] = i; });
    var out = ['<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#7b8a99" stroke-opacity=".35" stroke-width="2"/></pattern></defs>'];
    out.push('<rect x="0" y="0" width="' + W + '" height="24" fill="#0a0f14"/>');
    ticks(t0, t0, span, chartW, opts.clock).forEach(function (tick) {
      var gx = X(tick[0]);
      out.push('<line x1="' + gx + '" y1="24" x2="' + gx + '" y2="' + H + '" stroke="#141c25"/><text x="' + (gx + 4) + '" y="16" fill="#7b8a99" font-size="' + (opts.clock ? 12 : 11) + '">' + tick[1] + '</text>');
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

  return { tasks: tasks, windowOf: windowOf, lanes: lanes, lanesOf: lanesOf, pvaFor: pvaFor, th: th, LIGHT: LIGHT, PALETTE: PALETTE,
    color: color, ownerOf: ownerOf, shortType: shortType, sdur: sdur };
});
