#!/usr/bin/env node
// Claude Code hook entry point. Reads the hook payload from stdin, turns it into a small
// cockpit event, and posts it to the local cockpit server (starting the server if needed).
// It never blocks Claude: every failure path exits 0 with no output. The one exit 2 is the loop note (#61) or the reminder, which asyncRewake hands to Claude after the tool has run.
//
//   node hook.js --tasks     sync hooks: session, prompt, task and agent events
//   node hook.js --activity  async hook: every other tool call (the COMMS feed)
//   node hook.js --agent antigravity|gemini|kiro  every event of that tool (setup.js writes these)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { setTimeout: sleep } = require('timers/promises');
const cfg = require('./config');
const { trunc, SHELLS, APPS } = require('../web/core.js');

const MODE = process.argv.includes('--activity') ? 'activity' : 'tasks';
const ai = process.argv.indexOf('--agent');
const AGENT = ai > -1 && process.argv[ai + 1] || 'claude';
const OTHERS = new Set(['antigravity', 'gemini', 'kiro']); // translated by agents.js, one hook per event, never told anything
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite', 'Task', 'Agent', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop']);
const AGENT_TOOLS = new Set(['Task', 'Agent']);
// The PreToolUse --activity matcher in hooks.json (#64): only calls that can outlast the stall timer
// need a start event; Read, Edit, Grep and Glob finish in milliseconds. A test keeps the two equal.
const LONG_TOOLS = 'Bash|PowerShell|WebFetch|WebSearch|AskUserQuestion|ExitPlanMode|Monitor|mcp__.*';
const LONG_RE = new RegExp('^(?:' + LONG_TOOLS + ')$');

function done() { process.exit(0); }

// Opt-in (COCKPIT_CAPTURE=1): keep each raw payload, redacted, to learn what an agent really sends.
function capture(raw, agent) {
  if (process.env.COCKPIT_CAPTURE !== '1') return;
  try {
    const f = path.join(cfg.dir, 'capture', agent + '.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, redact(raw) + '\n');
  } catch (_) {}
}

// Hide obvious secrets before anything leaves the hook.
function redact(s) {
  return String(s || '')
    .replace(/(authorization:\s*basic\s+)\S+/gi, '$1***')
    .replace(/(\s(?:-u|--user)[\s=]+(?:[^\s:=][^\s:]*)?:)\S+/g, '$1***')
    .replace(/(\b[a-z][\w+.-]{0,15}:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1***@')
    .replace(/(--password\s+)\S+/gi, '$1***')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '***')
    .replace(/(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***')
    .replace(/(bearer\s+)[\w.\-~+/]+=*/gi, '$1***')
    .replace(/((?:api[_-]?key|token|secret|password|passwd|pwd|auth)[\w-]{0,64}(?:\\?["'])?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1***')
    .replace(/\b(sk|pk|ghp|gho|xox[abp])[-_][\w-]{12,}/g, '***');
}

// What an agent says about its task, from the metadata of a TaskUpdate. Other keys belong to whoever set them.
function reportOf(metadata) {
  const m = metadata && typeof metadata === 'object' ? metadata : {}, out = {};
  const text = (v, n) => trunc(redact(v), n); // masked first: a cut could leave half a secret
  if (typeof m.report === 'string' && m.report.trim()) out.report = text(m.report, 200);
  const p = typeof m.progress === 'string' && /^\s*(\d{1,3})\s*(?:\/|of)\s*(\d{1,3})\s*$/i.exec(m.progress);
  if (p && +p[2] >= 1 && +p[1] <= +p[2]) out.progress = +p[1] + '/' + +p[2];
  if (m.concern === null || typeof m.concern === 'string') out.concern = text(m.concern, 160); // '' takes it back
  return out;
}

function rel(file, cwd) {
  if (!file) return null;
  try {
    const r = cwd ? path.relative(cwd, file) : file;
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : String(file);
  } catch (_) { return String(file); }
}

// The git folder of cwd's checkout and what its HEAD says, read from the files: a hook never runs git.
function gitHeadFile(cwd) {
  try {
    let d = cwd;
    for (let i = 0; i < 25 && d; i++) {
      const g = path.join(d, '.git');
      if (fs.existsSync(g)) {
        let gitDir = g;
        if (fs.statSync(g).isFile()) {
          const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(g, 'utf8'));
          if (m) gitDir = path.resolve(d, m[1].trim());
        }
        return { top: d, gitDir, head: fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim() };
      }
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  } catch (_) {}
  return null;
}

function gitBranch(cwd) {
  const g = gitHeadFile(cwd);
  if (!g) return null;
  const m = /ref:\s*refs\/heads\/(.+)/.exec(g.head);
  return m ? m[1] : g.head.slice(0, 8);
}

// The folder a session's review compares: the project folder, unless cwd is in another checkout (a desktop-app
// worktree session names the main checkout as the project), then the top of cwd's.
function reviewRoot(cwd, root) {
  const a = gitHeadFile(cwd), b = gitHeadFile(root);
  return a && (!b || path.relative(a.top, b.top) !== '') ? a.top : root;
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// The commit checked out in cwd, or null. A branch's ref is a file (in a linked worktree, under the
// main repository's git folder) or a line of packed-refs.
function gitCommit(cwd) {
  const g = gitHeadFile(cwd);
  if (!g) return null;
  if (SHA.test(g.head)) return g.head;
  const ref = (/^ref:\s*(refs\/\S+)$/.exec(g.head) || [])[1];
  if (!ref || ref.includes('..')) return null;
  const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch (_) { return null; } };
  const c = read(path.join(g.gitDir, 'commondir'));
  const common = c ? path.resolve(g.gitDir, c) : g.gitDir;
  let sha = read(path.join(g.gitDir, ref)) || read(path.join(common, ref));
  if (!sha) sha = (String(read(path.join(common, 'packed-refs')) || '').split('\n').find(l => l.trim().endsWith(' ' + ref)) || '').split(' ')[0];
  return SHA.test(sha) ? sha : null;
}

function extractId(resp) {
  if (resp == null) return null;
  if (typeof resp === 'object') {
    const c = (resp.task && resp.task.id) ?? resp.id ?? resp.taskId;
    if (c != null) return String(c);
  }
  const s = typeof resp === 'string' ? resp : JSON.stringify(resp);
  const m = /#(\d+)/.exec(s) || /task\s+(\d+)/i.exec(s);
  return m ? m[1] : null;
}

// The same for a plan as shown and as approved: line ends and outer blank space don't count.
function planHash(text) {
  return typeof text === 'string' ? crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex') : null;
}

function summarize(name, ti, cwd) {
  ti = ti || {};
  switch (name) {
    case 'Bash': return redact(ti.description || ti.command);
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return rel(ti.file_path || ti.notebook_path, cwd);
    case 'Grep': return '"' + trunc(ti.pattern, 60) + '"' + (ti.path ? ' in ' + rel(ti.path, cwd) : '');
    case 'Glob': return ti.pattern;
    case 'WebFetch': try { return new URL(ti.url).host; } catch (_) { return ti.url; }
    case 'WebSearch': return ti.query;
    case 'AskUserQuestion': case 'ExitPlanMode': return ''; // question and plan text stays out of events
    default: {
      const first = Object.values(ti).find(v => typeof v === 'string');
      return redact(first || '');
    }
  }
}

function normalize(input, mode) {
  const ev = input.hook_event_name;
  const ti = input.tool_input || {};
  const name = input.tool_name;
  const agent = input.agent_id || null; // present when the hook fires inside a subagent
  const cwd = input.cwd;
  const root = process.env.CLAUDE_PROJECT_DIR || cwd; // cwd follows Claude's `cd`; file paths stay relative to the project

  if ((mode || MODE) === 'activity') {
    const id = input.tool_use_id || null;
    // A call starting, so a long command (a 10-minute build) reads as busy, not stalled.
    if (ev === 'PreToolUse') return name && id && LONG_RE.test(name) ? { kind: 'tool_start', id, agent } : null;
    const failed = ev === 'PostToolUseFailure';
    if ((ev !== 'PostToolUse' && !failed) || !name) return null;
    if (failed && input.is_interrupt) return { kind: 'interrupt', agent }; // Esc: not an error, but the turn is over
    const error = failed && !/^(AskUserQuestion|ExitPlanMode)$/.test(name) ? trunc(redact(input.error), 200) : undefined;
    if (failed && AGENT_TOOLS.has(name)) return { kind: 'agent_result', desc: trunc(ti.description || ti.name, 120), ok: false, error, agent };
    if (TASK_TOOLS.has(name)) return null;
    const file = ti.file_path || ti.notebook_path;
    const e = { kind: 'tool', name: name.startsWith('mcp__') ? name.split('__').slice(1).join(':') : name,
      summary: trunc(summarize(name, ti, root), 160), file: /Write|Edit/.test(name) ? rel(file, root) : null,
      path: /^(Read|NotebookRead)$/.test(name) && file ? rel(file, root) : undefined, id, agent };
    if (failed) { e.ok = false; e.error = error; }
    // Which plan was approved: the server knows its versions by the same hash. The text itself stays here.
    else if (name === 'ExitPlanMode') e.planHash = planHash((input.tool_response || {}).plan || ti.plan);
    // Same command, same fp: lets the cockpit spot a command failing over and over (#13). The command itself stays here.
    if (SHELLS[name]) e.fp = crypto.createHash('sha1').update(String(redact(ti.command || '')).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 8);
    return e;
  }

  switch (ev) {
    case 'SessionStart': {
      const top = reviewRoot(cwd, root);
      return { kind: 'session_start', cwd, root: top, branch: gitBranch(cwd), head: gitCommit(top), source: input.source, app: Object.prototype.hasOwnProperty.call(APPS, AGENT) ? AGENT : 'claude' };
    }
    case 'UserPromptSubmit':
      // A plan accepted into a fresh context comes back as a prompt. The first prompt also names the session.
      if (/^\s*Implement the following plan:/i.test(input.prompt)) return { kind: 'prompt', text: 'Implement the approved plan' };
      return { kind: 'prompt', text: trunc(redact(input.prompt), 300) };
    case 'PreToolUse':
      if (AGENT_TOOLS.has(name)) return { kind: 'agent_launch', type: ti.subagent_type || 'general-purpose', desc: trunc(ti.description || ti.name, 120), prompt: trunc(redact(ti.prompt), 600), bg: !!ti.run_in_background, agent };
      return null;
    case 'PostToolUse':
      if (name === 'TaskCreate') return { kind: 'task_create', id: extractId(input.tool_response), subject: trunc(ti.subject, 160), description: trunc(ti.description, 400), activeForm: trunc(ti.activeForm, 120), agent };
      if (name === 'TaskUpdate') {
        const e = { kind: 'task_update', id: ti.taskId != null ? String(ti.taskId) : null, status: ti.status, owner: ti.owner, subject: ti.subject && trunc(ti.subject, 160), description: ti.description && trunc(ti.description, 400), activeForm: ti.activeForm, agent, ...reportOf(ti.metadata) };
        if (Array.isArray(ti.addBlockedBy)) e.addBlockedBy = ti.addBlockedBy.map(String);
        if (Array.isArray(ti.addBlocks)) e.addBlocks = ti.addBlocks.map(String);
        return e;
      }
      if (name === 'TodoWrite') return { kind: 'todo_write', todos: (ti.todos || []).map(t => ({ content: trunc(t.content, 160), status: t.status, activeForm: trunc(t.activeForm, 120) })), agent };
      if (AGENT_TOOLS.has(name)) {
        // A background launch returns at once, sometimes without run_in_background in the input; the response says so and names the agent.
        const r = input.tool_response || {};
        return { kind: 'agent_result', desc: trunc(ti.description || ti.name, 120), bg: !!ti.run_in_background || r.status === 'async_launched', agent_id: r.agentId, agent };
      }
      return null;
    case 'SubagentStart': return { kind: 'agent_start', agent_id: input.agent_id, agent_type: input.agent_type };
    case 'SubagentStop': return { kind: 'agent_stop', agent_id: input.agent_id, agent_type: input.agent_type };
    case 'Stop': return { kind: 'stop' };
    case 'SessionEnd': return { kind: 'session_end', reason: input.reason };
    case 'PreCompact': return { kind: 'compact', trigger: input.trigger === 'manual' ? 'manual' : 'auto' };
    case 'Notification':
      // Only prompts that block Claude until the operator acts. idle_prompt fires after Stop
      // ("waiting for your next message"), which the cockpit already shows as STANDING BY.
      if (!WAITING_TYPES.has(input.notification_type)) return null;
      return { kind: 'waiting', text: trunc(redact(input.message), 200), ...(agent && { agent }) };
  }
  return null;
}

const WAITING_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);

// API list prices, $ per million tokens: [input, output, cache read]. Cache writes are 1.25x input
// (5-minute) and 2x input (1-hour). Unknown models get no cost, only tokens.
// ponytail: a snapshot (2026-12); update when prices change or a model ships.
const PRICES = {
  'claude-fable-5-2': [8, 40, 0.20], 'claude-fable-5-1': [10, 50, 0.25], 'claude-fable-5': [10, 50, 1],
  'claude-opus-5-6': [4, 20, 0.20], 'claude-opus-5-5': [4, 20, 0.20], 'claude-opus-5': [5, 25, 0.5], 'claude-opus-4-8': [5, 25, 0.5],
  'claude-opus-4-7': [5, 25, 0.5], 'claude-opus-4-6': [5, 25, 0.5],
  'claude-sonnet-5-6': [2, 10, 0.10], 'claude-sonnet-5-5': [2, 10, 0.10], 'claude-sonnet-5': [2, 10, 0.2], 'claude-sonnet-4-6': [3, 15, 0.3],
  'claude-haiku-5-5': [0.1, 0.5, 0.01], 'claude-haiku-4-5': [1, 5, 0.1]
};
function priceFor(model) {
  const m = String(model || '').replace(/^(?:global\.|us\.|eu\.)?anthropic\./, '').replace(/[@-]\d{8}$/, '').replace(/\[.*\]$/, '');
  return PRICES[m] || null;
}

const subagentDir = transcriptPath => path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
function subagentTranscripts(transcriptPath) {
  const sub = subagentDir(transcriptPath);
  if (!fs.existsSync(sub)) return [];
  return fs.readdirSync(sub).filter(f => f.endsWith('.jsonl')).map(f => path.join(sub, f));
}

// Token totals for the session: the main transcript plus its sub-agents' transcripts
// (<session>/subagents/*.jsonl). Claude Code writes one line per content block, repeating the
// same message.id and usage, so each message counts once (the last line wins).
// With a cacheFile (#65) each Stop reads only the bytes added since the last one: the cache holds
// a byte offset per file (always just past a newline) and one row per message id. Any cache
// problem falls back to reading everything.
function loadUsageCache(cacheFile, files) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (!c || c.v !== 1 || !c.files || !c.msgs || typeof c.files !== 'object' || typeof c.msgs !== 'object') return null;
    for (const k of Object.keys(c.files)) {
      // a file gone, or shorter than we read: the transcript was rewritten (compaction, /clear)
      const off = c.files[k];
      if (!Number.isInteger(off) || off < 0 || !files.includes(k) || fs.statSync(k).size < off) return null;
    }
    // Rows the totals loop can't read (a hand-edited or future cache): rebuild rather than fail every Stop.
    for (const row of Object.values(c.msgs)) {
      if (!Array.isArray(row) || row.length !== 7 || !row.slice(2).every(n => typeof n === 'number' && isFinite(n))) return null;
    }
    return c;
  } catch (e) { return null; }
}
function saveUsageCache(cacheFile, c) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmp = cacheFile + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(c));
    fs.renameSync(tmp, cacheFile);
  } catch (e) { /* no cache this time */ }
}
// Add the usage lines of text to msgs (message id -> row); the last line for an id wins.
function addUsage(msgs, text, agent) {
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let j;
    try { j = JSON.parse(line); } catch (e) { continue; } // a line still being written
    const msg = j && j.message, u = msg && msg.usage;
    if (j.type !== 'assistant' || !u) continue;
    const w1h = (u.cache_creation || {}).ephemeral_1h_input_tokens || 0;
    msgs[msg.id || j.uuid] = [agent, String(msg.model || ''), u.input_tokens || 0, u.output_tokens || 0,
      u.cache_read_input_tokens || 0, u.cache_creation_input_tokens || 0, w1h];
  }
}
function readUsage(transcriptPath, cacheFile) {
  if (!transcriptPath) return null;
  const files = [transcriptPath].concat(subagentTranscripts(transcriptPath));
  const cache = (cacheFile && loadUsageCache(cacheFile, files)) || { v: 1, files: {}, msgs: {} };
  const tail = {}; // rows from an unfinished last line that parses anyway: counted now, not saved
  for (const f of files) {
    const m = /agent-(.+)\.jsonl$/.exec(path.basename(f));
    const agent = f === transcriptPath ? null : (m ? m[1] : path.basename(f));
    const from = cache.files[f] || 0;
    let buf;
    try {
      const fd = fs.openSync(f, 'r');
      try {
        const n = fs.fstatSync(fd).size - from;
        buf = Buffer.alloc(Math.max(0, n));
        fs.readSync(fd, buf, 0, buf.length, from);
      } finally { fs.closeSync(fd); }
    } catch (e) { continue; } // removed mid-read: count what's left
    const cut = buf.lastIndexOf(10) + 1; // bytes up to and including the last newline
    addUsage(cache.msgs, buf.toString('utf8', 0, cut), agent);
    addUsage(tail, buf.toString('utf8', cut), agent);
    cache.files[f] = from + cut;
  }
  if (cacheFile) saveUsageCache(cacheFile, cache);
  const byId = Object.assign({}, cache.msgs, tail);
  if (!Object.keys(byId).length) return null;
  const tot = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const per = new Map(); // agent id -> {id, tokens, cost}
  const unpriced = new Set();
  let priced = true;
  for (const [agent, model, i, o, r, w, w1h] of Object.values(byId)) {
    const tokens = i + o + r + w;
    tot.input += i; tot.output += o; tot.cacheRead += r; tot.cacheWrite += w;
    const p = priceFor(model);
    const cost = p ? (i * p[0] + o * p[1] + r * p[2] + (w - w1h) * p[0] * 1.25 + w1h * p[0] * 2) / 1e6 : null;
    if (cost == null) { priced = false; if (model) unpriced.add(model); } else tot.cost += cost;
    if (agent) {
      const a = per.get(agent) || { id: agent, tokens: 0, cost: 0 };
      a.tokens += tokens;
      a.cost = a.cost == null || cost == null ? null : a.cost + cost;
      per.set(agent, a);
    }
  }
  tot.cost = priced ? Math.round(tot.cost * 10000) / 10000 : null;
  if (unpriced.size) tot.unpriced = [...unpriced].sort().slice(0, 5).map(m => trunc(m, 60));
  tot.agents = [...per.values()].map(a => {
    let desc = '';
    try { desc = JSON.parse(fs.readFileSync(path.join(subagentDir(transcriptPath), 'agent-' + a.id + '.meta.json'), 'utf8')).description || ''; }
    catch (e) { desc = ''; } // no meta file: match by id only
    return { id: a.id, desc, tokens: a.tokens, cost: a.cost == null ? null : Math.round(a.cost * 10000) / 10000 };
  });
  return tot;
}

const TIMEOUT = 1200; // short: the hook has 4 s in all
const call = (method, p, body, key) => cfg.call(method, p, body, key, TIMEOUT);

// Prompts and commands only go to the port once it proves it holds our token (cfg.identify).
// Anything else gets nothing. Connection errors still throw, so the caller can start the server.
async function post(ev) {
  const { h, token, legacy } = await cfg.identify(TIMEOUT);
  if (legacy) {
    // A cockpit from before 1.0.2 (no proofs). Ask it to stop so this version can take the port;
    // the request carries no data, so it's harmless if an impostor gets it. This event is dropped.
    await call('POST', '/api/shutdown', null, '1');
    return {};
  }
  if (!token) return {};
  if (cfg.isOlder(h.version, cfg.version)) {
    // Our own server, from an older plugin version: stop it and report the port as free, so
    // main() starts this version's server and delivers the event to it.
    await call('POST', '/api/shutdown', null, token);
    throw Object.assign(new Error('replaced cockpit ' + h.version), { code: 'ECONNREFUSED' });
  }
  return call('POST', '/api/event', ev, token);
}

async function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) raw += c;
  if (process.env.COCKPIT_DISABLE === '1') return done(); // disabled means no writes at all, not even capture
  capture(raw, AGENT);
  let input, more = 0;
  try { input = JSON.parse(raw); } catch (_) { return done(); }
  if (AGENT === 'codex') ({ input, more } = require('./codex.js').fromCodex(input));
  if (OTHERS.has(AGENT)) {
    input = require('./agents.js').fromAgent(AGENT, input);
    if (!input) return done();
  }
  const ev = OTHERS.has(AGENT) ? normalize(input, 'tasks') || normalize(input, 'activity') : normalize(input);
  if (!ev || !input.session_id) return done();
  if (ev.kind === 'prompt' && input.again) ev.again = true;
  if (more > 0) ev.summary = (ev.summary || '') + ' (+' + more + ' more)';
  ev.sid = input.session_id;
  ev.t = Date.now();

  let res;
  try { res = await post(ev); }
  catch (e) {
    if (e.code !== 'ECONNREFUSED') return done();
    cfg.startServer();
    for (let i = 0; i < 15 && !res; i++) {
      await sleep(150);
      if (i === 7) cfg.startServer(); // the port may have been held by a server that was shutting down
      try { res = await post(ev); } catch (_) {}
    }
  }
  if (res && ev.kind === 'stop' && AGENT === 'claude') { // Codex has no transcript to price
    const u = readUsage(input.transcript_path, cfg.usageFile(ev.sid));
    if (u) await post(Object.assign({ kind: 'usage', sid: ev.sid, t: Date.now() }, u)).catch(() => {}); // best effort; the stop already landed
  }
  // #61: a loop this call started, or a task without an update. Exit 2 under asyncRewake hands stderr to Claude; the tool already ran, so nothing is blocked.
  const out = output(res, MODE, AGENT, input.hook_event_name);
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) { process.exitCode = 2; process.stderr.write(out.stderr + '\n', () => process.exit()); return; } // exit once the note is flushed
  done();
}

// The note for Claude when the server says this event started a loop, or null.
function loopNote(res) {
  const l = res && res.loop;
  if (!l || !l.text) return null;
  return 'Cockpit: ' + (l.agent === 'main' ? 'you are' : l.agent + ' is') + ' looping \u2014 ' + l.text + '. Stop repeating it: explain what is failing and try a different approach.';
}

// The reminder for an agent whose task has had no update for a while, or null.
function nudgeNote(res) {
  const n = res && res.nudge;
  if (!n) return null;
  return 'Cockpit: task #' + n.id + (n.agent === 'main' ? '' : ' (' + n.agent + ')') + ' has had no update for ' + n.min + ' minutes. Use TaskUpdate to set its status, and put one sentence on where you are in metadata.report. If it is finished, mark it completed.';
}

// The line Claude Code shows the operator when the page opens or is reused, or null.
function notice(res) {
  const open = res.opened ? 'Cockpit opened: ' + res.url
    : res.reused === 'switched' ? 'Cockpit: the open page switched to this session (' + res.url + ')'
    : res.reused === 'offered' ? 'Cockpit: the open page offers a link to this session (' + res.url + ')' : null;
  return open || null;
}

// What the hook prints and exits with. Claude reads the loop note, or else the reminder, from stderr on exit 2; Codex takes it as additionalContext on exit 0.
function output(res, mode, agent, eventName) {
  if (OTHERS.has(agent)) return { stdout: null, stderr: null, exitCode: 0 };
  const note = res && mode === 'activity' && (loopNote(res) || nudgeNote(res));
  if (note) return agent === 'codex'
    ? { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: eventName || 'PostToolUse', additionalContext: note } }), stderr: null, exitCode: 0 }
    : { stdout: null, stderr: note, exitCode: 2 };
  const msg = res && mode === 'tasks' && notice(res);
  return { stdout: msg ? JSON.stringify({ systemMessage: msg }) : null, stderr: null, exitCode: 0 };
}

// Exported even when run as the hook: codex.js requires this file back for redact().
// The entry path: the 4 s hard stop, then main(). Codex's commandWindows form calls this through node -e.
function run() {
  // Antigravity and Gemini CLI expect a JSON answer; written first, so no failure below can lose it. Kiro would read any output to its agent.
  if (AGENT === 'antigravity' || AGENT === 'gemini') { try { fs.writeSync(1, '{}'); } catch (_) {} }
  setTimeout(done, 4000).unref(); // hard stop, whatever happens
  main().catch(done);
}
module.exports = { run, capture, normalize, redact, planHash, extractId, readUsage, priceFor, notice, loopNote, nudgeNote, output, LONG_TOOLS };
if (require.main === module) run();
