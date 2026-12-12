// Team publisher (v1.7.0, opt-in): posts a scrubbed snapshot of this machine's sessions to a team board.
// Settings come only from the user-level config.json (config.js); the environment can only tighten them.
// Nothing here may change local behaviour: every failure is caught, counted as a status and backed off.
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const crypto = require('crypto');

const NAME_RE = /^[A-Za-z0-9._ -]{1,40}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const SEND_MIN = 5e3, CHANGE_DELAY = 2e3, HEARTBEAT = 60e3, BACKOFF_MAX = 300e3, DEADLINE = 5e3;
const CA_MAX = 64 * 1024;

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('hex');
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

// The board URL as a URL object, or null when it breaks the rules: https, or http to a literal loopback;
// no userinfo, query or fragment.
function parseUrl(s) {
  if (typeof s !== 'string' || s.length > 2048 || /[?#]/.test(s)) return null;
  let u;
  try { u = new URL(s); } catch (_) { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol === 'https:') return u;
  const loopback = u.hostname === 'localhost' || u.hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(u.hostname);
  return u.protocol === 'http:' && loopback ? u : null;
}

// A single PEM of 64 KB or less, or null.
function readCa(file) {
  try {
    if (fs.statSync(file).size > CA_MAX) return null;
    const pem = fs.readFileSync(file, 'utf8');
    return (pem.match(/-----BEGIN CERTIFICATE-----/g) || []).length === 1 ? pem : null;
  } catch (_) { return null; } // unreadable: the caller treats the settings as invalid
}

// One POST. Resolves { status, teamError } or { error: code }; never rejects. Reads only the status code
// and x-team-error. No redirects are followed (a 3xx is just a status), the body is drained and ignored,
// and one deadline covers DNS, connect and response. Certificate checking is never touched.
function post(url, { headers, body, ca, deadlineMs = DEADLINE }) {
  return new Promise(resolve => {
    let done = false, req = null, timer = null;
    const finish = r => { if (done) return; done = true; resolve(r); };
    try {
      const secure = url.protocol === 'https:';
      const opts = { method: 'POST', hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || (secure ? 443 : 80),
        path: url.pathname, headers: { ...headers, 'content-length': Buffer.byteLength(body) }, agent: false };
      if (secure) { opts.minVersion = 'TLSv1.2'; if (ca) opts.ca = ca; }
      req = (secure ? https : http).request(opts, res => {
        const e = res.headers['x-team-error'];
        finish({ status: res.statusCode, teamError: typeof e === 'string' ? e : '' });
        res.on('error', () => req.destroy());
        res.resume();
      });
      req.on('error', e => finish({ error: (e && e.code) || 'ERR' }));
      timer = setTimeout(() => { finish({ error: 'ETIMEDOUT' }); req.destroy(); }, deadlineMs);
      req.on('close', () => clearTimeout(timer));
      req.end(body);
    } catch (e) {
      clearTimeout(timer);
      finish({ error: (e && e.code) || 'ERR' });
    }
  });
}

const TLS_ERR = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|HOSTNAME_MISMATCH|ERR_TLS|DEPTH_ZERO|ERR_SSL/;

// start({ cfg, sessions, Core, gitremote, log, request, timers, onStatus, deadlineMs })
// Returns { status(), stop(), flush() }, or null when no publisher should run (and nothing is ever sent).
function start({ cfg, sessions, Core, gitremote, log = () => {}, request, timers, onStatus, deadlineMs }) {
  const t = cfg && cfg.team;
  if (!t || t.off) return null;
  const any = t.url != null || t.name != null || t.postToken != null;
  const url = parseUrl(t.url), board = url && new URL('/api/publish', url);
  if (!url || typeof t.name !== 'string' || !NAME_RE.test(t.name) || typeof t.postToken !== 'string' || !TOKEN_RE.test(t.postToken)) {
    if (any) log('team: settings incomplete or invalid; not publishing');
    return null;
  }
  const host = url.host;
  let ca;
  if (t.caFile != null) {
    ca = readCa(t.caFile);
    if (!ca) { log('team: caFile is not a single readable PEM of 64 KB or less; not publishing'); return null; }
  }
  const clock = timers || { now: Date.now, setTimeout, clearTimeout };
  const send = request || post;
  const stat = { on: true, host, last: null, at: null };
  const setLast = last => {
    const changed = stat.last !== last;
    stat.last = last; stat.at = clock.now();
    if (changed) { log(`team: ${last} (${host})`); if (onStatus) onStatus({ ...stat }); }
  };
  // Certificate checking switched off for the whole process: refuse rather than send over an unchecked link.
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') { // guardrail-ok: this is the refusal check, nothing sets it
    stat.on = false; stat.last = 'tls'; stat.at = clock.now();
    log(`team: certificate checking is switched off for this process; not publishing (${host})`);
    return { status: () => ({ ...stat }), stop() { /* never started */ }, flush: () => Promise.resolve() };
  }

  const cwdProject = new Map(), runIds = new Map();
  const projectOf = cwd => {
    if (!cwdProject.has(cwd)) cwdProject.set(cwd, gitremote.projectFor(cwd) || null);
    return cwdProject.get(cwd);
  };
  const runId = sid => {
    if (!runIds.has(sid)) runIds.set(sid, 'r-' + crypto.randomBytes(3).toString('hex'));
    return runIds.get(sid);
  };
  function snapshot(list, now) {
    const items = list.map(s => {
      const m = s.state.meta;
      let projectId = projectOf(m.cwd);
      // Labels off: a local folder name is a label too, so send a stable hash of it (same on every machine and for every member).
      // The hash is unsalted on purpose (every member must compute the same id), so a short, guessable folder name can be recovered by guessing.
      if (t.shareLabels === false && projectId && projectId.startsWith('local:')) projectId = 'local:' + sha256('cockpit-local\n' + projectId.slice(6)).slice(0, 16);
      return { state: s.state, projectId, branchHash: projectId && m.branch ? hmac(projectId, m.branch).slice(0, 16) : null, runId: runId(s.id) };
    });
    return JSON.stringify(Core.teamSnapshot(items, { member: t.name, version: cfg.version, shareLabels: t.shareLabels !== false, now }));
  }

  let timer = null, dueAt = 0, nextOk = 0, backoff = 0, dirty = true, inflight = null, stopped = false;
  const unref = h => { if (h && h.unref) h.unref(); return h; };
  function schedule(at) {
    if (stopped) return;
    if (timer && dueAt <= at) return;
    if (timer) clock.clearTimeout(timer);
    dueAt = at;
    timer = unref(clock.setTimeout(() => { timer = null; attempt(); }, Math.max(0, at - clock.now())));
  }

  // One send, if there is anything to say: a change since the last one, or a live (non-ended) session.
  function attempt() {
    if (stopped) return Promise.resolve();
    if (inflight) return inflight;
    const now = clock.now();
    let list;
    try { list = sessions.all(now); } catch (e) { list = []; log('team: could not read sessions: ' + e.message); }
    const live = list.some(s => s.state.meta.status !== 'ended');
    if (!list.length || !(dirty || live)) { dirty = false; schedule(now + (backoff || HEARTBEAT)); return Promise.resolve(); }
    let body;
    try { body = snapshot(list, now); } catch (e) { log('team: snapshot failed: ' + e.message); schedule(now + HEARTBEAT); return Promise.resolve(); }
    dirty = false; nextOk = now + SEND_MIN;
    const ts = String(now);
    const headers = { 'content-type': 'application/json', 'x-team-ts': ts,
      'x-team-sig': hmac(t.postToken, 'cockpit-team-v1\nPOST /api/publish\n' + ts + '\n' + sha256(body)) };
    inflight = Promise.resolve().then(() => send(board, { headers, body, ca, deadlineMs })).catch(e => ({ error: (e && e.code) || 'ERR' }))
      .then(r => {
        inflight = null;
        if (stopped) return;
        const s = r && r.status;
        if (s >= 200 && s < 300) { backoff = 0; setLast('sent'); schedule(clock.now() + HEARTBEAT); return; }
        dirty = true;
        backoff = Math.min(backoff ? backoff * 2 : SEND_MIN, BACKOFF_MAX);
        if (s === 401 && r.teamError === 'clock') setLast('clock');
        else if (s === 401 || s === 403) setLast('refused');
        else if (r && TLS_ERR.test(r.error || '')) setLast('tls');
        else setLast('retrying');
        schedule(clock.now() + backoff);
      });
    return inflight;
  }

  sessions.onChange(() => {
    dirty = true;
    const now = clock.now();
    schedule(Math.max(now + CHANGE_DELAY, nextOk, backoff ? now + backoff : 0));
  });
  log(`team: publishing to ${host}`);
  schedule(clock.now() + CHANGE_DELAY);
  return {
    status: () => ({ ...stat }),
    stop() { stopped = true; if (timer) clock.clearTimeout(timer); timer = null; },
    flush() { if (timer) { clock.clearTimeout(timer); timer = null; } dirty = true; return attempt(); }
  };
}

module.exports = { start, parseUrl, post, NAME_RE, TOKEN_RE };
