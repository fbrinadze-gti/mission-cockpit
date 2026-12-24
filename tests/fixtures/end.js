'use strict';
const fs = require('fs');
// Stop a server, then delete its folder. It saves on its way out, so deleting before it has exited can fail
// with ENOTEMPTY, and a throw in a test's finally then skips the clean-up after it.
module.exports = async function end(child, dir) {
  if (child.exitCode === null && child.signalCode === null) {
    const gone = new Promise(r => child.once('exit', r));
    child.kill(); await gone;
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
};
