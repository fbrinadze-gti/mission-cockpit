// Settings: environment variables win, then ~/.claude/cockpit/config.json, then defaults.
'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');

const dir = process.env.COCKPIT_DIR || path.join(os.homedir(), '.claude', 'cockpit');
let file = {};
try { file = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch (_) {}

module.exports = {
  dir,
  host: '127.0.0.1',
  port: Number(process.env.COCKPIT_PORT || file.port || 47777),
  // first-task: open when Claude starts building (first task or agent of a feature)
  // session:    open as soon as a Claude Code session starts
  // never:      don't open; visit the URL yourself or run /cockpit
  open: process.env.COCKPIT_OPEN || file.open || 'first-task',
  noBrowser: process.env.COCKPIT_NO_BROWSER === '1' || file.noBrowser === true,
  retentionDays: Number(file.retentionDays || 14),
  idleShutdownHours: Number(file.idleShutdownHours || 8)
};
