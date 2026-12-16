'use strict';
// User-facing Codex wording: skill, README, changelog.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the skill tells Codex how to record a plan', () => {
  const s = read('mission-cockpit', 'skills', 'cockpit', 'SKILL.md');
  assert.match(s, /update_plan/);
  assert.match(s, /Codex/);
  assert.match(s, /TaskCreate/);
  assert.match(s, /addBlockedBy/);
});
