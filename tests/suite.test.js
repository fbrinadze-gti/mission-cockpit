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
