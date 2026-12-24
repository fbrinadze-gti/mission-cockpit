#!/usr/bin/env node
// Claude Code hook (v1.13.0): lets the cockpit page answer Claude. It only ever waits beside something:
//   node ask.js          PermissionRequest for a question or a plan. Claude Code shows its own dialog at the same
//                        time and the first answer wins, so this never delays it. Prints the page's answer.
//   node ask.js --notes  SessionStart and Stop, under asyncRewake. Waits for a note from the page, prints it on
//                        stderr and exits 2, which wakes Claude. Exits at once until a page has been paired, and
//                        outside an interactive terminal session: `claude -p` ends only when this hook does.
// Everything else (released by the server, no server, bad input, any error) exits 0 with no output.
'use strict';
const fs = require('fs');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');
const cfg = require('./config');

const HOLD_MS = 24 * 3600e3; // the hook's own timeout in hooks.json
const RETRIES = 3;

function done() { process.exit(0); }

// The hook output for the page's reply, made from the input Claude Code gave us, or null to say nothing.
// The page sends option numbers, so nothing on the way can change the question.
function build(input, reply) {
  const ti = input.tool_input, r = reply || {};
  const out = decision => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
  if (input.tool_name === 'ExitPlanMode') {
    if (r.kind === 'approve') return out({ behavior: 'allow', updatedInput: ti });
    if (r.kind === 'sendback' && r.text) return out({ behavior: 'deny', message: 'The user reviewed this plan in Mission Cockpit and sent it back:\n' + r.text });
  }
  if (input.tool_name === 'AskUserQuestion' && r.kind === 'answer' && Array.isArray(r.picks) && r.picks.length === ti.questions.length) {
    const answers = new Map(ti.questions.map((q, i) => [q.question, pickText(q, r.picks[i])]));
    // Answers are keyed by the question's text, so two alike can't both be answered.
    if (answers.size === ti.questions.length && [...answers.values()].every(Boolean)) {
      return out({ behavior: 'allow', updatedInput: { ...ti, answers: Object.fromEntries(answers) } });
    }
  }
  return null;
}
// One question's answer, or null when the pick doesn't fit it.
function pickText(q, p) {
  const { options, text = '' } = p || {};
  if (!Array.isArray(options) || typeof text !== 'string' || !options.every(n => Number.isInteger(n) && q.options[n])) return null;
  const labels = options.map(n => q.options[n].label).concat(text || []);
  return labels.length === 1 || q.multiSelect ? labels.join(', ') : null;
}

function noteText(notes) {
  return (notes || []).map(n => 'Note from the user, sent from Mission Cockpit' + (n.task ? ' about task #' + n.task : '') + ':\n' + n.text).join('\n\n');
}

// Send the request once the server proves it holds our token (cfg.identify), and wait for its answer.
// Starts the server if the port is free, but never brings back one that stopped while we waited: the user may
// have stopped it. A restart (an upgrade, say) is picked up by asking again.
async function hold(route, body, ms = HOLD_MS) {
  for (let again = 0, reached = false; ; again++) {
    let sent = false;
    try {
      const { h, token } = await cfg.identify();
      if (!token) return null;
      if (cfg.isOlder(h.version, cfg.version)) throw new Error('an older cockpit'); // hook.js, running beside us, replaces it
      reached = sent = true;
      return await cfg.call('POST', route, body, token, ms);
    } catch (e) {
      if (again === RETRIES || (sent && e.message === 'timeout')) return null; // a full wait is over, not dropped
      if (e.code === 'ECONNREFUSED' && !reached) cfg.startServer();
      await sleep(1000);
    }
  }
}

// Claude Code doesn't always stop its hooks when it goes away. POSIX hands an orphan to another parent, so
// main() also compares process.ppid. ponytail: on Windows a reused process id reads as alive; the timeout ends that.
function parentGone(pid) {
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

async function main() {
  const t = Date.now(), parent = process.ppid, notes = process.argv.includes('--notes');
  setInterval(() => { if (process.ppid !== parent || parentGone(parent)) done(); }, 30e3).unref();
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) raw += c;
  if (process.env.COCKPIT_DISABLE === '1') return done();
  // 'cli' is a terminal session; claude -p and the SDK say 'sdk-...': no dialog there to wait beside, and nobody to wake.
  const entry = process.env.CLAUDE_CODE_ENTRYPOINT || '';
  if (notes ? entry !== 'cli' : entry.startsWith('sdk')) return done();
  if (notes && !fs.existsSync(path.join(cfg.dir, 'answering'))) return done(); // written by the first pairing
  const input = JSON.parse(raw), sid = input.session_id;
  if (!sid) return done();
  // Exit only once the text is flushed.
  if (notes) {
    const text = noteText((await hold('/api/notes/wait', { sid, t }) || {}).notes);
    return text ? process.stderr.write(text + '\n', e => process.exit(e ? 0 : 2)) : done();
  }
  const out = build(input, await hold('/api/ask', { sid, agent: input.agent_id || null, tool: input.tool_name, input: input.tool_input }));
  return out ? process.stdout.write(JSON.stringify(out), done) : done();
}

module.exports = { build, noteText, parentGone, hold };
if (require.main === module) {
  process.on('uncaughtException', done); // a closed pipe, say: never a stack trace in the terminal
  main().catch(done);
}
