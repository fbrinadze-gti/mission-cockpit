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
const { trunc } = require('../web/core.js');

const MODE = process.argv.includes('--activity') ? 'activity' : 'tasks';
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite', 'Task', 'Agent', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop']);
const AGENT_TOOLS = new Set(['Task', 'Agent']);

function done() { process.exit(0); }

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
  const ev = input.hook_event_name;
  const ti = input.tool_input || {};
  const name = input.tool_name;
  const agent = input.agent_id || null; // present when the hook fires inside a subagent
  const cwd = input.cwd;
  const root = process.env.CLAUDE_PROJECT_DIR || cwd; // cwd follows Claude's `cd`; file paths stay relative to the project

  if ((mode || MODE) === 'activity') {
    const id = input.tool_use_id || null;
    // A call starting, so a long command (a 10-minute build) reads as busy, not stalled.
    if (ev === 'PreToolUse') return name && id && !TASK_TOOLS.has(name) ? { kind: 'tool_start', id, agent } : null;
    const failed = ev === 'PostToolUseFailure';
    if ((ev !== 'PostToolUse' && !failed) || !name) return null;
    if (failed && input.is_interrupt) return null; // the operator pressed Esc: not an error
    const error = failed ? trunc(redact(input.error), 200) : undefined;
    if (failed && AGENT_TOOLS.has(name)) return { kind: 'agent_result', desc: trunc(ti.description || ti.name, 120), ok: false, error, agent };
    if (TASK_TOOLS.has(name)) return null;
    const file = ti.file_path || ti.notebook_path;
    const e = { kind: 'tool', name: name.startsWith('mcp__') ? name.split('__').slice(1).join(':') : name,
      summary: trunc(summarize(name, ti, root), 160), file: /Write|Edit/.test(name) ? rel(file, root) : null,
      path: /^(Read|NotebookRead)$/.test(name) && file ? rel(file, root) : undefined, id, agent };
    if (failed) { e.ok = false; e.error = error; }
    // Same command, same fp: lets the cockpit spot a command failing over and over (#13). The command itself stays here.
    if (name === 'Bash') e.fp = crypto.createHash('sha1').update(String(redact(ti.command || '')).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 8);
    return e;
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
      return { kind: 'waiting', text: trunc(redact(input.message), 200) };
  }
  return null;
}

const WAITING_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);

// API list prices, $ per million tokens: [input, output, cache read]. Cache writes are 1.25x input
// (5-minute) and 2x input (1-hour). Unknown models get no cost, only tokens.
// ponytail: a snapshot (2026-12); update when prices change or a model ships.
const PRICES = {
  'claude-fable-5-2': [8, 40, 0.20], 'claude-fable-5-1': [10, 50, 0.25], 'claude-fable-5': [10, 50, 1],
  'claude-opus-5-5': [4, 20, 0.20], 'claude-opus-5': [5, 25, 0.5], 'claude-opus-4-8': [5, 25, 0.5],
  'claude-opus-4-7': [5, 25, 0.5], 'claude-opus-4-6': [5, 25, 0.5],
  'claude-sonnet-5-5': [2, 10, 0.10], 'claude-sonnet-5': [2, 10, 0.2], 'claude-sonnet-4-6': [3, 15, 0.3],
  'claude-haiku-5-5': [0.1, 0.5, 0.01], 'claude-haiku-4-5': [1, 5, 0.1]
};
function priceFor(model) {
  const m = String(model || '').replace(/^(?:global\.|us\.|eu\.)?anthropic\./, '').replace(/[@-]\d{8}$/, '').replace(/\[.*\]$/, '');
  return PRICES[m] || null;
}

function subagentTranscripts(transcriptPath) {
  const sub = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  if (!fs.existsSync(sub)) return [];
  return fs.readdirSync(sub).filter(f => f.endsWith('.jsonl')).map(f => path.join(sub, f));
}

// Token totals for the session: the main transcript plus its sub-agents' transcripts
// (<session>/subagents/*.jsonl). Claude Code writes one line per content block, repeating the
// same message.id and usage, so each message counts once (the last line wins).
// ponytail: rereads whole files on every Stop; tail from a saved offset if transcripts get huge.
function readUsage(transcriptPath) {
  if (!transcriptPath) return null;
  const byId = new Map(); // message id -> [msg, agent id or null for main]
  for (const f of [transcriptPath].concat(subagentTranscripts(transcriptPath))) {
    const m = /agent-(.+)\.jsonl$/.exec(path.basename(f));
    const agent = f === transcriptPath ? null : (m ? m[1] : path.basename(f));
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; } // removed mid-read: count what's left
    for (const line of text.split('\n')) {
      if (!line.includes('"usage"')) continue;
      let j;
      try { j = JSON.parse(line); } catch (e) { continue; } // a line still being written
      const msg = j && j.message;
      if (j.type === 'assistant' && msg && msg.usage) byId.set(msg.id || j.uuid, [msg, agent]);
    }
  }
  if (!byId.size) return null;
  const tot = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const per = new Map(); // agent id -> {id, tokens, cost}
  let priced = true;
  for (const [msg, agent] of byId.values()) {
    const u = msg.usage, cc = u.cache_creation || {};
    const w = u.cache_creation_input_tokens || 0, w1h = cc.ephemeral_1h_input_tokens || 0;
    const tokens = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + w;
    tot.input += u.input_tokens || 0; tot.output += u.output_tokens || 0;
    tot.cacheRead += u.cache_read_input_tokens || 0; tot.cacheWrite += w;
    const p = priceFor(msg.model);
    const cost = p ? ((u.input_tokens || 0) * p[0] + (u.output_tokens || 0) * p[1] + (u.cache_read_input_tokens || 0) * p[2]
      + (w - w1h) * p[0] * 1.25 + w1h * p[0] * 2) / 1e6 : null;
    if (cost == null) priced = false; else tot.cost += cost;
    if (agent) {
      const a = per.get(agent) || { id: agent, tokens: 0, cost: 0 };
      a.tokens += tokens;
      a.cost = a.cost == null || cost == null ? null : a.cost + cost;
      per.set(agent, a);
    }
  }
  tot.cost = priced ? Math.round(tot.cost * 10000) / 10000 : null;
  tot.agents = [...per.values()].map(a => {
    let desc = '';
    try { desc = JSON.parse(fs.readFileSync(path.join(path.dirname(transcriptPath), path.basename(transcriptPath, '.jsonl'), 'subagents', 'agent-' + a.id + '.meta.json'), 'utf8')).description || ''; }
    catch (e) { desc = ''; } // no meta file: match by id only
    return { id: a.id, desc, tokens: a.tokens, cost: a.cost == null ? null : Math.round(a.cost * 10000) / 10000 };
  });
  return tot;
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
  if (cfg.isOlder(h.version, cfg.version)) {
    // Our own server, from an older plugin version: stop it and report the port as free, so
    // main() starts this version's server and delivers the event to it.
    await call('POST', '/api/shutdown', null, token);
    throw Object.assign(new Error('replaced cockpit ' + h.version), { code: 'ECONNREFUSED' });
  }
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
  let usageRes;
  if (res && ev.kind === 'stop') {
    const u = readUsage(input.transcript_path);
    if (u) usageRes = await post(Object.assign({ kind: 'usage', sid: ev.sid, t: Date.now() }, u)).catch(e => e); // best effort; the stop already landed
  }
  const msg = res && MODE === 'tasks' && notice(res, usageRes);
  if (msg) process.stdout.write(JSON.stringify({ systemMessage: msg }));
  done();
}

// The line Claude Code shows the operator: the page opening or being reused, and a budget
// crossing this turn caused (#16). Either, both (joined), or null.
function notice(res, usageRes) {
  const open = res.opened ? 'Cockpit opened: ' + res.url
    : res.reused === 'switched' ? 'Cockpit: the open page switched to this session (' + res.url + ')'
    : res.reused === 'offered' ? 'Cockpit: the open page offers a link to this session (' + res.url + ')' : null;
  const budget = usageRes && usageRes.budget && usageRes.budget.text;
  return [open, budget].filter(Boolean).join(' · ') || null;
}

if (require.main === module) {
  setTimeout(done, 4000).unref(); // hard stop, whatever happens
  main().catch(done);
} else {
  module.exports = { normalize, redact, extractId, readUsage, priceFor, notice };
}
