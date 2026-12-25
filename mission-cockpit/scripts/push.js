// Phone alerts (v1.14.0, off until a device turns them on): Web Push with Node's own crypto. RFC 8291 encrypts the
// message, RFC 8292 names the sender. An alert says that Claude waits, on which project, and for what kind of answer.
// The sender key and the devices are in push.json, readable only by this user. Nothing here may delay or break the server.
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const CONTACT = 'https://github.com/fbrinadze-gti/mission-cockpit'; // the project's, never the user's email
const HOSTS = ['fcm.googleapis.com', 'jmt17.google.com', 'updates.push.services.mozilla.com'];
const DOMAINS = /^([a-z0-9-]+\.)+(push\.apple\.com|notify\.windows\.com)$/; // whole labels only, so not notpush.apple.com
const MAX_DEVICES = 10;
const WAIT = 30e3;           // how long a question waits before it alerts
const SETTLE = 5e3;          // after a restart: the answer that started the server is still on its way
const LATE = 10 * 60e3;      // older than this, a wait is no longer worth a first alert or another try
const TRIES = 3;
const DEADLINE = 10e3;
const TTL = 3600;            // seconds the push service keeps an alert for a phone that is off
const TOKEN_LIFE = 12 * 3600e3, TOKEN_REUSE = 6 * 3600e3;
const REPLY_MAX = 4096;
const ADDRESS_MAX = 2048;
const HOLD_MAX = 3600e3;     // the longest a push service can hold a device back
const PAD = 2048;            // every message is filled up to this, so its length says nothing; the longest is about 1300 bytes

// The address as a URL when it is a push service we know, over https on the normal port; otherwise null.
function allowed(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > ADDRESS_MAX) return null;
  let u;
  try { u = new URL(endpoint); } catch (_) { return null; }
  u.hash = ''; // never sent, so two addresses that differ only there are one device
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.href.length > ADDRESS_MAX) return null;
  return HOSTS.includes(u.hostname) || DOMAINS.test(u.hostname) ? u : null;
}

const hkdf = (key, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));
// One aes128gcm record (RFC 8291). The salt and the key are new for every message; only the RFC's example passes its own.
// pad: the size to fill the text up to, its end mark included.
function encrypt(text, { p256dh, auth }, { salt = crypto.randomBytes(16), privateKey, pad = 0 } = {}) {
  const ecdh = crypto.createECDH('prime256v1'), ua = Buffer.from(p256dh, 'base64url');
  if (privateKey) ecdh.setPrivateKey(privateKey); else ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const ikm = hkdf(ecdh.computeSecret(ua), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const end = Buffer.alloc(Math.max(1, pad - Buffer.byteLength(text))); // a 2, then zeros
  end[0] = 2;
  const head = Buffer.alloc(5);
  head.writeUInt32BE(4096); head[4] = as.length;
  return Buffer.concat([salt, head, as, c.update(text), c.update(end), c.final(), c.getAuthTag()]);
}

// One POST. Resolves { status, headers, body }, with the body cut at 4 KB; rejects when there is no answer. A redirect is
// just a status. One deadline covers DNS, connect and response.
function post(url, { headers, body }, deadlineMs = DEADLINE) {
  return new Promise((resolve, reject) => {
    let done = null; // set once the status is in: from then on trouble only shortens the body
    const req = https.request(url, { method: 'POST', headers, agent: false, rejectUnauthorized: true }, res => {
      let text = '';
      done = () => { resolve({ status: res.statusCode, headers: res.headers, body: text.slice(0, REPLY_MAX) }); req.destroy(); };
      res.setEncoding('utf8');
      res.on('data', d => { text += d; if (text.length >= REPLY_MAX) done(); });
      res.on('end', done);
      res.on('error', done);
    });
    const timer = setTimeout(() => (done ? done() : req.destroy(Object.assign(new Error('no answer in time'), { code: 'ETIMEDOUT' }))), deadlineMs);
    req.on('error', reject);
    req.on('close', () => { clearTimeout(timer); reject(new Error('closed without an answer')); }); // no effect once resolved
    req.end(body);
  });
}

// The bytes of a plain base64url string of exactly n bytes; otherwise null. The length is checked before anything is decoded.
function bytes(v, n) {
  if (typeof v !== 'string' || v.length !== Math.ceil(n * 4 / 3)) return null;
  const b = Buffer.from(v, 'base64url');
  return b.length === n && b.toString('base64url') === v ? b : null;
}
function publicOf(key) { // throws when it is not a usable private key
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(bytes(key, 32));
  return ecdh.getPublicKey();
}
function goodKeys({ p256dh, auth }) {
  if (!bytes(p256dh, 65) || !bytes(auth, 16)) return false;
  try { encrypt('', { p256dh, auth }); return true; } catch (_) { return false; } // not a point on the curve
}
// push.json: { key, sendKeyHash, devices: [{ endpoint, p256dh, auth, wrongKey? }], sent: [[session id, time of its last alerted wait]] }.
// wrongKey: the push service says the device was added under another sender key. Without the lists or a usable key the file
// is broken. One bad entry is only that entry's loss. Addresses are checked when used, not here.
function valid(j) {
  if (!j || !Array.isArray(j.devices) || !Array.isArray(j.sent)) return false;
  try { return j.key === undefined || !!publicOf(j.key); } catch (_) { return false; }
}
const goodDevice = d => !!d && typeof d.endpoint === 'string' && goodKeys(d);
const goodSent = s => Array.isArray(s) && typeof s[0] === 'string' && Number.isFinite(s[1]);

// sendKeyHash: a hash of the cockpit's sending key; when it differs from the saved one, every device is dropped.
// watch and test never throw. publicKey, count, remove and removeAll throw when push.json can't be read or written.
function create({ dir, now = Date.now, post: send = post, enabled = true, sendKeyHash = '', timers = { setTimeout, clearTimeout },
  log = m => console.error(new Date().toISOString(), m) }) {
  const file = path.join(dir, 'push.json');
  const waits = new Map();     // session id -> the open episode { t, state, project, sent, timer }
  const notBefore = new Map(); // endpoint -> when its service said to come back
  const tokens = new Map();    // push origin -> { made, value }
  let data = null;

  // A broken file is set aside. One that can't be read right now (locked, say) throws, so nothing overwrites it, and is tried again next time.
  function load() {
    if (data) return data;
    let text = null, j = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (text !== null) {
      fs.chmodSync(file, 0o600); // a restored copy may be open to others; on Windows the profile ACL protects it
      try { j = JSON.parse(text); } catch (_) { /* broken: set aside below */ }
      if (!valid(j)) {
        fs.renameSync(file, file + '.broken');
        log('push: push.json is broken; moved to push.json.broken. Turn alerts on again on each device');
        j = null;
      }
    }
    data = j || { devices: [], sent: [] };
    const devices = data.devices.filter(goodDevice), sent = data.sent.filter(goodSent);
    const dropped = data.devices.length - devices.length, changed = dropped || sent.length !== data.sent.length;
    Object.assign(data, { devices, sent });
    if (dropped) log(`push: ${dropped} unreadable device(s) in push.json removed`);
    if (data.sendKeyHash !== sendKeyHash) {
      Object.assign(data, { sendKeyHash, devices: [] });
      if (devices.length) log("push: the cockpit's token changed; every device was removed");
    }
    if (changed || data.devices.length !== devices.length) {
      try { save(); } catch (e) { data = null; throw e; } // read again next time, so the file is cleaned too
    }
    return data;
  }
  function save() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch (e) { try { fs.unlinkSync(tmp); } catch (_) { /* never made */ } throw e; }
  }
  // The new list, or the old one when it can't be saved: memory never says more than the file.
  function setDevices(list) {
    const d = load(), before = d.devices;
    d.devices = list;
    try { save(); } catch (e) { d.devices = before; throw e; }
    for (const x of before.concat(list)) if (!before.includes(x) || !list.includes(x)) notBefore.delete(x.endpoint);
  }
  // For work nobody waits on: a failure is logged, never thrown.
  function quietly(what, fn) { try { return fn(); } catch (e) { log(`push: ${what}: ${e.code || e.message}`); } }

  function publicKey() {
    if (!enabled) return '';
    const d = load();
    if (!d.key) {
      d.key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }).d;
      try { save(); } catch (e) { delete d.key; throw e; } // a key that isn't kept would strand the devices that used it
    }
    return publicOf(d.key).toString('base64url');
  }

  // Who sends: a signed token per push service (RFC 8292). Apple asks not to renew it more than once an hour.
  function authorization(origin) {
    const t = now(), had = tokens.get(origin);
    if (had && t >= had.made && t - had.made < TOKEN_REUSE) return had.value;
    const pub = publicKey(), raw = Buffer.from(pub, 'base64url');
    const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const text = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: origin, exp: Math.floor((t + TOKEN_LIFE) / 1000), sub: CONTACT });
    const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: load().key,
      x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
    const value = `vapid t=${text}.${crypto.sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${pub}`;
    tokens.set(origin, { made: t, value });
    return value;
  }

  // One message to one device. Never rejects. retry: the trouble may pass.
  async function deliver(device, message) {
    const url = allowed(device.endpoint);
    if (!url) { log('push: a saved address is not a push service we know; not used'); return { ok: false, status: 0 }; }
    if (now() < (notBefore.get(device.endpoint) || 0)) return { ok: false, status: 429, retry: true };
    let headers, body;
    try {
      body = encrypt(JSON.stringify(message), device, { pad: PAD });
      headers = { authorization: authorization(url.origin), ttl: String(TTL), urgency: 'high',
        'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', 'content-length': body.length };
    } catch (e) { log('push: could not make the message: ' + (e.code || e.message)); return { ok: false, status: 0 }; }
    let r;
    try { r = await send(url, { headers, body }); } catch (e) { log(`push: no answer from ${url.hostname}: ${e.code || 'error'}`); return { ok: false, status: 0, retry: true }; }
    const { status } = r, ok = status >= 200 && status < 300;
    if (!ok) log(`push: ${url.hostname} answered ${status}`);
    const wrongKey = status === 404 && url.hostname === 'updates.push.services.mozilla.com' && errno(r.body) === 102;
    const retry = status === 406 || status === 429 || status >= 500;
    quietly('could not save a device', () => {
      const { devices } = load();
      if (!devices.includes(device)) return; // removed or renewed meanwhile
      const after = retry ? Math.min(retryAfter(r.headers), HOLD_MAX) : 0;
      if (after > 0) notBefore.set(device.endpoint, now() + after);
      if ((status === 404 || status === 410) && !wrongKey) setDevices(devices.filter(x => x !== device));
      else if ((wrongKey || ok) && wrongKey !== !!device.wrongKey) {
        const { endpoint, p256dh, auth } = device;
        setDevices(devices.map(x => (x !== device ? x : { endpoint, p256dh, auth, ...(wrongKey && { wrongKey }) })));
      }
    });
    return { ok, status, retry };
  }
  function errno(body) { try { return JSON.parse(body).errno; } catch (_) { return null; } } // not every service answers in JSON
  function retryAfter(headers) { // seconds or a date, as ms from now; 0 when there is none
    const v = String((headers && headers['retry-after']) || '');
    return (/^\d+$/.test(v) ? v * 1000 : Date.parse(v) - now()) || 0;
  }

  // The alert for one episode, to one device: at most TRIES times, and only while that wait is still open. Nobody waits for it.
  function alert(sid, ep, endpoint, n = 1) {
    attempt(sid, ep, endpoint, n).catch(e => log('push: could not send an alert: ' + (e.code || e.message)));
  }
  async function attempt(sid, ep, endpoint, n) {
    if (waits.get(sid) !== ep) return;
    const device = load().devices.find(d => d.endpoint === endpoint);
    if (!device) return;
    const r = await deliver(device, { title: 'Claude needs you', project: ep.project, kind: ep.state, url: address(sid) });
    if (!r.retry || n >= TRIES) return;
    const wait = Math.max(WAIT, (notBefore.get(endpoint) || 0) - now());
    if (wait <= LATE) later(() => alert(sid, ep, endpoint, n + 1), wait);
  }
  function later(fn, ms) {
    const h = timers.setTimeout(fn, ms);
    if (h && h.unref) h.unref();
    return h;
  }
  const address = sid => { const p = '/s/' + encodeURIComponent(sid); return p.length <= 500 ? p : '/'; };

  // Saved before it is sent, so a restart can't repeat it. A time older than LATE never alerts anyway, so it isn't kept.
  function markSent(sid, ep) {
    quietly('could not save that an alert went out', () => {
      const d = load();
      if (!d.devices.length) return;
      d.sent = d.sent.filter(([id, t]) => id !== sid && now() - t < LATE).concat([[sid, ep.t]]);
      save();
    });
  }
  function due(sid, ep) {
    const endpoints = load().devices.map(d => d.endpoint);
    if (!endpoints.length) return;
    ep.sent = true;
    markSent(sid, ep);
    for (const e of endpoints) alert(sid, ep, e);
  }

  // waiting: { t, state } while a question or a plan is open, else null. One alert from there until it clears.
  function watch(sid, project, waiting) {
    if (!enabled) return;
    const w = waiting && (waiting.state === 'question' || waiting.state === 'plan') ? waiting : null;
    let ep = waits.get(sid);
    if (!w) { if (ep) { timers.clearTimeout(ep.timer); waits.delete(sid); } return; }
    if (ep) { // the same wait, announced again: remember its newer time, which is the one a restart would see
      ep.state = w.state; // a question can become a plan
      if (w.t > ep.t) { ep.t = w.t; if (ep.sent) markSent(sid, ep); }
      return;
    }
    // A folder's name, never its path.
    ep = { t: w.t, state: w.state, project: String(project || '').split(/[\\/]/).pop().slice(0, 100), sent: false, timer: null };
    waits.set(sid, ep);
    const age = now() - w.t;
    if (age >= LATE) { ep.sent = true; return; } // counts as sent, so a newer notice about it is remembered too
    quietly('could not start an alert', () => {
      ep.sent = load().sent.some(([id, t]) => id === sid && w.t <= t);
      if (!ep.sent) ep.timer = later(() => quietly('could not send an alert', () => due(sid, ep)), Math.min(WAIT, Math.max(SETTLE, WAIT - age)));
    });
  }

  function add(sub) {
    if (!enabled) return { ok: false, error: 'phone alerts are turned off in config.json' };
    const url = allowed(sub && sub.endpoint), { p256dh, auth } = (sub && sub.keys) || {};
    if (!url) return { ok: false, error: 'not the address of a push service the cockpit knows' };
    if (!goodKeys({ p256dh, auth })) return { ok: false, error: "the device's keys are not valid" };
    try {
      const others = load().devices.filter(x => x.endpoint !== url.href);
      if (others.length >= MAX_DEVICES) return { ok: false, error: `there are already ${MAX_DEVICES} devices; turn one off first` };
      setDevices(others.concat({ endpoint: url.href, p256dh, auth }));
      return { ok: true };
    } catch (e) {
      log('push: could not save a device: ' + (e.code || e.message));
      return { ok: false, error: 'could not save the device' };
    }
  }
  const href = endpoint => { const u = allowed(endpoint); return u ? u.href : endpoint; }; // as add saved it
  function keep(test) {
    if (!enabled) return;
    const { devices } = load(), left = devices.filter(test);
    if (left.length !== devices.length) setDevices(left);
  }

  async function test(endpoint) {
    const device = enabled && quietly('could not read the devices', () => load().devices.find(d => d.endpoint === href(endpoint)));
    if (!device) return { ok: false, status: 0 };
    const { ok, status } = await deliver(device, { title: 'Phone alerts work', project: '', kind: 'test', url: '/' });
    return { ok, status };
  }

  // Whether a device is on the list, and whether its push service said the key it was added with no longer fits.
  function check(endpoint) {
    const d = enabled && load().devices.find(x => x.endpoint === href(endpoint));
    return { on: !!d, wrongKey: !!(d && d.wrongKey) };
  }

  if (enabled) quietly('could not read push.json', load);
  return { publicKey, add, remove: endpoint => keep(d => d.endpoint !== href(endpoint)), removeAll: () => keep(() => false),
    count: () => (enabled ? load().devices.length : 0), test, check, watch };
}

module.exports = { create, encrypt, post, valid, goodDevice };
