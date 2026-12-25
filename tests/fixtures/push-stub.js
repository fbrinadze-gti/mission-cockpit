'use strict';
// Loaded with -r into a test server that has an IPC channel: every alert goes to the test instead of a push service, and
// the alerts run on a clock the test moves. Required by a test: device(), a phone that can read what it is sent.
const crypto = require('crypto');
const Push = require('../../mission-cockpit/scripts/push.js');

if (process.send && process.env.PUSH_STUB) {
  const create = Push.create;
  let ahead = 0, answer = 201, q = [];
  const now = () => Date.now() + ahead;
  Push.create = o => create({ ...o, now,
    timers: { setTimeout(fn, ms) { const h = { at: now() + ms, fn }; q.push(h); return h; }, clearTimeout(h) { q = q.filter(x => x !== h); } },
    async post(url, { body }) {
      process.send({ to: url.href, body: body.toString('base64') });
      if (answer === 'hang') return new Promise(() => {});
      if (answer === 'fail') throw new Error('no network');
      return { status: answer, headers: {}, body: '' };
    } });
  process.on('message', async m => {
    if (m.answer) answer = m.answer;
    ahead += m.advance || 0;
    for (const h of q.filter(x => x.at <= now())) { q = q.filter(x => x !== h); h.fn(); }
    await new Promise(r => setTimeout(r, 50));
    process.send({ done: true });
  });
}

const hkdf = (key, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));
exports.device = (endpoint = 'https://web.push.apple.com/' + crypto.randomUUID()) => {
  const me = crypto.createECDH('prime256v1'), auth = crypto.randomBytes(16);
  me.generateKeys();
  return {
    subscription: { endpoint, expirationTime: null, keys: { p256dh: me.getPublicKey('base64url'), auth: auth.toString('base64url') } },
    read(base64) { // RFC 8291, the phone's side
      const b = Buffer.from(base64, 'base64'), salt = b.subarray(0, 16), as = b.subarray(21, 86), text = b.subarray(86, -16);
      const ikm = hkdf(me.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), me.getPublicKey(), as]), 32);
      const d = crypto.createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
      d.setAuthTag(b.subarray(-16));
      return JSON.parse(Buffer.concat([d.update(text), d.final()]).toString().replace(/\x02\0*$/, ''));
    }
  };
};
