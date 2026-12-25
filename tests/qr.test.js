'use strict';
// web/qr.js: the QR code of the phone link.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const QR = require('../mission-cockpit/web/qr.js');

// A made-up link of 110 characters, the length of a real phone link.
const LINK = 'https://example-computer1.tail00000.ts.net/#k=' + '0123456789abcdef'.repeat(4);
const draw = m => m.map(r => r.map(v => (v ? '#' : '.')).join(''));

test('the matrix for a 110-character link equals the one python-qrcode 8.3.1 makes', () => {
  // fixtures/qr-link.txt: python-qrcode 8.3.1, error_correction=M, byte mode, fit=True, border=0, get_matrix().
  assert.equal(LINK.length, 110);
  const want = fs.readFileSync(path.join(__dirname, 'fixtures', 'qr-link.txt'), 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(draw(QR.matrix(LINK)), want);
});

test('the smallest version that fits, up to version 10', () => {
  const size = n => QR.matrix('a'.repeat(n)).length;
  assert.equal(size(14), 21);
  assert.equal(size(15), 25);
  assert.equal(size(122), 45);
  assert.equal(size(123), 49);
  assert.equal(size(213), 57);
});

test('text too long for version 10 throws a clear error that does not repeat it', () => {
  assert.throws(() => QR.matrix('s'.repeat(214)), e => /too long for a QR code/.test(e.message) && !e.message.includes('sss'));
  assert.throws(() => QR.matrix('\u00e9'.repeat(107)), /too long/); // bytes, not characters
});
