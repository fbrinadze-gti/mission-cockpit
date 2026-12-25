'use strict';
// The Alerts panel (web/alerts.js) and what page.js does for phone alerts, on the stub page. No push service is ever called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { openPage } = require('./fixtures/dom.js');

const SEND = 'b'.repeat(64), PAGE = 'a'.repeat(64), HOST = 'box.tail1.ts.net';
const PUB = Buffer.alloc(65, 4).toString('base64url'), OTHER = Buffer.alloc(65, 5);
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1';
const settle = async p => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); p.tick(); };

// A browser that can do push. o.sub: it already has a subscription; o.permission; o.answer: what the person says when asked.
function browser(o = {}) {
  const b = { permission: 'default', answer: 'granted', asked: 0, sub: null, log: [], shown: [], on: {}, n: 0, ...o };
  const make = (endpoint, key) => ({ endpoint, options: { applicationServerKey: Uint8Array.from(key).buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: async () => { b.log.push('unsubscribe ' + endpoint); b.sub = null; return true; } });
  if (typeof b.sub === 'string') b.sub = make(b.sub, b.subKey || Buffer.from(PUB, 'base64url'));
  const reg = {
    pushManager: {
      getSubscription: async () => b.sub,
      subscribe: async opt => {
        if (b.refuse) throw new Error(b.refuse);
        assert.equal(b.sub, null, 'a browser refuses a second key while one is in use');
        assert.equal(opt.userVisibleOnly, true);
        return (b.sub = make('https://web.push.apple.com/new' + ++b.n, opt.applicationServerKey));
      }
    },
    getNotifications: async () => b.shown,
    showNotification: async (title, o) => { if (b.showFails) throw new Error('x'); b.shown.push({ title, close() {}, ...o }); }
  };
  class Notification {
    static get permission() { return b.permission; }
    static requestPermission() { b.asked++; b.log.push('asked'); b.permission = b.answer; return Promise.resolve(b.answer); }
  }
  const serviceWorker = {
    ready: o.stuck ? new Promise(() => {}) : Promise.resolve(reg),
    register: async (url, opt) => { b.log.push('register ' + url + ' ' + opt.scope); b.reg = reg; return reg; },
    getRegistration: async scope => (assert.equal(scope, '/'), b.sub || b.reg || b.shown.length ? reg : undefined),
    addEventListener: (k, fn) => { b.on[k] = fn; }, startMessages() {}
  };
  b.win = { Notification, PushManager: class {}, navigator: { userAgent: o.ua || 'Mozilla/5.0 (Windows NT 10.0)', maxTouchPoints: 0, standalone: o.standalone, serviceWorker,
    clipboard: { writeText: async t => { if (b.noCopy) throw new Error('no'); b.copied = t; } } } };
  for (const k of o.without || []) { if (k === 'serviceWorker') delete b.win.navigator[k]; else delete b.win[k]; }
  return b;
}
// The server's side of /api/push: devices by endpoint. push.<action> overrides one answer.
async function open(b, { paired = true, at = '/s/abc', cards = [], push = {}, devices = [], remoteHost = HOST, ...o } = {}) {
  const s = { devices: devices.slice(), push, locked: false, noHost: o.noHost, posts: [] };
  const api = (url, opt) => {
    const h = opt.headers || {};
    if (url === '/api/phone' && s.noHost) return [500, null];
    if (url === '/api/phone') return h['x-cockpit'] === PAGE ? [200, { remoteHost }] : [403, null];
    if (url.startsWith('/api/pair')) return [200, { code: '123456', ticket: 't', cli: '/x/cli.js', state: 'waiting' }];
    if (h['x-cockpit-send'] !== SEND || s.locked) return [403, { ok: false }];
    if (url === '/api/replies') return [200, { cards, notes: {} }];
    if (url !== '/api/push') return [404, {}];
    if (opt.method !== 'POST') return s.push.get || [200, { enabled: true, publicKey: PUB, devices: s.devices.length }];
    const { action, subscription } = JSON.parse(opt.body), e = subscription && subscription.endpoint;
    s.posts.push(action + (e ? ' ' + e : ''));
    if (s.push[action]) return s.push[action];
    if (action === 'add') s.devices.push(e);
    if (action === 'remove') s.devices = s.devices.filter(x => x !== e);
    if (action === 'removeAll') s.devices = [];
    return [200, { ok: true, devices: s.devices.length, ...(action === 'check' && { on: s.devices.includes(e), wrongKey: !!s.wrongKey }) }];
  };
  const p = openPage({ path: at, api, store: paired ? { 'cockpit-send': SEND } : {}, browser: b.win, events: [{ kind: 'session_start', cwd: '/code/acme', t: Date.now() }], ...o });
  p.server = s;
  if (p.stream) { if (at === '/') p.stream.onopen(); else p.stream.init(); }
  await settle(p);
  return p;
}
const panel = p => p.doc.querySelector('#alerts');
const seen = el => { for (let e = el; e; e = e.parentNode) if (e.hidden) return false; return true; };
const buttons = p => panel(p).querySelectorAll('button').filter(seen).map(b => b.textContent);
const button = (p, text) => panel(p).querySelectorAll('button').find(b => b.textContent === text && seen(b));
const words = p => { const out = []; (function walk(e) { if (e.hidden) return; e.nodes.forEach(n => (typeof n === 'string' ? out.push(n) : walk(n))); })(panel(p)); return out.join(' '); };
const click = async (p, text) => { const b = button(p, text); assert.ok(b, 'no button ' + text + ' in ' + buttons(p)); b.click(); await settle(p); };
const bell = async p => { p.$('notify-btn').focus(); p.$('notify-btn').click(); await settle(p); };
const phoneOn = p => buttons(p).includes('Send a test');

test('the Alerts button shows on both pages, and where Notification does not exist', async () => {
  for (const at of ['/s/abc', '/']) for (const without of [[], ['Notification']]) {
    const p = await open(browser({ without }), { at });
    assert.equal(p.$('notify-btn').hidden, false, at + ' ' + without);
    await bell(p);
    assert.match(words(p), /Phone alerts/);
  }
});

test('on a phone the Alerts tab opens the same panel, and gets the focus back', async () => {
  const p = await open(browser(), { at: '/', phone: true }), tab = p.$('alerts-tab');
  assert.equal(p.$('tabs').contains(tab), true); assert.equal(tab.hidden, false);
  tab.focus(); tab.click(); await settle(p);
  assert.match(words(p), /Phone alerts/); assert.equal(p.doc.querySelectorAll('dialog.alerts').length, 1);
  assert.equal(p.doc.body.classList.contains('clock'), false, 'it is not a page');
  panel(p).close(); await settle(p);
  assert.equal(p.doc.activeElement, tab);
  const demo = await open(browser(), { at: '/', phone: true, search: '?demo' });
  assert.equal(demo.$('alerts-tab').hidden, true, 'the demo has none');
});

test('the demo has no Alerts button and touches no worker, manifest or icon', async () => {
  for (const o of [{ health: false, key: null }, { search: '?demo' }]) {
    const b = browser(), p = await open(b, o);
    assert.equal(p.$('demo').style.display, 'flex');
    assert.equal(p.$('notify-btn').hidden, true);
    p.win.CockpitAlerts.open(); await settle(p);
    assert.equal(panel(p), null);
    assert.equal(p.doc.querySelector('link[rel="manifest"]'), null);
    assert.equal(p.doc.querySelector('link[rel="apple-touch-icon"]'), null);
    assert.deepEqual([b.log, Object.keys(b.on)], [[], []]);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'index.html'), 'utf8'), /webmanifest|apple-touch|sw\.js/);
});

test('the panel says what is sent before Turn on, and asks for permission only from that click', async () => {
  const b = browser(), p = await open(b);
  await bell(p);
  assert.match(words(p), /project's name.*question or a plan.*session's address.*Never the question's text[\s\S]*Turn on/);
  assert.match(words(p), /can see that it comes from Mission Cockpit, your device's address, the time, the size and your computer's IP address, not what it says/);
  assert.deepEqual([b.asked, b.log], [0, []]);
  button(p, 'Turn on phone alerts').focus(); await click(p, 'Turn on phone alerts');
  assert.deepEqual(b.log.slice(0, 2), ['asked', 'register /sw.js /'], 'the permission is asked inside the click');
  assert.deepEqual(p.server.devices, ['https://web.push.apple.com/new1']);
  assert.ok(phoneOn(p));
  assert.ok(!buttons(p).includes('Turn on phone alerts'));
  assert.equal(p.doc.activeElement.getAttribute('role'), 'status', 'the button it was on is gone');
  // Only with the header, never with a key in the address.
  const calls = p.calls.filter(c => c.url.startsWith('/api/push'));
  assert.ok(calls.length && calls.every(c => c.url === '/api/push' && c.headers['x-cockpit-send'] === SEND));
});

test('a second click while the first is under way does nothing', async () => {
  const b = browser(), p = await open(b);
  await bell(p);
  const t = button(p, 'Turn on phone alerts'); t.click(); t.click(); await settle(p);
  assert.equal(b.asked, 1); assert.equal(p.server.devices.length, 1);
});

test('permission denied, or the question closed, turns nothing on and says so', async () => {
  const b = browser({ answer: 'denied' }), p = await open(b);
  await bell(p); await click(p, 'Turn on phone alerts');
  assert.match(words(p), /blocks notifications/);
  assert.ok(!buttons(p).includes('Turn on phone alerts'));
  const c = browser({ answer: 'default' }), q = await open(c);
  await bell(q); await click(q, 'Turn on phone alerts');
  assert.match(words(q), /Not turned on/);
  assert.ok(buttons(q).includes('Turn on phone alerts'));
  assert.deepEqual([p.server.devices, q.server.devices, b.sub, c.sub], [[], [], null, null]);
});

test('Notification, PushManager or serviceWorker missing: words in place of the button, and nothing throws', async () => {
  for (const k of ['Notification', 'PushManager', 'serviceWorker']) {
    const p = await open(browser({ without: [k] }));
    await bell(p);
    assert.match(words(p), /This browser can't receive alerts/, k);
    assert.ok(!buttons(p).includes('Turn on phone alerts'), k);
  }
});

test('on an iPhone outside the Home Screen app the steps stand in place of the button, paired or not', async () => {
  for (const paired of [true, false]) {
    const b = browser({ ua: IPHONE, without: ['PushManager', 'Notification'] }), p = await open(b, { paired, protocol: 'https:', hostname: HOST });
    await bell(p);
    assert.match(words(p), /Add to Home Screen/);
    assert.ok(!buttons(p).some(t => /^Turn on/.test(t)), buttons(p).join());
    await click(p, 'Copy link'); // the app starts without the key
    assert.equal(b.copied, 'https://' + HOST + '/#k=' + PAGE);
    assert.equal(panel(p).querySelectorAll('svg').filter(seen).length, 0, 'a phone cannot scan its own screen');
  }
  const app = await open(browser({ ua: IPHONE, standalone: true }));
  await bell(app);
  assert.ok(buttons(app).includes('Turn on phone alerts'));
  assert.doesNotMatch(words(app), /Add to Home Screen/);
  const old = await open(browser({ ua: IPHONE, standalone: true, without: ['PushManager'] }));
  await bell(old);
  assert.match(words(old), /iOS 16\.4/);
});

test('an unpaired page starts pairing from the panel, also with nothing waiting and on All sessions', async () => {
  for (const at of ['/s/abc', '/']) {
    const p = await open(browser(), { paired: false, at });
    await bell(p);
    assert.ok(!buttons(p).includes('Turn on phone alerts'));
    await click(p, 'Turn on answering');
    assert.equal(panel(p).getAttribute('open'), null, 'the panel makes way for the code');
    assert.ok(p.calls.some(c => c.url === '/api/pair/start' && c.method === 'POST'));
    assert.equal(p.doc.activeElement.textContent, '123456');
  }
});

test('a page without a key says to paste the link first', async () => {
  const p = await open(browser(), { key: null, paired: false });
  assert.equal(p.$('notify-btn').hidden, false);
  await bell(p);
  assert.match(words(p), /no key/);
  assert.ok(!buttons(p).some(t => /^(Turn on (phone|answering)|Copy link)/.test(t)), buttons(p).join());
});

test('a sending key the server no longer takes leads back to pairing', async () => {
  const p = await open(browser());
  p.server.locked = true;
  await bell(p);
  assert.ok(buttons(p).includes('Turn on answering'));
  assert.equal(p.store['cockpit-send'], undefined);
});

test('a subscription the server refuses is taken back, and its words are shown as text', async () => {
  const bad = 'Alerts could not be turned on: <img src=x onerror=alert(1)>.';
  const b = browser(), p = await open(b, { push: { add: [400, { ok: false, error: bad, devices: 0 }] } });
  await bell(p); await click(p, 'Turn on phone alerts');
  assert.equal(b.sub, null);
  assert.ok(words(p).includes(bad));
  assert.equal(panel(p).querySelector('img'), null);
  assert.ok(buttons(p).includes('Turn on phone alerts'));
  const c = browser({ refuse: '<b>push service error</b>' }), q = await open(c);
  await bell(q); await click(q, 'Turn on phone alerts');
  assert.ok(words(q).includes('<b>push service error</b>'));
  assert.equal(panel(q).querySelector('b'), null);
  assert.deepEqual(q.server.devices, []);
});

test('Send a test says what happened, both ways', async () => {
  const mine = 'https://web.push.apple.com/mine', p = await open(browser({ permission: 'granted', sub: mine }), { devices: [mine] });
  await bell(p); await click(p, 'Send a test');
  assert.ok(p.server.posts.includes('test ' + mine));
  assert.match(words(p), /Test sent/);
  p.server.push.test = [502, { ok: false, error: 'The push service refused the test (400). Try again later.', devices: 1 }];
  await click(p, 'Send a test');
  assert.match(words(p), /refused the test \(400\)/);
  assert.doesNotMatch(words(p), /Test sent/);
});

test('two devices: Remove this device leaves the other; Remove all needs a second click and leaves none', async () => {
  const mine = 'https://web.push.apple.com/mine', other = 'https://fcm.googleapis.com/fcm/send/other';
  const b = browser({ permission: 'granted', sub: mine }), p = await open(b, { devices: [mine, other] });
  await bell(p);
  assert.match(words(p), /2 devices/);
  await click(p, 'Remove this device');
  assert.deepEqual([p.server.devices, b.sub], [[other], null]);
  assert.match(words(p), /1 other device/);
  await click(p, 'Turn on phone alerts');
  assert.equal(p.server.devices.length, 2);
  await click(p, 'Remove all');
  assert.equal(p.server.devices.length, 2, 'asked first');
  await click(p, 'Yes, remove all 2');
  assert.deepEqual([p.server.devices, b.sub], [[], null]);
  assert.ok(!buttons(p).includes('Remove all'));
});

test('a device that could not be removed stays on, and the panel says so', async () => {
  const mine = 'https://web.push.apple.com/mine', b = browser({ permission: 'granted', sub: mine });
  const p = await open(b, { devices: [mine], push: { remove: [500, { ok: false, error: 'Nothing was changed.' }] } });
  await bell(p); await click(p, 'Remove this device');
  assert.ok(b.sub && phoneOn(p));
  assert.match(words(p), /Nothing was changed/);
});

test('a key that no longer fits, or a device the cockpit dropped, asks to turn alerts on again', async () => {
  const mine = 'https://updates.push.services.mozilla.com/wpush/v2/mine';
  const cases = { 'the server says wrongKey': [{}, true, [mine]], 'the browser holds another key': [{ subKey: OTHER }, false, [mine]], 'removed from another device': [{}, false, []] };
  for (const [what, [o, wrongKey, devices]] of Object.entries(cases)) {
    const b = browser({ permission: 'granted', sub: mine, ...o }), p = await open(b, { devices });
    p.server.wrongKey = wrongKey;
    await bell(p);
    assert.match(words(p), /[Tt]urn alerts on again/, what);
    assert.ok(!phoneOn(p), what);
    p.server.wrongKey = false;
    await click(p, 'Turn on again');
    assert.ok(b.log.includes('unsubscribe ' + mine), what);
    assert.deepEqual(p.server.devices, ['https://web.push.apple.com/new1'], what + ': the old address is gone');
    assert.ok(phoneOn(p), what);
  }
});

test('the phone link: a QR code and Copy link, and never the key as text', async () => {
  const b = browser(), p = await open(b);
  await bell(p);
  const svg = panel(p).querySelector('svg');
  assert.ok(svg && seen(svg));
  const link = 'https://' + HOST + '/#k=' + PAGE, m = require('../mission-cockpit/web/qr.js').matrix(link);
  assert.equal((svg.querySelector('path').getAttribute('d').match(/M/g) || []).length, m.flat().filter(Boolean).length);
  assert.equal(svg.getAttribute('viewBox'), `0 0 ${m.length + 8} ${m.length + 8}`, 'four light modules all round');
  await click(p, 'Copy link');
  assert.equal(b.copied, link);
  b.noCopy = true; await click(p, 'Copy link');
  assert.match(words(p), /could not be copied/i);
  for (const k of [PAGE, SEND]) assert.ok(!panel(p).outerHTML.includes(k), 'no key in the panel');
});

test('no remote address set: how to get one, and no code', async () => {
  const p = await open(browser(), { remoteHost: '' });
  await bell(p);
  assert.match(words(p), /Tailscale/); assert.match(words(p), /\/cockpit phone/);
  assert.ok(!buttons(p).includes('Copy link'));
  assert.equal(panel(p).querySelectorAll('svg').filter(seen).length, 0);
});

test('"push": false hides the phone part and leaves the desktop one', async () => {
  const p = await open(browser(), { push: { get: [200, { enabled: false, publicKey: '', devices: 0 }] } });
  await bell(p);
  assert.doesNotMatch(words(p), /Phone alerts|Set up your phone/);
  assert.ok(buttons(p).includes('Turn on'));
});

test('a cockpit that does not answer is said, with a way to try again', async () => {
  const p = await open(browser(), { push: { get: [500, { ok: false, error: 'The list of devices could not be read.' }] } });
  await bell(p);
  assert.match(words(p), /could not be read/);
  delete p.server.push.get;
  await click(p, 'Try again');
  assert.ok(buttons(p).includes('Turn on phone alerts'));
});

test('desktop notifications: on and off from the same panel, asked for only by the click', async () => {
  const b = browser(), p = await open(b);
  await bell(p);
  assert.equal(b.asked, 0);
  await click(p, 'Turn on');
  assert.deepEqual([b.asked, p.store['cockpit-notify']], [1, '1']);
  await click(p, 'Turn off');
  assert.equal(p.store['cockpit-notify'], '0');
  const no = browser({ answer: 'denied' }), q = await open(no);
  await bell(q); await click(q, 'Turn on');
  assert.notEqual(q.store['cockpit-notify'], '1');
  assert.ok(!buttons(q).includes('Turn on'));
});

test('the panel takes the focus and gives it back', async () => {
  const p = await open(browser());
  await bell(p);
  assert.ok(panel(p).contains(p.doc.activeElement));
  await click(p, 'Close');
  assert.equal(p.doc.activeElement, p.$('notify-btn'));
});

test('a tapped alert goes there through visit: an unsent answer still asks first', async () => {
  const b = browser(), p = await open(b);
  b.on.message({ data: { type: 'open', url: '/s/other' } }); await settle(p);
  assert.equal(p.win.location.pathname, '/s/other');
  p.win.CockpitReply.hasDraft = () => true;
  b.on.message({ data: { type: 'open', url: '/s/third' } }); await settle(p);
  assert.equal(p.win.location.pathname, '/s/other');
  assert.match(p.$('notice').innerHTML, /have not sent/);
});

test('a message that is not one of our own addresses moves nothing', async () => {
  const b = browser(), p = await open(b), n = p.streams.length;
  for (const data of [null, 'x', {}, { type: 'open' }, { type: 'go', url: '/' }, ...['https://evil.example/s/a', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/api/push', '/s/a/b', '/s/a\\b', 5].map(url => ({ type: 'open', url }))]) b.on.message({ data });
  await settle(p);
  assert.deepEqual([p.win.location.pathname, p.streams.length], ['/s/abc', n]);
});

test('opening the page, and coming back to it, clears the alerts on screen', async () => {
  let closed = 0;
  const n = () => ({ close: () => closed++ });
  const b = browser({ shown: [n(), n()] }), p = await open(b);
  assert.equal(closed, 2);
  const seenNow = async hidden => { p.doc.hidden = hidden; p.doc.on.visibilitychange.forEach(fn => fn()); await settle(p); };
  await seenNow(true); assert.equal(closed, 2);
  await seenNow(false); assert.equal(closed, 4);
});

test('a tapped alert closes an open panel first, so the question about an unsent answer is in view and has the focus', async () => {
  const b = browser(), p = await open(b);
  p.win.CockpitReply.hasDraft = () => true;
  await bell(p);
  // A browser says "close" a moment after close(), and gives the focus back at once.
  const d = panel(p); let said = 0;
  d.addEventListener('close', () => said++);
  d.close = () => { delete d.attrs.open; p.$('notify-btn').focus(); setImmediate(() => d.emit('close')); };
  b.on.message({ data: { type: 'open', url: '/s/other' } }); await settle(p);
  assert.deepEqual([d.hasAttribute('open'), said], [false, 1]);
  assert.match(p.$('notice').innerHTML, /have not sent/);
  assert.equal(p.doc.activeElement.id, 'leave-no');
  assert.equal(p.win.location.pathname, '/s/abc');
});

// A question card in a session, as the server lists it.
const card = sid => ({ id: 'q-' + sid, sid, agent: null, tool: 'AskUserQuestion', t: Date.now(), questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'yes' }, { label: 'no' }] }] });
const listed = sid => ({ id: sid, label: sid, project: 'acme', last: Date.now(), waiting: { t: Date.now(), text: 'Claude asked you a question', agent: null }, view: { state: 'question', line: 'Claude asks', since: Date.now(), holds: 0, start: Date.now(), finish: null } });

test('a tapped alert closes the sheet a question is open in, and keeps what is typed there', async () => {
  const b = browser(), p = await open(b, { at: '/', phone: true, cards: [card('one'), card('two')] });
  p.stream.emit('sessions', [listed('one'), listed('two')]); await settle(p);
  p.doc.querySelectorAll('.ses-ask')[0].click(); await settle(p);
  assert.ok(p.win.CockpitMotion.sheetOpen());
  const at = p.$('reply-slot').parentNode.className; assert.equal(at, 'sheet');
  const has = p.win.CockpitReply.hasDraft; p.win.CockpitReply.hasDraft = () => true;
  b.on.message({ data: { type: 'open', url: '/s/two' } }); await settle(p);
  assert.equal(p.win.CockpitMotion.sheetOpen(), false, 'the question about it would lie inert behind the sheet');
  assert.match(p.$('notice').innerHTML, /have not sent/); assert.equal(p.$('notice').hasAttribute('inert'), false);
  assert.equal(p.win.location.pathname, '/'); p.$('leave-no').click(); p.win.CockpitReply.hasDraft = has;
  b.on.message({ data: { type: 'open', url: '/s/two' } }); await settle(p);
  assert.equal(p.win.location.pathname, '/s/two');
  assert.equal(p.$('reply-slot').parentNode, p.$('slot-home'), 'the card is back on the page');
});

test('a tapped alert arms the card it opens or uncovers: a press already on its way does not answer', async () => {
  const b = browser(), p = await open(b, { cards: [card('abc')] });
  const main = () => p.$('reply-slot').querySelector('.rp-card').querySelector('[aria-disabled="true"]');
  p.advance(5000); await settle(p); assert.equal(main(), null, 'ready');
  b.on.message({ data: { type: 'open', url: '/s/abc' } }); await settle(p);
  assert.ok(main(), 'it waits again, though the page did not change');
  p.advance(5000); await settle(p); assert.equal(main(), null);
});

test('an alert tapped while the page is still connecting opens once it has, and its card waits for a new press', async () => {
  const b = browser(), p = await open(b, { health: false, cards: [card('other')] }), n = p.streams.length;
  for (const url of ['/s/other', '//evil.example', '/api/push']) b.on.message({ data: { type: 'open', url } });
  await settle(p); assert.equal(p.streams.length, n, 'not connected yet');
  p.up(); p.advance(5000); await settle(p);
  assert.equal(p.win.location.pathname, '/s/other');
  assert.match(p.stream.url, /^\/api\/s\/other\/stream/);
  p.stream.init(); await settle(p);
  assert.ok(p.$('reply-slot').querySelector('.rp-card').querySelector('[aria-disabled="true"]'));
});

test('a worker that never gets ready: said after 10 seconds, with a way to try again', async () => {
  const b = browser({ stuck: true }), p = await open(b);
  await bell(p); await click(p, 'Turn on phone alerts');
  p.advance(9000); await settle(p);
  assert.ok(!buttons(p).includes('Try again'));
  p.advance(1500); await settle(p);
  assert.match(words(p), /not ready in time/);
  b.win.navigator.serviceWorker.ready = Promise.resolve(b.reg);
  await click(p, 'Try again');
  assert.ok(phoneOn(p)); assert.equal(p.server.devices.length, 1);
});

test('on an iPhone, no link from the cockpit offers Try again and names no button that is not there', async () => {
  const p = await open(browser({ ua: IPHONE, without: ['PushManager'] }), { noHost: true });
  await bell(p);
  assert.doesNotMatch(words(p), /Tap Copy link/);
  assert.ok(!buttons(p).includes('Copy link'));
  p.server.noHost = false;
  await click(p, 'Try again');
  assert.match(words(p), /Tap Copy link/);
  assert.ok(buttons(p).includes('Copy link'));
});

// The page's own notifications. A page signed up for phone alerts, or not, with an event arriving while nobody looks at it.
const MINE = 'https://web.push.apple.com/mine', ASKED = 'Claude asked you a question', PLAN = 'Claude wants you to review a plan', PERM = 'Claude needs your permission to use Bash';
async function told(text, { change = () => {}, hidden = true, sub = MINE, ...o } = {}) {
  const b = browser({ permission: 'granted', sub }), own = [];
  const N = b.win.Notification;
  b.win.Notification = class { constructor(title, x) { own.push(title + ': ' + x.body); } static get permission() { return N.permission; } };
  change(b);
  const p = await open(b, { devices: [MINE], store: { 'cockpit-key': PAGE, 'cockpit-send': SEND, 'cockpit-notify': '1' }, ...o });
  p.doc.hidden = hidden; p.doc.hasFocus = () => false;
  p.stream.emit('ev', { kind: 'waiting', text, t: Date.now() }); await settle(p);
  return { p, b, own, shown: b.shown };
}

test('a question or a plan is always told by the page, with the tag and address its phone alert uses', async () => {
  // What the worker shows for the alert the server sends about this session.
  let push; const on = {};
  const self = { location: new URL('https://' + HOST + '/sw.js'), addEventListener: (k, fn) => { on[k] = fn; }, registration: { showNotification: async (title, x) => { push = { title, ...x }; } }, clients: {} };
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'sw.js'), 'utf8'), { self, URL });
  on.push({ data: { json: () => ({ title: 'Claude needs you', kind: 'question', url: '/s/' + encodeURIComponent('abc') }) }, waitUntil() {} });
  for (const text of [ASKED, PLAN]) for (const hidden of [true, false]) {
    const r = await told(text, { hidden });
    assert.deepEqual(r.own, []);
    assert.equal(r.shown.length, 1, text);
    const { title, body, tag, data, renotify } = r.shown[0];
    assert.deepEqual([title, body], ['Claude needs you', text]);
    assert.deepEqual([tag, data, renotify], [push.tag, push.data, push.renotify], 'so the phone alert takes its place');
  }
});

test('a question that shows again from under a newer one that was dismissed is not told again', async () => {
  const b = browser({ permission: 'granted', sub: MINE }), t = Date.now() - 60e3;
  const p = await open(b, { devices: [MINE], store: { 'cockpit-key': PAGE, 'cockpit-send': SEND, 'cockpit-notify': '1' }, events: [{ kind: 'session_start', cwd: '/code/acme', t }, { kind: 'agent_launch', type: 'Explore', desc: 'look', bg: true, t: t + 1 }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'Explore', t: t + 2 },
    { kind: 'waiting', agent: 'a1', text: 'Claude asked you a question', t: t + 3 }, { kind: 'waiting', agent: null, text: 'Claude wants you to review a plan', t: t + 4 }] });
  p.doc.hidden = true; p.doc.hasFocus = () => false;
  p.stream.emit('ev', { kind: 'plan', version: 1, decision: 'sentback', t: t + 5 }); await settle(p);
  p.stream.emit('ev', { kind: 'tool', name: 'Read', id: 'z', t: t + 6 }); await settle(p);
  assert.deepEqual(b.shown, []);
});

test('whatever is wrong with the push, the page still tells', async () => {
  const wrong = { 'no network': [502, { ok: false }], refused: [400, { ok: false }], 'key refused': [403, { ok: false }], 'server error': [500, { ok: false }] };
  for (const [what, answer] of Object.entries(wrong)) {
    const r = await told(ASKED, { push: { get: answer, check: answer, test: answer } });
    assert.equal(r.shown.length + r.own.length, 1, what);
  }
  const none = await told(ASKED, { devices: [] });
  assert.equal(none.shown.length + none.own.length, 1);
});

test('the page shows it itself when the worker cannot', async () => {
  const sw = b => b.win.navigator.serviceWorker, one = ['Claude needs you: ' + ASKED];
  const cases = {
    'no worker in this browser': b => { delete b.win.navigator.serviceWorker; },
    'no registration': b => { sw(b).getRegistration = async () => undefined; },
    'the registration is refused': b => { sw(b).getRegistration = async () => { throw new Error('x'); }; },
    'showNotification fails': b => { b.showFails = true; }
  };
  for (const [what, change] of Object.entries(cases)) {
    const r = await told(ASKED, { change });
    assert.deepEqual([r.own, r.shown], [one, []], what);
  }
});

test('a registration that does not answer: after 2 seconds the page shows it itself, and a late answer adds no second', async () => {
  let answer; const reg = {}, late = [];
  reg.showNotification = async () => { late.push(1); }; reg.getNotifications = async () => [];
  const r = await told(ASKED, { change: b => { b.win.navigator.serviceWorker.getRegistration = () => new Promise(done => { answer = done; }); } });
  assert.deepEqual(r.own, []);
  r.p.advance(1900); await settle(r.p); assert.deepEqual(r.own, []);
  r.p.advance(200); await settle(r.p); assert.deepEqual(r.own, ['Claude needs you: ' + ASKED]);
  answer(reg); await settle(r.p); assert.deepEqual([r.own.length, late], [1, []]);
});

test('every other desktop notification stays the page\'s own', async () => {
  const r = await told(PERM);
  assert.deepEqual([r.own, r.shown], [['Claude needs you: ' + PERM], []]);
});

test('clearing removes nothing the page has shown since it began', async () => {
  const r = await told(PERM), sw = r.b.win.navigator.serviceWorker, closed = [];
  const old = { tag: '/s/old', close: () => closed.push('old') };
  r.b.shown.push(old);
  const real = sw.getRegistration, visible = h => { r.p.doc.hidden = h; r.p.doc.on.visibilitychange.forEach(fn => fn()); };
  let go; const wait = new Promise(done => { go = done; });
  sw.getRegistration = async s => { sw.getRegistration = real; await wait; return real(s); };
  visible(false); // starts clearing, and the browser takes its time
  r.p.stream.emit('ev', { kind: 'waiting', text: ASKED, t: Date.now() + 5000 }); await settle(r.p); // in view, another window has the focus
  const mine = r.b.shown.find(n => n.tag === '/s/abc'); mine.close = () => closed.push('mine');
  go(); await settle(r.p);
  assert.deepEqual(closed, ['old']);
  visible(true); visible(false); await settle(r.p);
  assert.ok(closed.includes('mine'), 'the next look does clear it');
});

test('the panel says what an open page does, and only while both are on', async () => {
  const p = await open(browser({ permission: 'granted', sub: MINE }), { devices: [MINE], store: { 'cockpit-key': PAGE, 'cockpit-send': SEND, 'cockpit-notify': '1' } });
  await bell(p);
  assert.match(words(p), /A page open on that session also tells you, at once, when you are looking at something else\./);
  await click(p, 'Turn off');
  assert.doesNotMatch(words(p), /A page open on that session also tells you/);
});

test('a tap on the session already shown leaves a Share or Save recap dialog alone, and closes the panel', async () => {
  const b = browser(), p = await open(b), tap = async url => { b.on.message({ data: { type: 'open', url } }); await settle(p); };
  const d = p.doc.createElement('dialog'); d.className = 'share'; p.doc.body.appendChild(d); d.showModal();
  await tap('/s/abc'); assert.ok(d.hasAttribute('open'));
  await bell(p); await tap('/s/abc');
  assert.deepEqual([d.hasAttribute('open'), panel(p).hasAttribute('open')], [true, false]);
  await tap('/s/other'); assert.ok(!d.hasAttribute('open'));
});
