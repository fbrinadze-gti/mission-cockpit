'use strict';
// npm test names its files one by one (directory discovery differs across Node 18-22 and cmd.exe
// doesn't expand globs), so this catches a test file that was added but never listed (#68).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('every tests/*.test.js file is listed in npm test', () => {
  const script = require('../package.json').scripts.test;
  const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js'));
  const missing = files.filter(f => !script.split(/\s+/).includes('tests/' + f));
  assert.deepEqual(missing, []);
});

// docs/ui-map.md says where each part of the page lives; this fails when the page and the map part ways.
test('docs/ui-map.md names every id in the pages, and nothing that is gone', () => {
  const dirs = ['../mission-cockpit/web', '../site/public'].map(d => path.join(__dirname, d));
  const map = fs.readFileSync(path.join(__dirname, '../docs/ui-map.md'), 'utf8');
  const read = ext => dirs.flatMap(d => fs.readdirSync(d).filter(f => f.endsWith(ext)).map(f => fs.readFileSync(path.join(d, f), 'utf8'))).join('\n');
  const html = read('.html'), js = read('.js');
  const all = (text, re) => [...new Set([...text.matchAll(re)].map(m => m[1]))];
  const ids = all(html, /\sid="([\w-]+)"/g), named = all(map, /`#([\w-]+)`/g), made = all(js, /\sid="([\w-]+)"/g);
  assert.deepEqual(ids.filter(id => !named.includes(id)), [], 'add these ids to docs/ui-map.md');
  assert.deepEqual(named.filter(id => !ids.includes(id) && !made.includes(id)), [], 'docs/ui-map.md names ids that no longer exist');
  const gone = all(map, /`(\w+)\(\)`/g).filter(f => !new RegExp('function ' + f + '\\(').test(js));
  assert.deepEqual(gone, [], 'docs/ui-map.md names functions that no longer exist');
});
