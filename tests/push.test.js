'use strict';
// Phone alerts (v1.14.0): encryption, the sender token, the address list, when an alert goes out and what a reply means.
// Nothing here reaches a push service: every Push gets its own post, and the default one is only tried against loopback.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SCRIPTS = path.join(__dirname, '..', 'mission-cockpit', 'scripts');
const Push = require(path.join(SCRIPTS, 'push.js'));

const APPLE = 'https://web.push.apple.com/', MOZILLA = 'https://updates.push.services.mozilla.com/wpush/v2/';
const MIN = 60e3, HOUR = 60 * MIN, START = 1.7e12;
const b64 = s => Buffer.from(s, 'base64url');
const clean = s => s.replace(/\s/g, '');
const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-push-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

function clockFake(now = START) {
  let n = 0, q = [];
  return {
    now: () => now,
    set: t => { now = t; },
    timers: {
      setTimeout(fn, ms) { const h = { at: now + ms, fn, id: ++n }; q.push(h); return h; },
      clearTimeout(h) { q = q.filter(x => x !== h); }
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at || a.id - b.id);
        const h = q[0];
        if (!h || h.at > end) break;
        q.shift(); now = Math.max(now, h.at); h.fn();
        await settle();
      }
      now = end;
    }
  };
}

// A phone: its keys, and what it reads out of a message.
function phone(endpoint) {
  const ecdh = crypto.createECDH('prime256v1'), pub = ecdh.generateKeys(), auth = crypto.randomBytes(16);
  const h = (key, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));
  return {
    sub: { endpoint, keys: { p256dh: pub.toString('base64url'), auth: auth.toString('base64url') } },
    read(body) {
      const salt = body.subarray(0, 16), as = body.subarray(21, 86), sealed = body.subarray(86);
      const ikm = h(ecdh.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), pub, as]), 32);
      const d = crypto.createDecipheriv('aes-128-gcm', h(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), h(ikm, salt, 'Content-Encoding: nonce\0', 12));
      d.setAuthTag(sealed.subarray(-16));
      const text = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
      let end = text.length - 1;
      while (end > 0 && text[end] === 0) end--; // padding: a 2, then zeros
      assert.equal(text[end], 2);
      return JSON.parse(text.subarray(0, end).toString('utf8'));
    }
  };
}

// A Push on a fake clock. reply(url, n) decides each answer; every call is recorded.
function rig(t, { dir = tmp(t), clock = clockFake(), reply = () => ({ status: 201 }), ...over } = {}) {
  const sent = [], logs = [];
  const push = Push.create({ dir, now: clock.now, timers: clock.timers, enabled: true, sendKeyHash: 'h1', log: m => logs.push(m),
    post: async (url, req) => { sent.push({ url: String(url), at: clock.now(), ...req }); return reply(String(url), sent.length); }, ...over });
  return { dir, clock, push, sent, logs, file: path.join(dir, 'push.json'),
    saved: () => JSON.parse(fs.readFileSync(path.join(dir, 'push.json'), 'utf8')) };
}
const ask = (t, state = 'question') => ({ t, state });
function token(call) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(call.headers.authorization);
  assert.ok(m, call.headers.authorization);
  return { raw: m[0], head: JSON.parse(b64(m[1])), body: JSON.parse(b64(m[2])), signed: m[1] + '.' + m[2], sig: b64(m[3]), k: m[4] };
}

test('encrypt: matches the worked example in RFC 8291, Appendix A, byte for byte', () => {
  const out = Push.encrypt(b64('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24'), {
    p256dh: clean('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'),
    auth: 'BTBZMqHH6r4Tts7J_aSIgg'
  }, { salt: b64('DGv6ra1nlYgDCS1FRnbzlw'), privateKey: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') });
  assert.equal(out.toString('base64url'), clean(`
    DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
    mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
    pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`));
});

test('encrypt: every message has its own salt and its own key', () => {
  const p = phone(APPLE + 'a'), one = Push.encrypt(Buffer.from('{}'), p.sub.keys), two = Push.encrypt(Buffer.from('{}'), p.sub.keys);
  assert.notDeepEqual(one.subarray(0, 16), two.subarray(0, 16));
  assert.notDeepEqual(one.subarray(21, 86), two.subarray(21, 86));
});

test('the sender token is ES256, names the push origin, lasts 12 hours, and holds no email', async t => {
  const r = rig(t), p = phone(APPLE + 'abc');
  assert.deepEqual(r.push.add(p.sub), { ok: true });
  assert.deepEqual(await r.push.test(p.sub.endpoint), { ok: true, status: 201 });
  const k = token(r.sent[0]);
  assert.deepEqual(k.head, { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(k.body, { aud: 'https://web.push.apple.com', exp: START / 1000 + 12 * 3600, sub: 'https://github.com/fbrinadze-gti/mission-cockpit' });
  assert.equal(k.k, r.push.publicKey());
  const pub = b64(k.k);
  assert.equal(pub.length, 65);
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(k.signed), { key, dsaEncoding: 'ieee-p1363' }, k.sig));
  assert.ok(Number(r.sent[0].headers.ttl) > 0);
  assert.equal(r.sent[0].headers['content-encoding'], 'aes128gcm');
  assert.equal(rig(t, { dir: r.dir }).push.publicKey(), k.k, 'the key survives a restart');
});

const REFUSED = ['http://web.push.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://me@web.push.apple.com/x', 'https://me:pw@fcm.googleapis.com/x',
  'https://127.0.0.1/x', 'https://[::1]/x', 'https://localhost/x', 'https://evil-push.apple.com.example.com/x', 'https://notpush.apple.com/x',
  'https://push.apple.com/x', 'https://evilnotify.windows.com/x', 'https://a.fcm.googleapis.com/x', 'https://fcm.googleapis.com.example.com/x',
  'https://example.com/#.push.apple.com', 'https://example.com\\.push.apple.com/x', 'ftp://fcm.googleapis.com/x', 'nonsense', '', null, 7,
  'https://fcm.googleapis.com/' + 'a'.repeat(3000), 'https://fcm.googleapis.com/' + '\u20ac'.repeat(1000), // over the limit once encoded
  'https://.push.apple.com/x', 'https://a..notify.windows.com/x'];

test('add refuses http, a port, a username, an IP, localhost, evil-push.apple.com.example.com and notpush.apple.com', t => {
  const r = rig(t);
  for (const e of REFUSED) {
    const a = r.push.add({ ...phone('x').sub, endpoint: e });
    assert.equal(a.ok, false, String(e));
    assert.ok(a.error);
  }
  assert.equal(r.push.count(), 0);
  for (const e of [APPLE + 'x', 'https://fcm.googleapis.com/fcm/send/x', 'https://jmt17.google.com/fcm/send/x', MOZILLA + 'x', 'https://wns2-by3p.notify.windows.com/w/?token=x'])
    assert.deepEqual(r.push.add(phone(e).sub), { ok: true }, e);
});

test('add refuses keys that are missing, short or not a point on the curve', t => {
  const r = rig(t), { endpoint, keys } = phone(APPLE + 'x').sub;
  const off = Buffer.alloc(65, 1); off[0] = 4;
  for (const k of [undefined, null, {}, { ...keys, auth: 'AAAA' }, { ...keys, auth: 5 }, { ...keys, p256dh: 'AAAA' }, { ...keys, p256dh: off.toString('base64url') }])
    assert.equal(r.push.add({ endpoint, keys: k }).ok, false, JSON.stringify(k));
  for (const s of [undefined, null, 'x', {}]) assert.equal(r.push.add(s).ok, false);
  assert.equal(r.push.count(), 0);
});

test('an address that stopped being allowed is not used, even when it is in push.json', async t => {
  const r = rig(t), good = phone(APPLE + 'good');
  r.push.add(good.sub);
  const j = r.saved(), bad = 'https://push.example.com/x';
  j.devices.push({ ...j.devices[0], endpoint: bad });
  fs.writeFileSync(r.file, JSON.stringify(j));
  const again = rig(t, { dir: r.dir });
  assert.deepEqual(await again.push.test(bad), { ok: false, status: 0 });
  again.push.watch('s', 'p', ask(START));
  await again.clock.advance(HOUR);
  assert.deepEqual(again.sent.map(x => x.url), [good.sub.endpoint]);
  again.push.remove(bad);
  assert.equal(again.push.count(), 1);
});

test('a redirect is not followed', async t => {
  const r = rig(t, { reply: () => ({ status: 307, headers: { location: 'https://example.com/' } }) }), p = phone(APPLE + 'x');
  r.push.add(p.sub);
  assert.deepEqual(await r.push.test(p.sub.endpoint), { ok: false, status: 307 });
  assert.equal(r.sent.length, 1);
  assert.equal(r.push.count(), 1);
});

// The real post, with https.request pointed at a loopback server for the length of the test.
test('the default post: one request, no redirect, a capped body, a time limit, certificates always checked', async t => {
  const seen = [];
  const srv = http.createServer((q, s) => {
    seen.push(q.method + ' ' + q.url);
    if (q.url === '/slow') return;
    if (q.url === '/half') { s.writeHead(503); return s.write('{'); }
    if (q.url === '/moved') { s.writeHead(307, { location: '/elsewhere' }); return s.end(); }
    s.writeHead(429, { 'retry-after': '7' }); s.end('x'.repeat(50000));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const real = https.request;
  let opts;
  https.request = (url, o, cb) => { opts = o; return http.request({ host: '127.0.0.1', port: srv.address().port, path: url.pathname, method: o.method, headers: o.headers }, cb); };
  t.after(() => { https.request = real; srv.close(); if (srv.closeAllConnections) srv.closeAllConnections(); });
  const go = (p, ms) => Push.post(new URL('https://web.push.apple.com' + p), { headers: {}, body: Buffer.from('b') }, ms);
  const big = await go('/big');
  assert.equal(big.status, 429);
  assert.equal(big.headers['retry-after'], '7');
  assert.ok(big.body.length <= 4096);
  assert.equal(opts.rejectUnauthorized, true);
  assert.equal((await go('/moved')).status, 307);
  await assert.rejects(go('/slow', 50));
  assert.equal((await go('/half', 200)).status, 503, 'an answer whose text never ends is still an answer');
  assert.deepEqual(seen, ['POST /big', 'POST /moved', 'POST /slow', 'POST /half']);
});

test('the 11th device is refused; the same device twice is one', t => {
  const r = rig(t);
  for (let i = 0; i < 10; i++) assert.equal(r.push.add(phone(APPLE + i).sub).ok, true);
  assert.equal(r.push.add(phone(APPLE + '3').sub).ok, true, 'a known device renews its keys');
  assert.equal(r.push.count(), 10);
  assert.equal(r.push.add(phone(APPLE + 'new').sub).ok, false);
  r.push.remove(APPLE + '3');
  assert.equal(r.push.count(), 9);
  r.push.removeAll();
  assert.equal(rig(t, { dir: r.dir }).push.count(), 0);
});

test('an alert goes out at 30 seconds, once; answered at 29 seconds sends nothing', async t => {
  const r = rig(t);
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('a', 'p', ask(START));
  r.push.watch('b', 'p', ask(START, 'plan'));
  await r.clock.advance(29e3);
  r.push.watch('b', 'p', null);
  assert.equal(r.sent.length, 0);
  await r.clock.advance(1e3);
  assert.equal(r.sent.length, 1);
  await r.clock.advance(HOUR);
  r.push.watch('a', 'p', ask(START));
  await r.clock.advance(HOUR);
  assert.equal(r.sent.length, 1);
  r.push.watch('a', 'p', null);
  r.push.watch('a', 'p', ask(r.clock.now()));
  await r.clock.advance(MIN);
  assert.equal(r.sent.length, 2, 'the next question is a new one');
});

test('a restart does not repeat a sent alert, and still sends one for a question younger than 10 minutes that had none', async t => {
  const r = rig(t), clock = r.clock;
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('sent', 'p', ask(START));
  await clock.advance(31e3);
  r.push.watch('sent', 'p', ask(clock.now())); // announced again after the alert
  assert.equal(r.sent.length, 1);

  await clock.advance(MIN);
  const again = rig(t, { dir: r.dir, clock });
  again.push.watch('sent', 'p', ask(START + 31e3));
  again.push.watch('open', 'p', ask(START + MIN));
  again.push.watch('answered', 'p', ask(START));
  again.push.watch('old', 'p', ask(clock.now() - 10 * MIN));
  await clock.advance(1e3);
  assert.equal(again.sent.length, 0, 'the answer that started the server gets a moment to arrive');
  again.push.watch('answered', 'p', null);
  await clock.advance(HOUR);
  assert.equal(again.sent.length, 1);
  again.push.watch('sent', 'p', null);
  again.push.watch('sent', 'p', ask(clock.now()));
  await clock.advance(MIN);
  assert.equal(again.sent.length, 2, 'a later question in the same session still alerts');
});

test('the same wait announced twice sends one alert; a permission sends none', async t => {
  const r = rig(t);
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('a', 'p', ask(START));
  r.push.watch('perm', 'p', ask(START, 'permission'));
  await r.clock.advance(20e3);
  r.push.watch('a', 'p', ask(START + 20e3));
  await r.clock.advance(10e3);
  assert.equal(r.sent.length, 1, 'the second notice does not start the 30 seconds again');
  await r.clock.advance(HOUR);
  assert.equal(r.sent.length, 1);
});

test('a new token drops every device', t => {
  const r = rig(t);
  r.push.add(phone(APPLE + 'x').sub);
  assert.equal(rig(t, { dir: r.dir }).push.count(), 1);
  const other = rig(t, { dir: r.dir, sendKeyHash: 'h2' });
  assert.deepEqual(r.saved().devices, [], 'gone from the file too, before anything is asked of it');
  assert.equal(other.push.count(), 0);
  assert.equal(rig(t, { dir: r.dir }).push.count(), 0);
});

test('404 and 410 remove the device; 400, 401, 403, 406, 413, 429, 500 and no answer do not; the others still get theirs', async t => {
  const codes = [404, 410, 400, 401, 403, 406, 413, 429, 500, 0];
  const r = rig(t, { reply: url => { const c = Number(url.split('/').pop()); if (!c) throw new Error('ECONNRESET'); return { status: c }; } });
  for (const c of codes) r.push.add(phone(APPLE + c).sub);
  r.push.watch('a', 'p', ask(START));
  await r.clock.advance(30e3);
  assert.equal(r.sent.length, 10);
  assert.deepEqual(r.saved().devices.map(d => Number(d.endpoint.split('/').pop())), codes.slice(2));
  await r.clock.advance(HOUR);
  const tries = c => r.sent.filter(x => x.url === APPLE + c).length;
  assert.deepEqual(codes.map(tries), [1, 1, 1, 1, 1, 3, 1, 3, 3, 3], 'only a passing trouble is tried again, twice');
  assert.deepEqual(await r.push.test(APPLE + '0'), { ok: false, status: 0 });
  assert.ok(!r.logs.join('\n').includes(APPLE), 'a device address is a secret, so it is never logged');
});

test('a 404 from Mozilla with errno 102 is a wrong sender key: the device stays and doctor can say so', async t => {
  let answer = { status: 404, body: '{"code":404,"errno":102}' };
  const r = rig(t, { reply: () => answer });
  r.push.add(phone(MOZILLA + 'x').sub);
  r.push.add(phone(APPLE + 'x').sub);
  await r.push.test(MOZILLA + 'x');
  await r.push.test(APPLE + 'x');
  assert.deepEqual(r.saved().devices.map(d => [d.endpoint, d.wrongKey]), [[MOZILLA + 'x', true]], 'only Mozilla means that by it');
  answer = { status: 201 };
  await r.push.test(MOZILLA + 'x');
  assert.equal(r.saved().devices[0].wrongKey, undefined);
  answer = { status: 404, body: '{"errno":103}' };
  await r.push.test(MOZILLA + 'x');
  assert.equal(r.push.count(), 0);
});

test('Retry-After is honoured, and a late alert for a wait that has cleared is not sent', async t => {
  const busy = after => (url, n) => (n === 1 ? { status: 429, headers: { 'retry-after': after } } : { status: 201 });
  for (const after of ['120', new Date(START + 150e3).toUTCString()]) {
    const r = rig(t, { reply: busy(after) });
    r.push.add(phone(APPLE + 'x').sub);
    r.push.watch('a', 'p', ask(START));
    await r.clock.advance(149e3);
    assert.deepEqual(await r.push.test(APPLE + 'x'), { ok: false, status: 429 }, 'a test waits its turn too');
    assert.equal(r.sent.length, 1);
    await r.clock.advance(2e3);
    assert.equal(r.sent.length, 2);
    await r.clock.advance(HOUR);
    assert.equal(r.sent.length, 2);
  }
  const r = rig(t, { reply: busy('120') });
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('a', 'p', ask(START));
  await r.clock.advance(MIN);
  r.push.watch('a', 'p', null);
  await r.clock.advance(HOUR);
  assert.equal(r.sent.length, 1);
});

test('the sender token is reused for at least an hour', async t => {
  const r = rig(t);
  r.push.add(phone(APPLE + 'x').sub);
  r.push.add(phone(MOZILLA + 'x').sub);
  const at = async (time, e) => { r.clock.set(time); await r.push.test(e); return token(r.sent[r.sent.length - 1]); };
  const first = await at(START, APPLE + 'x');
  assert.equal((await at(START + HOUR, APPLE + 'x')).raw, first.raw);
  assert.equal((await at(START + HOUR, MOZILLA + 'x')).body.aud, 'https://updates.push.services.mozilla.com');
  for (const time of [START + 11.9 * HOUR, START + 30 * HOUR, START - 20 * HOUR]) { // also after the clock is set back
    const left = (await at(time, APPLE + 'x')).body.exp - time / 1000;
    assert.ok(left > 0 && left <= 24 * 3600, 'valid when used: ' + left);
  }
});

test('the message holds title, project, kind and address only: no question text, prompt, path or command', async t => {
  const r = rig(t), p = phone(APPLE + 'x');
  r.push.add(p.sub);
  r.push.watch('id/1', 'widgets', { ...ask(START), text: 'Drop the users table?', cwd: '/home/ana/widgets', command: 'rm -rf' });
  r.push.watch('id2', 'C:\\Users\\ana\\' + 'long'.repeat(2000), ask(START, 'plan'));
  await r.clock.advance(30e3);
  assert.deepEqual(p.read(r.sent[0].body), { title: 'Claude needs you', project: 'widgets', kind: 'question', url: '/s/id%2F1' });
  const two = p.read(r.sent[1].body);
  assert.equal(two.kind, 'plan');
  assert.ok(!two.project.includes('ana') && r.sent[1].body.length < 3000);
  const outside = JSON.stringify([r.sent[0].url, r.sent[0].headers]);
  assert.ok(!/widgets|question|id/.test(outside.replace(/vapid[^"]*/, '')), outside);
});

test('push.json is owner-only; a broken one is set aside and does not stop the server', t => {
  const r = rig(t), posix = process.platform !== 'win32', mode = () => fs.statSync(r.file).mode & 0o777;
  r.push.add(phone(APPLE + 'x').sub);
  if (posix) {
    assert.equal(mode(), 0o600);
    fs.chmodSync(r.file, 0o644);
    rig(t, { dir: r.dir });
    assert.equal(mode(), 0o600, 'tightened when read');
  }
  assert.deepEqual(fs.readdirSync(r.dir), ['push.json'], 'no temporary file left');
  for (const text of ['{"devices":[', 'null', '[]', '{"devices":{}}', '{"devices":[],"sent":[],"key":"short"}']) {
    fs.writeFileSync(r.file, text);
    const next = rig(t, { dir: r.dir });
    assert.equal(next.push.count(), 0, text);
    assert.equal(fs.readFileSync(r.file + '.broken', 'utf8'), text);
    assert.equal(next.push.add(phone(APPLE + 'y').sub).ok, true);
    assert.equal(rig(t, { dir: r.dir }).push.count(), 1);
  }
});

test('a push.json that cannot be read now is left alone, and nothing throws into the server', async t => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'push.json')); // reading it fails, and not with "no such file"
  const r = rig(t, { dir });
  r.push.watch('a', 'p', ask(START));
  await r.clock.advance(MIN);
  assert.equal(r.push.add(phone(APPLE + 'x').sub).ok, false);
  assert.ok(r.logs.length);
  assert.ok(fs.statSync(path.join(dir, 'push.json')).isDirectory());
});

test('"push": false sends nothing and saves nothing', async t => {
  const r = rig(t, { enabled: false });
  assert.equal(r.push.publicKey(), '');
  assert.equal(r.push.add(phone(APPLE + 'x').sub).ok, false);
  r.push.watch('a', 'p', ask(START));
  await r.clock.advance(HOUR);
  assert.deepEqual(await r.push.test(APPLE + 'x'), { ok: false, status: 0 });
  r.push.remove(APPLE + 'x');
  r.push.removeAll();
  assert.equal(r.push.count(), 0);
  assert.deepEqual([r.sent.length, fs.readdirSync(r.dir)], [0, []]);

  const setting = config => { // a child, because config.js reads the file once, when it loads
    fs.writeFileSync(path.join(r.dir, 'config.json'), JSON.stringify(config));
    return execFileSync(process.execPath, ['-p', 'require(process.argv[1]).push', path.join(SCRIPTS, 'config.js')],
      { env: { ...process.env, COCKPIT_DIR: r.dir }, encoding: 'utf8' }).trim();
  };
  assert.deepEqual([setting({ push: false }), setting({})], ['false', 'true']);
});

// ---------- from the review of the first version ----------
// The next rename fails, as it does when a virus scanner holds the file.
function failOnce(t) {
  const real = fs.renameSync;
  fs.renameSync = () => { fs.renameSync = real; throw Object.assign(new Error('locked'), { code: 'EPERM' }); };
  t.after(() => { fs.renameSync = real; });
}

test('a removal that could not be saved throws, and trying again really removes', t => {
  for (const off of [p => p.removeAll(), p => p.remove(APPLE + 'x')]) {
    const r = rig(t);
    r.push.add(phone(APPLE + 'x').sub);
    failOnce(t);
    assert.throws(() => off(r.push), /locked/);
    assert.equal(r.push.count(), 1);
    off(r.push);
    assert.equal(r.push.count(), 0);
    assert.equal(rig(t, { dir: r.dir }).push.count(), 0);
  }
});

test('a new token whose clean-up could not be saved is cleaned up at the next use', t => {
  const r = rig(t);
  r.push.add(phone(APPLE + 'x').sub);
  failOnce(t);
  const next = rig(t, { dir: r.dir, sendKeyHash: 'h2' });
  assert.equal(r.saved().devices.length, 1);
  next.push.removeAll();
  assert.deepEqual(r.saved().devices, []);
});

test('a reply that could not be saved is acted on again by the next one', async t => {
  let answer = { status: 404, body: '{"errno":102}' };
  const r = rig(t, { reply: () => answer });
  r.push.add(phone(MOZILLA + 'x').sub);
  failOnce(t);
  await r.push.test(MOZILLA + 'x');
  assert.equal(r.saved().devices[0].wrongKey, undefined);
  await r.push.test(MOZILLA + 'x');
  assert.equal(r.saved().devices[0].wrongKey, true);
  assert.deepEqual(r.push.check(MOZILLA + 'x'), { on: true, wrongKey: true });
  assert.deepEqual(r.push.check(MOZILLA + 'y'), { on: false, wrongKey: false });
  answer = { status: 410 };
  failOnce(t);
  await r.push.test(MOZILLA + 'x');
  assert.equal(r.push.count(), 1);
  await r.push.test(MOZILLA + 'x');
  assert.deepEqual(r.saved().devices, []);
});

test('add refuses keys that are not strings, are too long or are not plain base64url, and a restart keeps the good device', t => {
  const r = rig(t), good = phone(APPLE + 'good');
  assert.equal(r.push.add(good.sub).ok, true);
  const key = r.push.publicKey(), { p256dh, auth } = phone('x').sub.keys;
  const bad = [{ p256dh: [...b64(p256dh)], auth }, { p256dh, auth: [...b64(auth)] }, { p256dh: b64(p256dh), auth }, { p256dh, auth: { length: 22 } },
    { p256dh: '!'.repeat(3e6) + p256dh, auth }, { p256dh, auth: auth + '\n' }, { p256dh: p256dh + '=', auth }, { p256dh, auth: auth + '==' }];
  for (const keys of bad) assert.equal(r.push.add({ endpoint: APPLE + 'bad', keys }).ok, false, JSON.stringify(keys).slice(0, 60));
  const again = rig(t, { dir: r.dir });
  assert.equal(again.push.count(), 1);
  assert.equal(again.push.publicKey(), key);
  assert.ok(!fs.existsSync(r.file + '.broken'));
});

test('one bad device in push.json costs neither the others nor the sender key', async t => {
  const r = rig(t), good = phone(APPLE + 'good');
  r.push.add(good.sub);
  const key = r.push.publicKey(), j = r.saved(), d = j.devices[0];
  const off = Buffer.alloc(65, 1); off[0] = 4;
  j.devices = [null, 7, { ...d, endpoint: 5 }, { ...d, p256dh: [4, 1] }, { ...d, auth: d.auth + '!' }, { ...d, p256dh: off.toString('base64url') }, {}, d];
  j.sent = [null, ['a'], ['b', 'c'], ['ok', START]];
  fs.writeFileSync(r.file, JSON.stringify(j));
  const again = rig(t, { dir: r.dir });
  assert.equal(again.push.count(), 1);
  assert.equal(again.push.publicKey(), key);
  assert.deepEqual([again.saved().devices, again.saved().sent], [[d], [['ok', START]]]);
  assert.deepEqual(await again.push.test(good.sub.endpoint), { ok: true, status: 201 });
  assert.ok(!fs.existsSync(r.file + '.broken'));
});

test('an alert that cannot be made is logged, never an unhandled rejection', async t => {
  const r = rig(t), stray = [], hear = e => stray.push(e);
  process.on('unhandledRejection', hear);
  t.after(() => process.off('unhandledRejection', hear));
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('bad\ud800', 'p', ask(START));
  await r.clock.advance(MIN);
  assert.deepEqual(stray, []);
  assert.ok(r.logs.some(l => /could not send an alert/.test(l)), r.logs.join());
});

test('a wait too old to alert stays quiet when it is announced again and the server restarts once more', async t => {
  const r = rig(t), clock = r.clock;
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('a', 'p', ask(START));
  await clock.advance(20 * MIN);
  assert.equal(r.sent.length, 1);
  const two = rig(t, { dir: r.dir, clock });
  two.push.watch('a', 'p', ask(START));
  two.push.watch('a', 'p', ask(clock.now()));
  await clock.advance(MIN);
  const three = rig(t, { dir: r.dir, clock });
  three.push.watch('a', 'p', ask(clock.now() - MIN));
  await clock.advance(HOUR);
  assert.equal(two.sent.length + three.sent.length, 0);

  const none = rig(t);
  none.push.watch('a', 'p', ask(START - HOUR));
  none.push.watch('a', 'p', ask(START));
  assert.deepEqual(fs.readdirSync(none.dir), [], 'without a device nothing is written');
});

test('a question that became a plan is announced as a plan', async t => {
  const r = rig(t), p = phone(APPLE + 'x');
  r.push.add(p.sub);
  r.push.watch('a', 'p', ask(START));
  r.push.watch('a', 'p', ask(START, 'plan'));
  await r.clock.advance(30e3);
  assert.deepEqual(r.sent.map(s => p.read(s.body).kind), ['plan']);
});

test('Retry-After holds a device back for an hour at most, and not after it is removed or added again', async t => {
  const r = rig(t, { reply: (url, n) => (n % 2 ? { status: 429, headers: { 'retry-after': '999999999' } } : { status: 201 }) }), p = phone(APPLE + 'x');
  const go = () => r.push.test(APPLE + 'x').then(x => x.status);
  r.push.add(p.sub);
  assert.equal(await go(), 429);
  await r.clock.advance(HOUR - 1);
  await go();
  assert.equal(r.sent.length, 1);
  await r.clock.advance(1);
  assert.equal(await go(), 201);
  for (const [renew, n] of [[() => r.push.add(p.sub), 4], [() => { r.push.removeAll(); r.push.add(p.sub); }, 6]]) {
    assert.equal(await go(), 429);
    renew();
    assert.equal(await go(), 201);
    assert.equal(r.sent.length, n);
  }
});

test('every message has the same length, whatever it says', async t => {
  const r = rig(t), p = phone(APPLE + 'x');
  r.push.add(p.sub);
  await r.push.test(APPLE + 'x');
  r.push.watch('a', 'p', ask(START));
  r.push.watch('b'.repeat(490), '\u0001'.repeat(300), ask(START, 'plan')); // the longest there can be: six bytes a character
  await r.clock.advance(30e3);
  assert.equal(r.sent.length, 3);
  assert.equal(new Set(r.sent.map(s => s.body.length)).size, 1, r.sent.map(s => s.body.length).join());
  assert.ok(r.sent[0].body.length <= 4096);
  assert.equal(p.read(r.sent[2].body).project.length, 100);
});

test('an address is saved without its #, so it is still one device', t => {
  const r = rig(t), p = phone(APPLE + 'x');
  for (const e of ['x', 'x#', 'x#y']) assert.equal(r.push.add({ ...p.sub, endpoint: APPLE + e }).ok, true);
  assert.deepEqual(r.saved().devices.map(d => d.endpoint), [APPLE + 'x']);
});

test('answered while a send is in flight: no second try, and the next question has its own alert', async t => {
  const open = [], r = rig(t, { reply: () => new Promise(done => open.push(done)) });
  r.push.add(phone(APPLE + 'x').sub);
  r.push.watch('a', 'p', ask(START));
  await r.clock.advance(30e3);
  assert.equal(open.length, 1);
  r.push.watch('a', 'p', null);
  r.push.watch('a', 'p', ask(r.clock.now()));
  open[0]({ status: 503 });
  await r.clock.advance(HOUR);
  assert.equal(r.sent.length, 2);
  assert.equal(r.sent[1].at, START + MIN);
});

test('a device removed while a send is in flight stays removed, and a late Retry-After does not hold it back', async t => {
  const open = [], r = rig(t, { reply: () => new Promise(done => open.push(done)) }), p = phone(APPLE + 'x');
  r.push.add(p.sub);
  const first = r.push.test(APPLE + 'x');
  await settle();
  r.push.removeAll();
  open[0]({ status: 429, headers: { 'retry-after': '600' } });
  await first;
  assert.equal(r.push.count(), 0);
  r.push.add(p.sub);
  const second = r.push.test(APPLE + 'x');
  await settle();
  assert.equal(open.length, 2);
  open[1]({ status: 201 });
  assert.deepEqual(await second, { ok: true, status: 201 });
});
