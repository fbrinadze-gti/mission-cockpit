'use strict';
// v1.7.0 (phase 4): no tracked text file may carry a bidi control, a zero-width character or a byte-order
// mark, which can make code read differently from how it runs (Trojan Source, CVE-2021-42574). Write them
// as \u escapes instead. One allowance: a zero-width joiner between two emoji (as in an astronaut emoji).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BAD = new RegExp('[\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff\\u2028\\u2029]', 'gu');
const EMOJI = /\p{Extended_Pictographic}/u;

function hidden(text) {
  const hits = [];
  for (const m of text.matchAll(BAD)) {
    const i = m.index, ch = m[0];
    if (ch === '\u200d') {
      const before = Array.from(text.slice(Math.max(0, i - 2), i)).pop(), after = Array.from(text.slice(i + 1, i + 3))[0];
      if (before && after && EMOJI.test(before) && EMOJI.test(after)) continue;
    }
    hits.push({ line: text.slice(0, i).split('\n').length, code: 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') });
  }
  return hits;
}

test('the scanner finds bidi, zero-width and BOM characters, and allows a joiner between emoji', () => {
  assert.deepEqual(hidden('ok \u{1F469}\u200d\u{1F680} crew').length, 0);
  assert.equal(hidden('if (a) {\u202e} //').length, 1);
  assert.equal(hidden('a\u200bb\ufeffc').length, 2);
  assert.equal(hidden('x\u200dy').length, 1, 'a joiner between letters is not allowed');
  assert.equal(hidden('line1\nline2\u2066')[0].line, 2);
});

test('no tracked text file carries a hidden character', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const text = /\.(js|json|md|html|css|yml|yaml|txt|sh|ps1|py)$|^\.git(ignore|attributes)$/;
  const bad = [];
  let n = 0;
  for (const f of files.filter(f => text.test(path.basename(f)) || text.test(f))) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) continue;
    n++;
    for (const h of hidden(fs.readFileSync(p, 'utf8'))) bad.push(f + ':' + h.line + ' ' + h.code);
  }
  assert.ok(n > 30, 'scanned ' + n + ' files');
  assert.deepEqual(bad, []);
});
