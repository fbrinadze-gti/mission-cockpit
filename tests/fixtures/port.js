'use strict';
// A port nothing listens on, from the OS. Tests used to pick at random from fixed ranges, where another test run, a
// server left behind or the user's own cockpit (47777) could answer in place of theirs.
const { execFileSync } = require('child_process');
module.exports = () => Number(execFileSync(process.execPath, ['-e', "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })"], { windowsHide: true }));
