'use strict';
// The public website, site/public. The live security headers block anything these checks forbid.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site', 'public');
const PAGES = ['index.html', 'privacy.html', '404.html'];
const read = (name) => fs.readFileSync(path.join(SITE, name), 'utf8');
const attrs = (html, name) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((m) => m[1]);

test('site: nothing loads from another site', () => {
  for (const page of PAGES) {
    const html = read(page);
    for (const [tag] of html.matchAll(/<(?:script|img|source|video|audio|link)\b[^>]*>/g)) {
      if (/rel="canonical"/.test(tag)) continue;
      assert.doesNotMatch(tag, /(?:src|href|srcset)="(?:https?:)?\/\//, `${page}: ${tag}`);
    }
  }
  for (const css of ['tokens.css', 'site.css']) {
    assert.doesNotMatch(read(css), /@import|url\(["']?(?:https?:)?\/\//, css);
  }
});

test('site: no markup that the content policy blocks', () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.doesNotMatch(html, /<(?:iframe|form|style)\b/i, page);
    assert.doesNotMatch(html, /\sstyle=/i, page);
    assert.doesNotMatch(html, /<[^>]*\son[a-z]+=/i, page);
    // ld+json is data, never run, so the content policy lets it through.
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc="|type="application\/ld\+json"/, `${page}: inline script`);
  }
});

test('site: the script stores and sends nothing', () => {
  assert.doesNotMatch(read('site.js'), /cookie|localStorage|sessionStorage|fetch|sendBeacon|XMLHttpRequest/);
});

test('site: every local address points at a file or an id that exists', () => {
  const fileFor = (address) => ({ '/': 'index.html', '/privacy': 'privacy.html' })[address] || address.slice(1);
  for (const page of PAGES) {
    const html = read(page);
    for (const address of [...attrs(html, 'href'), ...attrs(html, 'src')]) {
      if (/^(?:https:|mailto:)/.test(address)) continue;
      assert.match(address, /^[/#]/, `${page}: ${address} must start from the root, because 404.html is served at any depth`);
      const [where, id] = address.split('#');
      const target = where ? fileFor(where) : page;
      assert.ok(fs.existsSync(path.join(SITE, target)), `${page}: ${address}`);
      if (id) assert.ok(attrs(read(target), 'id').includes(id), `${page}: ${address}`);
    }
  }
  for (const [, address] of read('tokens.css').matchAll(/url\("([^"]+)"\)/g)) {
    assert.ok(address.startsWith('/') && fs.existsSync(path.join(SITE, address)), address);
  }
  for (const [, address] of read('sitemap.xml').matchAll(/<loc>https:\/\/mission-cockpit\.ai([^<]*)<\/loc>/g)) {
    assert.ok(fs.existsSync(path.join(SITE, fileFor(address))), address);
  }
});

test('site: each page has one h1, a title, a description and a language', () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.strictEqual((html.match(/<h1\b/g) || []).length, 1, page);
    assert.match(html, /<title>[^<]+<\/title>/, page);
    assert.match(html, /<meta name="description" content="[^"]+">/, page);
    assert.match(html, /<html lang="en">/, page);
  }
});

test('site: the install command is the one in the README', () => {
  const [, command] = read('index.html').match(/id="command">([^<]+)</);
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').split(/\r?\n/);
  assert.ok(readme.includes(command), command);
});

test('site: the front page gives search engines its name, address and what it is', () => {
  const html = read('index.html');
  const site = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.deepStrictEqual([site['@type'], site.name, site.url], ['WebSite', 'Mission Cockpit', html.match(/rel="canonical" href="([^"]+)"/)[1]]);
  for (const text of [html.match(/<title>([^<]+)/)[1], html.match(/name="description" content="([^"]+)/)[1], html.slice(html.indexOf('<main'))]) {
    assert.match(text, /dashboard for Claude Code, Codex, Antigravity and Kiro/);
  }
});

test('site: colours are defined only in tokens.css', () => {
  const found = (text) => (text.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/gi) || []).filter((c) => c.toLowerCase() !== '#fff');
  assert.deepStrictEqual(found(read('site.css')), []);
  assert.deepStrictEqual(found(read('site.js')), []);
  for (const page of PAGES) {
    const html = read(page).replace(/<meta name="theme-color"[^>]*>/, '').replace(/\shref="[^"]*"/g, '');
    assert.deepStrictEqual(found(html), [], page);
  }
});
