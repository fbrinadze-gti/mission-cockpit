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

test('README documents Codex', () => {
  const r = read('README.md');
  assert.match(r, /codex plugin marketplace add fbrinadze-gti\/mission-cockpit/);
  assert.match(r, /\/hooks/);
  assert.match(r, /img\.shields\.io\/badge\/works%20with-Claude%20Code%20%C2%B7%20Codex/);
  assert.doesNotMatch(r, /badge\/Claude%20Code-plugin/);
  assert.match(r, /Claude Code or Codex/);
});

test('CHANGELOG has the Codex entry, in the release that shipped it', () => {
  assert.match(read('CHANGELOG.md'), /## \[1\.13\.0\][\s\S]*\*\*Codex support \(experimental\)\.\*\*/);
});
