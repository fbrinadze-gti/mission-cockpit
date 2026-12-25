'use strict';
// web/index.html and web/page.js as text: the design pass's colour, size, focus and motion rules (v1.6.0 D1-D6, D16, R2).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..', 'mission-cockpit', 'web');
const html = ['index.html', 'page.js'].map(f => fs.readFileSync(path.join(WEB, f), 'utf8')).join('\n'); // markup and its script
// The Flight Plan renderer moved to gantt.js in v1.7.0; its colours and sizes are part of the page.
const gantt = fs.readFileSync(path.join(WEB, 'gantt.js'), 'utf8');
const page = html + '\n' + gantt;
const css = (/<style>([\s\S]*?)<\/style>/.exec(html) || [])[1];

function tokens(block) {
  const out = {};
  for (const m of block.matchAll(/--([a-z0-9]+):(#[0-9a-f]{3,8})/gi)) out[m[1]] = m[2].toLowerCase();
  return out;
}
const dark = tokens(/:root\{([^}]*)\}/.exec(css)[1]);
const light = tokens(/\[data-theme=light\]\{([^}]*)\}/.exec(css)[1]);
const LIGHT = {};
for (const m of /var LIGHT = \{([^}]*)\}/.exec(gantt)[1].matchAll(/'(#[0-9a-f]+)':\s*'(#[0-9a-f]+)'/gi)) LIGHT[m[1].toLowerCase()] = m[2].toLowerCase();

function lum(hex) {
  let h = hex.slice(1); if (h.length === 3) h = h.replace(/./g, c => c + c);
  const [r, g, b] = [0, 2, 4].map(i => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

const TEXT = ['ink', 'dim', 'hi', 'green', 'amber', 'red', 'cyan', 'violet'];
const BACK = ['bg', 'panel', 'panel2'];
// Colours the script writes as text in SVG: the dark text tokens plus row labels and agent colours.
const script = html.slice(html.indexOf('<script')) + gantt;
const SVG_TEXT = TEXT.map(k => dark[k]).filter(h => script.includes(h)).concat(['#e6edf3', '#8fa0b0', '#ff6bd6', '#b6f35a', '#ffa94d', '#5eead4', '#f87171', '#facc15']);

test('text tokens reach 4.5:1 in both themes', () => {
  const bad = [];
  for (const [name, th] of [['dark', dark], ['light', light]]) {
    for (const t of TEXT) for (const b of BACK) { const r = ratio(th[t], th[b]); if (r < 4.5) bad.push(`${name} --${t} on --${b}: ${r.toFixed(2)}`); }
  }
  for (const src of SVG_TEXT) {
    const to = LIGHT[src]; if (!to) { bad.push('no light mapping for ' + src); continue; }
    for (const b of BACK) { const r = ratio(to, light[b]); if (r < 4.5) bad.push(`light map ${src}->${to} on --${b}: ${r.toFixed(2)}`); }
  }
  assert.deepEqual(bad, []);
});
test('text on a row or lane that is pointed at reaches 4.5:1 in both themes', () => {
  for (const th of [dark, light]) {
    const [f, p] = [th.hover, th.panel].map(h => h.slice(1).match(/../g).map(x => parseInt(x, 16)));
    const back = '#' + p.map((v, i) => Math.round(v + (f[i] - v) * f[3] / 255).toString(16).padStart(2, '0')).join('');
    for (const t of ['ink', 'dim', 'amber', 'red', 'cyan', 'green']) assert.ok(ratio(th[t], back) >= 4.5, `--${t} on ${back}: ${ratio(th[t], back).toFixed(2)}`);
  }
  assert.match(html, /\.clk:hover\{background-color:var\(--hover\)\}/);
});
test('the edge of a choice and of a text field reaches 3:1 in both themes', () => {
  for (const th of [dark, light]) for (const b of ['panel', 'panel2', 'fill', 'sel']) assert.ok(ratio(th.edge, th[b]) >= 3, `--edge on --${b}: ${ratio(th.edge, th[b]).toFixed(2)}`);
  const reply = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'reply.css'), 'utf8');
  assert.match(reply, /border:2px solid var\(--edge\)/); assert.match(reply, /\.rp-text\{[^}]*box-shadow:inset 0 0 0 1px var\(--edge\)/);
});
test('text on the needs-you row reaches 4.5:1 in both themes', () => {
  for (const th of [dark, light]) for (const t of ['ink', 'dim', 'hi', 'tx', 'amber', 'red', 'green']) assert.ok(ratio(th[t], th.warnbg) >= 4.5, `--${t}: ${ratio(th[t], th.warnbg).toFixed(2)}`);
});
test('light amber is #a35a00', () => {
  assert.equal(light.amber, '#a35a00');
  assert.equal(LIGHT['#ffb347'], '#a35a00');
});
test('no font-size below 11px', () => {
  const small = [...page.matchAll(/font-size(?::\s*|=")(\d+(?:\.\d+)?)(?:px|")/g)].map(m => +m[1]).filter(n => n < 11);
  assert.deepEqual(small, []);
});
test('no text in --faint', () => {
  assert.deepEqual(page.match(/[^-]color:\s*var\(--faint\)/g) || [], []);
  assert.deepEqual(page.match(/<text[^>]*fill="#46525e"/g) || [], []);
});
test('reduced motion stops the WAITING blink and the lamp pulse', () => {
  const rm = /@media \(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/.exec(css)[1];
  assert.match(rm, /\.pulse/);
  assert.match(rm, /animation:none/);
});
test('focus-visible ring', () => {
  assert.match(css, /:focus-visible\{outline:3px solid var\(--cyan\);outline-offset:2px\}/);
});
test('a focused chart row has one ring, and what nothing uses is gone', () => {
  assert.match(css, /\.row:focus-visible\{outline:none\}/);
  assert.doesNotMatch(html, /--onaccent|#status\.waiting|class="kpi [gc]"/);
});
test('no sun or moon characters; the theme button carries an svg and a label', () => {
  assert.equal(/[\u2600\u263e]/.test(html), false);
  assert.match(html, /aria-label="Switch to (light|dark) theme"/);
});
test('no remote URLs but the GitHub link', () => {
  const urls = (page.match(/https?:\/\/[^\s"'<>)]+/g) || []).filter(u => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual([...new Set(urls)], ['https://github.com/fbrinadze-gti/mission-cockpit']);
});

test('gantt.js builds no href, on* or style from data', () => {
  assert.deepEqual(gantt.match(/\b(href|xlink:href|style)=|\son[a-z]+=/g) || [], []);
  assert.equal(/document|window\.|innerHTML/.test(gantt.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), false);
});

// v1.7.0: at 1501-1510 px the header's fixed cells plus the session picker were wider than the
// window and COPY SUMMARY overflowed. The header now wraps whenever it runs out of room, at any width.
test('the header wraps instead of overflowing at any width', () => {
  assert.match(css, /#top\{[^}]*flex-wrap:wrap/, 'the base #top rule wraps');
  assert.match(css, /\.ses-name,\.ses-line\{[^}]*text-overflow:ellipsis/, 'a long session name cannot widen the list');
  assert.match(css, /#top #picker-cell\{[^}]*margin-left:auto/, 'a wrapped picker row sits on the right');
});
test('on a phone the picker row wraps its buttons instead of running off the screen', () => {
  const narrow = /@media \(max-width:720px\)\{([\s\S]*?)\n\}/.exec(css)[1];
  assert.match(narrow, /#top #picker-cell\{[^}]*flex-wrap:wrap/);
  assert.doesNotMatch(narrow, /#top #picker-cell\{[^}]*flex:none/);
});

/* ---------- the Desk (v1.14.0) ---------- */
const at = (q, sel) => { const m = [...css.matchAll(new RegExp('@media \\(' + q + '\\)\\{([\\s\\S]*?)\\n\\}', 'g'))].map(x => x[1]).join('\n'); return sel ? (m.match(new RegExp('(?:^|[\\s}])' + sel.replace(/[.#]/g, '\\$&') + '\\{([^}]*)\\}')) || [])[1] || '' : m; };
test('from 1050 px the session list stands left at 320 px, the session beside it', () => {
  assert.match(at('min-width:1050px', '.listed #desk'), /grid-template-columns:320px minmax\(0,1fr\)/);
  assert.match(at('min-width:1050px'), /#tabs[^{]*\{display:none/);
});
test('below 1050 px one page shows at a time, with the tab bar: Sessions and Clock', () => {
  assert.match(at('max-width:1049px', '#sessions'), /position:fixed;inset:0/);
  assert.match(at('max-width:1049px'), /\.listed\.hangar #tabs\{display:grid\}/);
  assert.match(at('max-width:1049px'), /:root\{--ctl:44px/, 'controls are 44 px');
  assert.deepEqual([...html.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]), ['sessions', 'clock']);
});
test('three choices sit side by side and four stack', () => {
  const reply = fs.readFileSync(path.join(WEB, 'reply.css'), 'utf8');
  assert.match(reply, /@media \(min-width:721px\)\{\.rp-side\{grid-auto-flow:column/);
  assert.match(fs.readFileSync(path.join(WEB, 'reply.js'), 'utf8'), /q\.options\.length < 4 \? ' rp-side'/);
});
test('Launch is gone', () => { assert.doesNotMatch(html, /Launch\b|liftoff|powerup|#launch/); });
test('what a finger drags sideways leaves up and down to the browser', () => {
  assert.match(at('max-width:1049px', '#page'), /touch-action:pan-y/); assert.match(at('max-width:1049px', '.ses-face'), /touch-action:pan-y/);
});
test('motion.js loads before the page; Reduce Motion stops every transition', () => {
  assert.ok(html.indexOf('src="motion.js"') > 0 && html.indexOf('src="motion.js"') < html.indexOf('src="page.js"'));
  assert.match(css, /prefers-reduced-motion:reduce\)\{[\s\S]*?transition:none!important/);
});

test('cockpit and board style their scrollbars with the theme variables (#43)', () => {
  const board = fs.readFileSync(path.join(WEB, 'board.css'), 'utf8');
  for (const [name, text] of [['index.html', css], ['board.css', board]]) {
    assert.match(text, /scrollbar-color:/, name);
    assert.match(text, /::-webkit-scrollbar-thumb/, name);
  }
});

// ---- the key for the read routes (#50) ----
function keyPage(hash, stored) {
  const src = (/\/\* page-key:start \*\/([\s\S]*?)\/\* page-key:end \*\//.exec(html) || [])[1];
  assert.ok(src, 'page-key block');
  const store = stored === undefined ? {} : { 'cockpit-key': stored }, urls = [];
  const ctx = {
    location: { hash, pathname: '/s/abc', search: '?x=1' },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    history: { replaceState: (s, t, u) => urls.push(u) }
  };
  require('vm').createContext(ctx); require('vm').runInContext(src, ctx);
  return { key: ctx.pageKey(), store, urls };
}
const K1 = 'a'.repeat(64), K2 = 'b'.repeat(64);

test('the page takes its key from #k=, saves it and drops the fragment (#50)', () => {
  const r = keyPage('#k=' + K1, K2);
  assert.equal(r.key, K1);
  assert.equal(r.store['cockpit-key'], K1);
  assert.deepEqual(r.urls, ['/s/abc?x=1']);
});

test('without #k= the page uses the saved key, and only a 64-hex one (#50)', () => {
  assert.deepEqual([keyPage('', K2).key, keyPage('', K2).urls.length], [K2, 0]);
  assert.equal(keyPage('').key, null);
  assert.equal(keyPage('', 'nope').key, null);
  const bad = keyPage('#k=abc');
  assert.deepEqual([bad.key, bad.store['cockpit-key'], bad.urls.length], [null, undefined, 0]);
});

test('the page sends the key on every read and shows the notice without one (#50)', () => {
  assert.match(html, /new EventSource\('\/api\/s\/' \+ encodeURIComponent\(id\) \+ '\/stream\?k=' \+ key\)/);
  assert.match(html, /new EventSource\('\/api\/stream\?k=' \+ key\)/);
  assert.equal((html.match(/fetch\('\/api\/sessions\?k=' \+ key\)/g) || []).length, (html.match(/fetch\('\/api\/sessions/g) || []).length);
  assert.ok(html.includes('This tab has no key for the cockpit. Open it from Claude Code with /cockpit.'));
  // ?demo and file: return before any of this; the Pages demo falls back when /api/health is missing.
  assert.match(html, /\|\| !\/\^https\?:\$\/\.test\(location\.protocol\)\) return startDemo\(\);\r?\n  key = pageKey\(\);/, 'demo path first');
});

test('the tab icon is a link with an id and gets a status dot (#62)', () => {
  assert.match(html, /<link rel="icon" id="favicon"|<link id="favicon" rel="icon"/);
  for (const c of ['#ffb347', '#3ee08f']) assert.ok(html.includes(c), c);
  assert.match(html, /function setFavicon\(/);
  assert.ok(html.includes('Core.iconState(st)'));
});

test('#72: the page has no budget box, form, title or icon state', () => {
  assert.doesNotMatch(html, /k-budget|budget-edit|\/budget'|Budget ·|renderBudget/);
  assert.doesNotMatch(html, /ICON_DOT = \{[^}]*over/);
  assert.doesNotMatch(gantt, /'budget'/);
});

test('the usage KPI names unpriced models through the title property, not innerHTML (#66)', () => {
  assert.match(html, /\$\('k-usage'\)\.title = [^;]*No price for/);
  assert.doesNotMatch(html, /innerHTML[^;\n]*No price for/);
  assert.match(html, /tok · cost \?/);
});

test('an empty Flight Plan explains what will appear, outside demo and replay (#71)', () => {
  assert.ok(html.includes('No tasks yet'));
  for (const p of ['Tasks appear here as Claude files them', 'The story, agents and numbers fill in as it works', 'opens by itself when the first task is filed', 'Try /cockpit demo to see a full mission.']) assert.ok(html.includes(p), p);
  assert.match(html, /demo \? '<div class="empty"><b>No tasks yet<\/b>Waiting for Claude/);
});

test('desktop notifications are opt-in and guarded; permission is asked only by the Alerts panel (#60)', () => {
  const alerts = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'alerts.js'), 'utf8');
  assert.match(html, /id="notify-btn"[^>]*>.*?<span>Alerts</);
  assert.match(html, /cockpit-notify/);
  assert.match(html, /Core\.alertsFor\(/);
  assert.equal((html.match(/new Notification\(/g) || []).length, 1);
  assert.equal((html.match(/requestPermission\(/g) || []).length, 0);
  assert.ok(/typeof Notification/.test(html.slice(html.indexOf('function notifyNew'), html.indexOf('new Notification('))), 'new Notification( sits behind a typeof guard');
  // Both calls sit in a function that only a button's click runs; alerts.test.js checks it by clicking.
  assert.equal((alerts.match(/requestPermission\(/g) || []).length, 2);
  for (const fn of ['desktop', 'turnOn']) assert.match(new RegExp('function ' + fn + '\\(\\) \\{[\\s\\S]*?\\n  \\}').exec(alerts)[0], /requestPermission\(/);
  assert.match(alerts, /blocked by the browser/);
  assert.match(html, /document\.hidden \|\| !document\.hasFocus\(\)/);
});

test('review: notifications go out as events arrive, not only from the paused render loop (#60)', () => {
  const feed = /function feed\(ev\) \{[^\n]*\}/.exec(html);
  assert.ok(feed && /notifyNew\(\)/.test(feed[0]), 'feed() calls notifyNew(): requestAnimationFrame stops in a background tab');
});

test('review: the first-run panel says when the page opens for each open mode (#71)', () => {
  assert.ok(html.includes('opens by itself when the first task is filed'));
  assert.ok(html.includes('opens by itself when a session starts'));
  assert.ok(html.includes('Open it any time with /cockpit'));
  assert.match(html, /openMode === 'session'/);
});

test('since-you-left strip: visibilitychange, 60 s threshold, textContent, not in demo', () => {
  assert.match(html, /addEventListener\('visibilitychange'/);
  assert.match(html, /Core\.since\(st, hiddenAt\)/);
  assert.match(html, />=\s*60e3/);
  assert.match(html, /Since you left/);
  const fn = /function showSince[\s\S]*?\n\}/.exec(html);
  assert.ok(fn, 'showSince exists');
  assert.match(fn[0], /textContent/);
  assert.doesNotMatch(fn[0], /innerHTML/);
  assert.match(fn[0], /demo/);
});

test('the pinned task card offers Copy recovery prompt, only when there is a prompt, via copyText', () => {
  const tip = html.slice(html.indexOf('function taskTip('), html.indexOf('var pinned = null;'));
  assert.match(tip, /Core\.recoveryPrompt\(st, tk, now\(\)\)/);
  assert.match(tip, /full && /);
  assert.ok(tip.includes('Copy recovery prompt'));
  assert.match(html, /Core\.recoveryPrompt\(st, tk, now\(\)\);\s*if \(p\) copyText\(p,/);
});

test('ALL SESSIONS counts sessions that need you in the tab title and refreshes the ages (#74)', () => {
  assert.match(html, /'\(' \+ need \+ '\) Needs you · Mission Cockpit'/);
  assert.match(html, /setInterval\(function \(\) \{ if \(hangarMode\) renderHangar\(\); \}, 1000\)/);
});

test('review: the since strip shows the true loop and mission counts (#63)', () => {
  assert.match(html, /s\.loopCount/); assert.match(html, /s\.missionCount/);
});

test('#96: finished missions collapse into one native menu; a tab click ignores it', () => {
  assert.match(html, /Core\.missionTabs\(st\)/);
  assert.match(html, /<select class="shelf[^"]*" aria-label="Finished missions"/);
  assert.match(html, /\$\('missions'\)\.addEventListener\('change'/);
  assert.match(html, /closest\('button\.tab'\)/);
});

/* ---------- v1.14.0: a page without a key takes a pasted link ---------- */
{
  const { openPage } = require('./fixtures/dom');
  const K = '0123456789abcdef'.repeat(4);
  const noKey = () => {
    const p = openPage({ key: null, protocol: 'https:', hostname: 'box.tail1.ts.net' });
    p.reloads = 0; p.win.location.reload = () => { p.reloads++; };
    p.give = text => { p.$('paste').value = text; p.$('paste-go').click(); };
    return p;
  };

  test('a page without a key has a field for the link, and no form that could send it', () => {
    const p = noKey(), box = p.$('paste');
    assert.match(p.$('notice').innerHTML, /This tab has no key/);
    assert.equal(box.getAttribute('spellcheck'), 'false');
    assert.equal(box.getAttribute('autocomplete'), 'off');
    assert.ok(box.getAttribute('aria-label'));
    assert.doesNotMatch(p.$('notice').innerHTML, /<form/);
  });

  test('the hint names /cockpit phone, and a refused key says so', () => {
    assert.match(noKey().$('notice').innerHTML, /with \/cockpit\..*\/cockpit phone/);
    const p = openPage({ path: '/s/abc' });
    p.win.fetch = () => ({ then: fn => { fn({ status: 403 }); return { catch() {} }; } });
    p.stream.readyState = 2; p.stream.onerror();
    const said = p.$('notice').innerHTML;
    assert.match(said, /The cockpit no longer accepts this page's key\. Open it again from Claude Code with \/cockpit\. For a phone, get a new link with \/cockpit phone\./);
    assert.doesNotMatch(said, /has no key/);
    assert.ok(p.$('paste'), 'the field is still there');
  });

  test('a pasted link leaves only its key behind, and is sent nowhere', () => {
    for (const enter of [false, true]) {
      const p = noKey(), text = '  Open https://box.tail1.ts.net/#k=' + K + '  secret-words ';
      p.$('paste').value = text;
      if (enter) p.$('paste').emit('keydown', { key: 'Enter' }); else p.$('paste-go').click();
      assert.equal(p.store['cockpit-key'], K);
      assert.equal(p.reloads, 1);
      assert.equal(p.$('paste').value, '');
      assert.deepEqual(p.calls, []);
      assert.ok(!JSON.stringify(p.store).includes('secret-words'));
    }
  });

  test('text without a 64-character hex key is refused and not repeated', () => {
    for (const bad of ['', 'hello', 'https://box.tail1.ts.net/#k=abc', '#k=' + K + 'f', '#k=' + 'g'.repeat(64), K]) {
      const p = noKey();
      p.give(bad);
      assert.equal(p.store['cockpit-key'], undefined, bad);
      assert.equal(p.reloads, 0, bad);
      assert.deepEqual(p.calls, [], bad);
      assert.match(p.$('paste-say').textContent, /no key/i, bad);
      if (bad) assert.ok(!p.$('notice').innerHTML.includes(bad), bad);
    }
  });
}
