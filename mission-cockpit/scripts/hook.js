#!/usr/bin/env node
// Claude Code hook entry point. Reads the hook payload from stdin, turns it into a small
// cockpit event, and posts it to the local cockpit server (starting the server if needed).
// It never blocks Claude: every failure path exits 0 with no output.
//
//   node hook.js --tasks     sync hooks: session, prompt, task and agent events
//   node hook.js --activity  async hook: every other tool call (the COMMS feed)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const cfg = require('./config');

let MODE = process.argv.includes('--activity') ? 'activity' : 'tasks';
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite', 'Task', 'Agent', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop']);
const AGENT_TOOLS = new Set(['Task', 'Agent']);

function done() { process.exit(0); }

function trunc(s, n) {
  if (s == null) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Hide obvious secrets before anything leaves the hook.
function redact(s) {
  return String(s || '')
    .replace(/(bearer\s+)[\w.\-~+/]+=*/gi, '$1***')
    .replace(/((?:api[_-]?key|token|secret|password|passwd|pwd|auth)[\w-]*\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1***')
    .replace(/\b(sk|pk|ghp|gho|xox[abp])[-_][\w-]{12,}/g, '***');
}

function rel(file, cwd) {
  if (!file) return null;
  try {
    const r = cwd ? path.relative(cwd, file) : file;
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : String(file);
  } catch (_) { return String(file); }
}

function gitBranch(cwd) {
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
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        const m2 = /ref:\s*refs\/heads\/(.+)/.exec(head);
        return m2 ? m2[1] : head.slice(0, 8);
      }
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  } catch (_) {}
  return null;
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
    default: {
      const first = Object.values(ti).find(v => typeof v === 'string');
      return redact(first || '');
    }
  }
}

function normalize(input, mode) {
  if (mode) MODE = mode;
  const ev = input.hook_event_name;
  const ti = input.tool_input || {};
  const name = input.tool_name;
  const agent = input.agent_id || null; // present when the hook fires inside a subagent
  const cwd = input.cwd;

  if (MODE === 'activity') {
    if (ev !== 'PostToolUse' || !name || TASK_TOOLS.has(name)) return null;
    const file = ti.file_path || ti.notebook_path;
    return { kind: 'tool', name: name.startsWith('mcp__') ? name.split('__').slice(1).join(':') : name,
      summary: trunc(summarize(name, ti, cwd), 160), file: /Write|Edit/.test(name) ? rel(file, cwd) : null, agent };
  }

  switch (ev) {
    case 'SessionStart': return { kind: 'session_start', cwd, branch: gitBranch(cwd), source: input.source };
    case 'UserPromptSubmit': return { kind: 'prompt', text: trunc(redact(input.prompt), 300) };
    case 'PreToolUse':
      if (AGENT_TOOLS.has(name)) return { kind: 'agent_launch', type: ti.subagent_type || 'general-purpose', desc: trunc(ti.description || ti.name, 120), prompt: trunc(redact(ti.prompt), 600), bg: !!ti.run_in_background, agent };
      return null;
    case 'PostToolUse':
      if (name === 'TaskCreate') return { kind: 'task_create', id: extractId(input.tool_response), subject: trunc(ti.subject, 160), description: trunc(ti.description, 400), activeForm: trunc(ti.activeForm, 120), agent };
      if (name === 'TaskUpdate') {
        const e = { kind: 'task_update', id: ti.taskId != null ? String(ti.taskId) : null, status: ti.status, owner: ti.owner, subject: ti.subject && trunc(ti.subject, 160), description: ti.description && trunc(ti.description, 400), activeForm: ti.activeForm, agent };
        if (Array.isArray(ti.addBlockedBy)) e.addBlockedBy = ti.addBlockedBy.map(String);
        if (Array.isArray(ti.addBlocks)) e.addBlocks = ti.addBlocks.map(String);
        return e;
      }
      if (name === 'TodoWrite') return { kind: 'todo_write', todos: (ti.todos || []).map(t => ({ content: trunc(t.content, 160), status: t.status, activeForm: trunc(t.activeForm, 120) })), agent };
      if (AGENT_TOOLS.has(name)) return { kind: 'agent_result', desc: trunc(ti.description || ti.name, 120), bg: !!ti.run_in_background, agent };
      return null;
    case 'SubagentStart': return { kind: 'agent_start', agent_id: input.agent_id, agent_type: input.agent_type };
    case 'SubagentStop': return { kind: 'agent_stop', agent_id: input.agent_id, agent_type: input.agent_type };
    case 'Stop': return { kind: 'stop' };
    case 'SessionEnd': return { kind: 'session_end', reason: input.reason };
  }
  return null;
}

function call(method, p, ev, auth) {
  return new Promise((resolve, reject) => {
    const body = ev ? JSON.stringify(ev) : '';
    const req = http.request({ host: cfg.host, port: cfg.port, path: p, method, timeout: 1200,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-cockpit': auth || '' } }, res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (_) { resolve({}); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

// Prompts and commands only go to the port once it proves it holds our token: it must answer a
// fresh nonce with HMAC(token, nonce). Anything else gets nothing. Connection errors still throw,
// so the caller can start the server.
async function post(ev) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const h = await call('GET', '/api/health?nonce=' + nonce);
  if (h.app !== 'mission-cockpit') return {};
  if (!h.proof) {
    // A cockpit from before 1.0.2 (no proofs). Ask it to stop so this version can take the port;
    // the request carries no data, so it's harmless if an impostor gets it. This event is dropped.
    await call('POST', '/api/shutdown', null, '1');
    return {};
  }
  const token = cfg.readToken();
  if (!token || !cfg.sameSecret(h.proof, cfg.proof(token, nonce))) return {};
  return call('POST', '/api/event', ev, token);
}

function startServer() {
  let out = 'ignore';
  try { fs.mkdirSync(cfg.dir, { recursive: true }); out = fs.openSync(path.join(cfg.dir, 'server.log'), 'a'); } catch (_) {}
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref();
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) raw += c;
  let input;
  try { input = JSON.parse(raw); } catch (_) { return done(); }
  if (process.env.COCKPIT_DISABLE === '1') return done();
  const ev = normalize(input);
  if (!ev || !input.session_id) return done();
  ev.sid = input.session_id;
  ev.t = Date.now();

  let res;
  try { res = await post(ev); }
  catch (e) {
    if (e.code !== 'ECONNREFUSED') return done();
    startServer();
    for (let i = 0; i < 15 && !res; i++) {
      await sleep(150);
      if (i === 7) startServer(); // the port may have been held by a server that was shutting down
      try { res = await post(ev); } catch (_) {}
    }
  }
  if (res && res.opened && MODE === 'tasks') {
    process.stdout.write(JSON.stringify({ systemMessage: 'Cockpit opened: ' + res.url }));
  }
  done();
}

if (require.main === module) {
  setTimeout(done, 4000).unref(); // hard stop, whatever happens
  main().catch(done);
} else {
  module.exports = { normalize, redact, extractId, summarize, gitBranch, post };
}
