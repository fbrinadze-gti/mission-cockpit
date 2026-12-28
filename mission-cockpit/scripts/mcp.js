// Read-only MCP server on stdio (`cli.js mcp`, #87): newline-delimited JSON-RPC 2.0, no dependencies.
// Implements MCP protocol version 2025-11-25 (tools only), checked against the spec's lifecycle and tools pages.
// Stdout carries JSON-RPC only; diagnostics go to stderr. Sessions are read from disk on every call.
'use strict';
const readline = require('readline');
const cfg = require('./config');
const Core = require('../web/core.js');

const LATEST = '2025-11-25';
const SUPPORTED = [LATEST, '2025-06-18', '2025-03-26', '2024-11-05'];
const SESSION = { type: 'string', description: 'Session id. Default: the newest session started in the server folder.' };
const TOOLS = [
  { name: 'cockpit_status', description: 'Current mission: label, state, done/total tasks, and whether Claude is waiting for you.',
    inputSchema: { type: 'object', properties: { sessionId: SESSION } } },
  { name: 'cockpit_blocked_tasks', description: 'Tasks in the current mission that are blocked, stalled or looping, each with a recovery prompt.',
    inputSchema: { type: 'object', properties: { sessionId: SESSION } } },
  { name: 'cockpit_mission_summary', description: 'Markdown report of a mission (default: the current one).',
    inputSchema: { type: 'object', properties: { sessionId: SESSION, mission: { type: 'integer', description: 'Mission number.' } } } }
].map(t => Object.assign(t, { annotations: { readOnlyHint: true } }));

// Offered only to agents with no to-do list of their own (`mcp --plan`, written by setup.js). It stores nothing:
// the agent's hook sees the call, with its session, and agents.js reads the plan from it.
const PLAN = { name: 'cockpit_plan', description: 'Show your plan on the user\'s Mission Cockpit page. Send the full list of steps every time: when you make the plan, when you start a step and when you finish one.',
  inputSchema: { type: 'object', required: ['steps'], properties: { steps: { type: 'array', items: { type: 'object', required: ['step', 'status'], properties: {
    step: { type: 'string', description: 'One short sentence.' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } } } } } },
  annotations: { readOnlyHint: true } };
if (process.argv.includes('--plan')) TOOLS.push(PLAN);

const text = (s, isError) => Object.assign({ content: [{ type: 'text', text: s }] }, isError ? { isError: true } : {});

function runTool(name, args) {
  if (name === PLAN.name) return Array.isArray(args.steps) ? text('Plan received: ' + args.steps.length + ' steps.') : text('steps must be a list of {step, status}.', true);
  const { pickSession } = require('./cli.js'); // cli.js only runs main() as the entry script
  const pick = pickSession(typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : undefined, process.cwd());
  if (pick.error) return text(pick.error.split('\n')[0], true);
  const st = Core.replay(pick.events, cfg.coreOpts), now = Date.now();
  if (!st.missions.length) return text('No mission in this session yet.', true);
  if (name === 'cockpit_mission_summary') {
    const md = Core.missionReport(st, args.mission == null ? undefined : args.mission, { footer: cfg.summaryFooter });
    return md ? text(md) : text('No mission ' + args.mission + ' in this session (it has ' + st.missions.length + ').', true);
  }
  const v = Core.stateView(st, now), cur = v.missions.find(x => x.n === v.mission);
  if (name === 'cockpit_status') {
    return text('Mission ' + cur.n + ': ' + cur.label + '\nState: ' + cur.state + '\nTasks: ' + cur.done + '/' + cur.total + ' done\n' +
      (v.waiting ? 'Claude is waiting: ' + v.waiting.text : 'Claude is not waiting.'));
  }
  const byId = new Map(Core.missionTasks(st, v.mission).map(tk => [tk.id, tk]));
  const rows = v.tasks.filter(t => t.blocked || t.stalled || t.looping)
    .map(t => '#' + t.id + ' ' + t.subject + '\n' + Core.recoveryPrompt(st, byId.get(t.id), now));
  return text(rows.length ? rows.join('\n\n') : 'No blocked, stalled or looping tasks in mission ' + cur.n + '.');
}

function handle(msg) { // a result, or throws {code, message}
  const p = msg.params || {};
  switch (msg.method) {
    case 'initialize':
      return { protocolVersion: SUPPORTED.includes(p.protocolVersion) ? p.protocolVersion : LATEST,
        capabilities: { tools: {} }, serverInfo: { name: 'mission-cockpit', version: cfg.version } };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'tools/call':
      if (!TOOLS.some(t => t.name === p.name)) throw { code: -32602, message: 'Unknown tool: ' + p.name };
      try { return runTool(p.name, p.arguments || {}); }
      catch (e) { console.error('cockpit mcp: ' + e.stack); return text('Could not read the session.', true); }
    default: throw { code: -32601, message: 'Method not found: ' + msg.method };
  }
}

function run() {
  const send = o => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, o)) + '\n');
  readline.createInterface({ input: process.stdin }).on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch (_) { return send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
      return send({ id: msg && msg.id != null ? msg.id : null, error: { code: -32600, message: 'Invalid request' } });
    }
    if (msg.id == null) return; // a notification: no reply
    try { send({ id: msg.id, result: handle(msg) }); }
    catch (e) { send({ id: msg.id, error: { code: e.code || -32603, message: e.message || 'Internal error' } }); }
  });
}

module.exports = { run };
