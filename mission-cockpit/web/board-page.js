/*
 * Mission Cockpit team board page (v1.7.0).
 * Everything the board sends is untrusted: text goes through Core.esc, no href, on* or style is ever
 * built from data, and every lookup keyed by remote data lives in a Map. The renderers are pure
 * (data in, html string out) so Node tests can check them; start(env) wires the DOM and takes its
 * window-like objects as arguments so the share-link flow is testable too.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'), require('./gantt.js'));
  else {
    root.BoardPage = factory(root.CockpitCore, root.CockpitGantt);
    if (root.document) root.BoardPage.start(root.BoardPage.browserEnv(root));
  }
})(typeof self !== 'undefined' ? self : this, function (Core, Gantt) {
  'use strict';

  var esc = Core.esc;
  var STATUSES = ['active', 'waiting', 'idle', 'ended'];
  var TOKEN_KEY = 'cockpit-board-token';
  var POLL_MS = 3000;

  function num(x) { x = Number(x); return isFinite(x) ? x : 0; }
  function statusOf(s) { return STATUSES.indexOf(s) >= 0 ? s : 'idle'; }
  function lastMission(s) { var ms = s && s.missions; return ms && ms.length ? ms[ms.length - 1] : null; }
  function isLocal(p) { return typeof p === 'string' && p.indexOf('local:') === 0; }

  // ---- grouping and callouts ----
  // One group per project id, in a Map (the id is remote data). Sessions without a project share one group.
  function groupProjects(data) {
    var groups = new Map();
    ((data && data.members) || []).forEach(function (m) {
      (m.sessions || []).forEach(function (s) {
        var id = typeof s.project === 'string' && s.project ? s.project : null;
        var key = id === null ? 'none' : 'p:' + id;
        var g = groups.get(key);
        if (!g) { g = { id: id, name: null, rows: [] }; groups.set(key, g); }
        if (!g.name) g.name = s.projectName || (id ? String(id).split(/[\/:]/).pop() : null);
        g.rows.push({ member: m.member, stale: !!m.stale, age: num(m.age), s: s, m: lastMission(s) });
      });
    });
    var out = Array.from(groups.values());
    out.forEach(function (g) {
      g.name = g.id === null ? 'No project' : (g.name || g.id);
      g.rows.sort(function (a, b) { return a.member < b.member ? -1 : a.member > b.member ? 1 : 0; });
      g.callouts = callouts(g);
    });
    out.sort(function (a, b) {
      var ra = a.callouts.red.length ? 0 : a.callouts.amber ? 1 : 2, rb = b.callouts.red.length ? 0 : b.callouts.amber ? 1 : 2;
      if (ra !== rb) return ra - rb;
      if ((a.id === null) !== (b.id === null)) return a.id === null ? 1 : -1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return out;
  }
  // Stale members never count. No project id means no overlap claim at all. A local: id (folder name
  // only) can be amber but never red (architecture S3). The red callout keys on branchHash, so it
  // works with shareLabels off; the branch name is shown only when somebody shared it.
  function callouts(g) {
    var res = { amber: null, red: [] };
    if (g.id === null) return res;
    var live = g.rows.filter(function (r) { return !r.stale; });
    var working = new Set();
    live.forEach(function (r) { var st = statusOf(r.s.status); if (st === 'active' || st === 'waiting') working.add(r.member); });
    if (working.size >= 2) res.amber = { n: working.size, folder: isLocal(g.id) };
    if (isLocal(g.id)) return res;
    var byHash = new Map();
    live.forEach(function (r) {
      if (statusOf(r.s.status) === 'ended' || typeof r.s.branchHash !== 'string' || !r.s.branchHash) return;
      var b = byHash.get(r.s.branchHash);
      if (!b) { b = { names: [], branch: null }; byHash.set(r.s.branchHash, b); }
      if (b.names.indexOf(r.member) < 0) b.names.push(r.member);
      if (!b.branch && r.s.branch) b.branch = r.s.branch;
    });
    byHash.forEach(function (b) { if (b.names.length >= 2) res.red.push(b); });
    return res;
  }

  // ---- board html ----
  function etaText(m, now) {
    if (!m) return '';
    if (m.done != null) return 'done';
    if (m.eta == null) return 'ETA -';
    return 'ETA ' + Core.hhmmss(num(m.eta)).slice(0, 5) + ' (in ' + Core.dur(Math.max(0, num(m.eta) - now)) + ')';
  }
  function rowHtml(r, now) {
    var st = statusOf(r.s.status), m = r.m, c = (m && m.counts) || {};
    var tasks = Math.max(0, num(c.tasks)), done = Math.max(0, num(c.done));
    var h = '<li class="member' + (r.stale ? ' stale' : '') + '">';
    h += '<div class="mh"><button type="button" class="who" data-member="' + esc(r.member) + '">' + esc(r.member) + '</button>';
    if (r.s.branch) h += '<span class="br">' + esc(r.s.branch) + '</span>';
    h += '<span class="st ' + st + '">' + st.toUpperCase() + '</span></div>';
    if (r.stale) h += '<div class="seen">last seen ' + Math.max(1, Math.round(r.age / 60000)) + ' min ago</div>';
    if (m) {
      h += '<div class="ml">' + esc(m.label) + '</div>';
      h += '<div class="pr"><progress class="pg" max="' + Math.max(1, tasks) + '" value="' + Math.min(done, Math.max(1, tasks)) + '"></progress>';
      h += '<span class="pn">' + done + '/' + tasks + '</span><span class="eta">' + esc(etaText(m, now)) + '</span></div>';
      var chips = '';
      if (num(c.blocked) > 0) chips += '<span class="chip warn">' + num(c.blocked) + ' blocked</span>';
      if (num(c.stalled) > 0) chips += '<span class="chip bad">' + num(c.stalled) + ' stalled</span>';
      if (st === 'waiting') chips += '<span class="chip warn">waiting on you</span>';
      if (chips) h += '<div class="chips">' + chips + '</div>';
    } else h += '<div class="ml dim">No mission yet</div>';
    return h + '</li>';
  }
  function calloutHtml(g) {
    var h = '', c = g.callouts;
    c.red.forEach(function (b) {
      h += '<div class="callout red" role="alert">Same branch: ' + esc(b.names.join(', ')) + ' on ' + (b.branch ? esc(b.branch) : 'the same branch') + '</div>';
    });
    if (c.amber && !c.red.length) {
      h += '<div class="callout amber" role="status">' + c.amber.n + ' people on this project' + (c.amber.folder ? ' (same folder name, no shared remote)' : '') + '</div>';
    }
    return h;
  }
  function renderBoard(data, opts) {
    opts = opts || {};
    var now = opts.now != null ? opts.now : num(data && data.t);
    var groups = groupProjects(data);
    if (!groups.length) return '<div class="empty"><b>NOBODY ONLINE</b>Members appear here once their cockpit publishes.</div>';
    return '<div class="cards">' + groups.map(function (g) {
      return '<section class="card"><header><h2>' + esc(g.name) + '</h2>' + (g.id !== null ? '<span class="pid">' + esc(g.id) + '</span>' : '') + '</header>' +
        calloutHtml(g) + '<ul class="rows">' + g.rows.map(function (r) { return rowHtml(r, now); }).join('') + '</ul></section>';
    }).join('') + '</div>';
  }

  // ---- member drill-down ----
  function renderMember(snap, opts) {
    opts = opts || {};
    var sessions = (snap && snap.sessions) || [];
    var si = Math.min(Math.max(0, opts.session | 0), Math.max(0, sessions.length - 1)), view = opts.view === 'agents' ? 'agents' : 'tasks';
    var now = opts.now != null ? opts.now : num(snap && snap.t) + num(snap && snap.age); // architecture A8
    var h = '<div class="mp"><div class="mph"><b class="mname">' + esc(snap && snap.member) + '</b><span class="dim">v' + esc(snap && snap.version) + '</span>' +
      '<button type="button" class="btn close" data-close="1">CLOSE</button></div>';
    if (!sessions.length) return h + '<div class="empty"><b>No sessions</b>This member has nothing running.</div></div>';
    if (sessions.length > 1) {
      h += '<div class="vsw sessions">' + sessions.map(function (s, i) {
        return '<button type="button" class="btn" data-si="' + i + '" aria-pressed="' + (i === si) + '">' + esc(s.projectName || 'No project') + (s.branch ? ' / ' + esc(s.branch) : '') + '</button>';
      }).join('') + '</div>';
    }
    h += '<div class="vsw">' + ['tasks', 'agents'].map(function (v) {
      return '<button type="button" class="btn" data-view="' + v + '" aria-pressed="' + (v === view) + '">' + v.toUpperCase() + '</button>';
    }).join('') + '</div>';
    var s = sessions[si], m = lastMission(s), r = null;
    if (m) {
      var o = { now: now, width: opts.width || 900, theme: opts.theme === 'light' ? 'light' : 'dark' };
      var st = Core.fromSnapshot(s);
      r = view === 'agents' ? Gantt.lanes(st, m.n, o) : Gantt.tasks(st, m.n, o);
    }
    if (!r) return h + '<div class="empty"><b>NO ' + (view === 'agents' ? 'CREW' : 'TASKS') + ' YET</b>' + (m ? esc(m.label) : 'No mission yet') + '</div></div>';
    return h + '<div class="ml">' + esc(m.label) + '</div><div class="gwrap"><svg class="gantt" role="img" aria-label="Flight plan" width="' + num(r.width) + '" height="' + num(r.height) +
      '" viewBox="0 0 ' + num(r.width) + ' ' + num(r.height) + '">' + r.svg + '</svg></div></div>';
  }

  // ---- demo data (GitHub Pages preview; no network) ----
  function demoData(now) {
    var MIN = 60e3, snaps = new Map(), members = [];
    function build(name, age, sp) {
      var rows = sp.tasks.map(function (r) {
        return { n: r[0], subject: r[1], status: r[2], started: r[3] == null ? null : now - r[3] * MIN, done: r[4] == null ? null : now - r[4] * MIN, deps: r[5], agent: r[6], stalled: !!r[7] };
      });
      var byId = new Map(rows.map(function (t) { return [t.n, t]; }));
      var counts = { tasks: rows.length, done: 0, run: 0, blocked: 0, stalled: 0 };
      rows.forEach(function (t) {
        if (t.status === 'completed') counts.done++;
        else if (t.status === 'in_progress') counts.run++;
        else if (t.deps.some(function (d) { return byId.get(d) && byId.get(d).status !== 'completed'; })) counts.blocked++;
        if (t.stalled) counts.stalled++;
      });
      var ms = { n: 1, label: sp.label, started: now - sp.startMin * MIN, done: null, eta: now + sp.etaMin * MIN, counts: counts, tokens: null, cost: null };
      var sess = { id: 'demo-' + name, project: sp.project, projectName: sp.projectName, branch: sp.branch, branchHash: sp.hash, status: sp.status, last: now - age, missions: [ms] };
      var full = JSON.parse(JSON.stringify(sess));
      full.missions[0].tasks = rows; full.missions[0].agents = sp.agents;
      snaps.set(name, { v: 1, member: name, version: '1.7.0', t: now - age, sessions: [full], age: age });
      members.push({ member: name, version: '1.7.0', last: now - age, age: age, stale: age > 10 * MIN, sessions: [sess] });
    }
    var W = { project: 'github.com/acme/widgets', projectName: 'widgets', branch: 'feat/login', hash: '5f2c9e1ab07d4c63' };
    build('alice', 4e3, Object.assign({ status: 'active', label: 'Add the login flow', startMin: 40, etaMin: 14, agents: [{ id: 'a1', type: 'general-purpose', status: 'running' }, { id: 'a2', type: 'test-runner', status: 'running' }],
      tasks: [['1', 'Design the session schema', 'completed', 38, 30, [], 'a1'], ['2', 'Write the login endpoint', 'completed', 30, 18, ['1'], 'a1'],
        ['3', 'Add the login form', 'in_progress', 18, null, ['2'], 'a1'], ['4', 'Cover it with tests', 'in_progress', 12, null, ['2'], 'a2'], ['5', 'Update the docs', 'pending', null, null, ['3', '4'], null]] }, W));
    build('bob', 9e3, Object.assign({ status: 'waiting', label: 'Fix the session timeout', startMin: 25, etaMin: 9, agents: [{ id: 'a1', type: 'general-purpose', status: 'running' }],
      tasks: [['1', 'Reproduce the timeout', 'completed', 24, 15, [], 'a1'], ['2', 'Patch the refresh logic', 'in_progress', 15, null, ['1'], 'a1', true], ['3', 'Add a regression test', 'pending', null, null, ['2'], null]] }, W));
    build('carol', 6e3, { status: 'active', project: 'github.com/acme/api', projectName: 'api', branch: 'main', hash: '9a8b7c6d5e4f3a2b', label: 'Paginate the orders endpoint', startMin: 18, etaMin: 6,
      agents: [{ id: 'a1', type: 'general-purpose', status: 'running' }],
      tasks: [['1', 'Add cursor paging', 'completed', 17, 8, [], 'a1'], ['2', 'Update the client', 'in_progress', 8, null, ['1'], 'a1']] });
    build('dave', 25 * MIN, { status: 'idle', project: 'github.com/acme/api', projectName: 'api', branch: 'chore/deps', hash: '1d2e3f4a5b6c7d8e', label: 'Bump dependencies', startMin: 70, etaMin: 0,
      agents: [{ id: 'a1', type: 'general-purpose', status: 'stopped' }],
      tasks: [['1', 'Bump the framework', 'completed', 68, 50, [], 'a1'], ['2', 'Fix the deprecations', 'completed', 50, 31, ['1'], 'a1']] });
    return { board: { t: now, rev: 1, members: members }, snaps: snaps };
  }

  // ---- app ----
  function lsGet(store, k) { try { return store.getItem(k); } catch (e) { return null; } }
  function lsSet(store, k, v) { try { store.setItem(k, v); return true; } catch (e) { return false; } }
  function lsDel(store, k) { try { store.removeItem(k); } catch (e) { return false; } return true; }
  function validToken(t) { return typeof t === 'string' && /^[\x21-\x7e]{1,512}$/.test(t); }
  // "#k=<token>" or a whole pasted link; anything else is no token.
  function fragToken(text) {
    var i = String(text || '').indexOf('#k='), parts = (i >= 0 ? text.slice(i + 1) : String(text || '').replace(/^#/, '')).split('&');
    for (var j = 0; j < parts.length; j++) {
      if (parts[j].indexOf('k=') === 0) {
        try { return decodeURIComponent(parts[j].slice(2)); } catch (e) { return null; }
      }
    }
    return null;
  }
  // The public Pages copy is shared origin-wide: never keep a token past the tab there.
  function isPages(hostname) { return /\.github\.io$/i.test(String(hostname || '')); }
  function pasteHtml(msg, pages) {
    return '<form id="paste" class="paste"><h2>Paste your share link</h2>' +
      '<p class="dim">Ask whoever runs the board for the link. It ends in #k= and a long code; paste either the link or just the code.</p>' +
      '<label class="lbl" for="tok">Share link or view token</label>' +
      '<input id="tok" name="k" type="password" autocomplete="off" spellcheck="false">' +
      (pages ? '' : '<label class="chk"><input id="rem" type="checkbox"> Remember on this device</label>') +
      '<button class="btn go" type="submit">OPEN BOARD</button>' + (msg ? '<p class="err" role="alert">' + esc(msg) + '</p>' : '') + '</form>';
  }

  function start(env) {
    var d = env.doc, app = d.getElementById('app'), panel = d.getElementById('panel'), statusEl = d.getElementById('status'), themeBtn = d.getElementById('theme-btn');
    var hash = env.location.hash || '', pages = isPages(env.location.hostname);
    var S = { demo: /^#demo\b/.test(hash), token: null, etag: null, data: null, open: null, snap: null, si: 0, view: 'tasks', theme: 'dark', demoData: null };

    function setStatus(text, cls) { if (statusEl) { statusEl.textContent = text; statusEl.className = cls || ''; } }
    function setTheme(t) {
      S.theme = t;
      if (d.documentElement) d.documentElement.setAttribute('data-theme', t);
      if (themeBtn) themeBtn.textContent = t === 'light' ? 'DARK' : 'LIGHT';
      if (S.snap) drawPanel();
    }
    var saved = lsGet(env.localStorage, 'cockpit-theme');
    setTheme(saved === 'light' || saved === 'dark' ? saved : (env.matchMedia && env.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
    if (themeBtn) themeBtn.addEventListener('click', function () { var t = S.theme === 'light' ? 'dark' : 'light'; lsSet(env.localStorage, 'cockpit-theme', t); setTheme(t); });

    // Share link: keep the token for this tab only, then take it out of the address bar. It goes
    // nowhere else but the x-team-view header; localStorage only when "remember" is ticked on the paste screen.
    if (!S.demo) {
      var k = fragToken(hash);
      if (hash.length > 1) env.history.replaceState(null, '', env.location.pathname + (env.location.search || ''));
      if (validToken(k)) { S.token = k; lsSet(env.sessionStorage, TOKEN_KEY, k); }
      else S.token = lsGet(env.sessionStorage, TOKEN_KEY) || (pages ? null : lsGet(env.localStorage, TOKEN_KEY));
      if (pages) lsDel(env.localStorage, TOKEN_KEY); // a token remembered here before 1.7.1
      if (!validToken(S.token)) S.token = null;
    } else S.demoData = demoData(env.now());

    function showPaste(msg) { S.data = null; S.etag = null; S.open = null; S.snap = null; panel.hidden = true; panel.innerHTML = ''; app.innerHTML = pasteHtml(msg, pages); setStatus('SIGNED OUT', 'idle'); }
    function unauth() { lsDel(env.sessionStorage, TOKEN_KEY); lsDel(env.localStorage, TOKEN_KEY); S.token = null; showPaste('The board did not accept that link. Paste a fresh one.'); }
    function draw() {
      app.innerHTML = renderBoard(S.data, { now: num(S.data.t) });
      var n = S.data.members ? S.data.members.length : 0;
      setStatus((S.demo ? 'DEMO' : 'LIVE') + ' - ' + n + ' member' + (n === 1 ? '' : 's') + ' - ' + Core.hhmmss(env.now()), S.demo ? 'demo' : 'active');
    }
    function drawPanel() {
      panel.hidden = false;
      panel.innerHTML = renderMember(S.snap, { session: S.si, view: S.view, width: panel.clientWidth || 900, theme: S.theme });
    }
    function headers(extra) { var h = { 'x-team-view': S.token }; if (extra) h['if-none-match'] = extra; return h; }

    function loadMember(name) {
      if (S.demo) { S.snap = S.demoData.snaps.get(name) || null; if (S.snap) drawPanel(); return Promise.resolve(); }
      return env.fetch('/api/member/' + encodeURIComponent(name), { headers: headers(), cache: 'no-store' }).then(function (r) {
        if (r.status === 401) return unauth();
        if (r.status !== 200) { panel.hidden = false; panel.innerHTML = '<div class="empty"><b>NOT AVAILABLE</b>That member has no snapshot right now.</div>'; return null; }
        return r.json().then(function (snap) { S.snap = snap; drawPanel(); });
      });
    }
    function open(name) { S.open = name; S.si = 0; return loadMember(name); }

    function poll() {
      if (S.demo) { S.data = S.demoData.board; draw(); return Promise.resolve(); }
      if (!S.token) { showPaste(); return Promise.resolve(); }
      return env.fetch('/api/board', { headers: headers(S.etag), cache: 'no-store' }).then(function (r) {
        if (r.status === 401) return unauth();
        if (r.status === 304) { setStatus('LIVE - ' + Core.hhmmss(env.now()), 'active'); return null; }
        if (r.status !== 200) { setStatus('BOARD ERROR ' + r.status, 'warn'); return null; }
        S.etag = r.headers.get('etag');
        return r.json().then(function (data) { S.data = data; draw(); return S.open ? loadMember(S.open) : null; });
      }, function () { setStatus('OFFLINE - retrying', 'warn'); });
    }

    function onClick(e) {
      var t = e.target, b = t && t.closest ? t.closest('[data-member],[data-view],[data-si],[data-close]') : null;
      if (!b) return;
      var ds = b.dataset || {};
      if (ds.member != null) open(ds.member);
      else if (ds.close != null) { S.open = null; S.snap = null; panel.hidden = true; panel.innerHTML = ''; }
      else if (ds.view != null) { S.view = ds.view === 'agents' ? 'agents' : 'tasks'; drawPanel(); }
      else if (ds.si != null) { S.si = ds.si | 0; drawPanel(); }
    }
    app.addEventListener('click', onClick);
    panel.addEventListener('click', onClick);
    app.addEventListener('submit', function (e) {
      if (!e.target || e.target.id !== 'paste') return;
      e.preventDefault();
      var inp = d.getElementById('tok'), raw = String(inp.value || '').trim();
      var tok = raw.indexOf('#k=') >= 0 ? fragToken(raw) : raw;
      inp.value = '';
      if (!validToken(tok)) { showPaste('That is not a share link or token.'); return; }
      S.token = tok; lsSet(env.sessionStorage, TOKEN_KEY, tok);
      var rem = d.getElementById('rem');
      if (!pages && rem && rem.checked) lsSet(env.localStorage, TOKEN_KEY, tok);
      poll();
    });

    var timer = null;
    if (!S.demo) {
      timer = env.setInterval(function () { if (!d.hidden) poll(); }, POLL_MS);
      d.addEventListener('visibilitychange', function () { if (!d.hidden) poll(); });
    }
    return { first: poll(), poll: poll, open: open, stop: function () { if (timer !== null) env.clearInterval(timer); } };
  }

  function browserEnv(w) {
    return { doc: w.document, location: w.location, history: w.history, sessionStorage: w.sessionStorage, localStorage: w.localStorage,
      fetch: w.fetch.bind(w), setInterval: w.setInterval.bind(w), clearInterval: w.clearInterval.bind(w), matchMedia: w.matchMedia.bind(w), now: function () { return Date.now(); } };
  }

  return { renderBoard: renderBoard, renderMember: renderMember, groupProjects: groupProjects, demoData: demoData, start: start, browserEnv: browserEnv, fragToken: fragToken, isPages: isPages };
});
