'use strict';
// Translate Antigravity, Gemini CLI and Kiro hook payloads into the Claude-shaped payload hook.js normalize() reads.
// Never throws. Returns null for an event the cockpit has no use for.
// Written from the published docs (read 2026-12-28), not from captured payloads: COCKPIT_CAPTURE=1 records the real ones.
//   https://antigravity.google/docs/hooks   https://geminicli.com/docs/hooks/reference   https://kiro.dev/docs/hooks
const crypto = require('crypto');
const path = require('path');

const { APPS } = require('../web/core.js');
const STATUS = new Set(['pending', 'in_progress', 'completed']);
// Lazy, as in codex.js: hook.js requires this file.
const redact = s => (s == null ? s : require('./hook.js').redact(s));
const str = (...v) => v.find(x => typeof x === 'string' && x) || undefined;
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// Each tool's own name for a call -> Claude's. Older names are kept beside the current ones.
const TOOLS = {
  antigravity: { run_command: 'Bash', write_file: 'Write', write_to_file: 'Write', edit_file: 'Edit', replace_file_content: 'Edit', multi_replace_file_content: 'Edit',
    read_file: 'Read', view_file: 'Read', search_web: 'WebSearch', read_url_content: 'WebFetch', invoke_subagent: 'Agent', ask_question: 'AskUserQuestion' },
  gemini: { run_shell_command: 'Bash', write_file: 'Write', replace: 'Edit', read_file: 'Read', glob: 'Glob', grep_search: 'Grep', search_file_content: 'Grep',
    google_web_search: 'WebSearch', web_fetch: 'WebFetch', invoke_agent: 'Agent', write_todos: 'TodoWrite', ask_user: 'AskUserQuestion' },
  kiro: { execute_bash: 'Bash', execute_pwsh: 'Bash', execute_cmd: 'Bash', shell: 'Bash', fs_write: 'Write', write: 'Write', fs_append: 'Edit', str_replace: 'Edit',
    read_file: 'Read', fs_read: 'Read', read: 'Read', grep_search: 'Grep', file_search: 'Glob', remote_web_search: 'WebSearch', web_search: 'WebSearch', web_fetch: 'WebFetch', invoke_sub_agent: 'Agent' }
};
const GEMINI_EVENTS = { BeforeAgent: 'UserPromptSubmit', AfterAgent: 'Stop', BeforeTool: 'PreToolUse', AfterTool: 'PostToolUse', PreCompress: 'PreCompact' };

// [{step|description, status}] -> Claude's todos. A cancelled step is off the list; anything unknown is still to do.
function todos(list) {
  return (Array.isArray(list) ? list : []).filter(p => p && typeof p === 'object' && p.status !== 'cancelled').map(p => {
    const step = redact(str(p.step, p.description, p.content)) || '';
    return { content: step, status: STATUS.has(p.status) ? p.status : 'pending', activeForm: step };
  });
}

// The arguments under Claude's names, whichever spelling the tool used.
function args(name, a, cwd) {
  switch (name) {
    case 'Bash': return { command: str(a.command, a.CommandLine) };
    case 'Read': case 'Write': case 'Edit': {
      const f = str(a.file_path, a.path, a.Path, a.TargetFile, a.AbsolutePath);
      return { file_path: f && path.resolve(cwd || '.', f) };
    }
    case 'Grep': return { pattern: str(a.pattern, a.query), path: str(a.dir_path, a.path) };
    case 'Glob': return { pattern: str(a.pattern, a.query) };
    case 'WebSearch': return { query: str(a.query) };
    case 'WebFetch': return { url: str(a.url, a.Url) || (/https?:\/\/[^\s"'<>]+/.exec(str(a.prompt) || '') || [])[0] };
    case 'TodoWrite': return { todos: todos(a.todos) };
    case 'Agent': {
      // ponytail: Antigravity can launch several in one call; the page shows the first and says how many more.
      const all = Array.isArray(a.Subagents) ? a.Subagents : [], s = obj(all.length ? all[0] : a), prompt = str(s.prompt, s.Prompt);
      const desc = str(s.description, s.Role, prompt && prompt.split('\n')[0]);
      return { description: desc && redact(desc) + (all.length > 1 ? ' (+' + (all.length - 1) + ' more)' : ''), prompt, subagent_type: str(s.agent_name, s.TypeName, s.name) };
    }
  }
  return a;
}

// What went wrong, or null. The tools report a failed command in different places.
function failure(name, r, error) {
  if (typeof error === 'string' && error) return error;
  const o = obj(r), e = o.error;
  if (e) return typeof e === 'string' ? e : str(obj(e).message) || 'failed';
  if (o.success === false) return 'failed';
  if (name !== 'Bash') return null;
  const code = o.exit_code != null ? o.exit_code : o.exit_status;
  if (Number(code) > 0) return 'exit code ' + Number(code);
  const text = typeof r === 'string' ? r : typeof o.llmContent === 'string' ? o.llmContent : '';
  // Antigravity says it on the first line, Gemini CLI on one of the last: the same words in between are the command's own output.
  const m = /^Command exited with code ([1-9]\d*)/.exec(text) || /^Exit Code: ([1-9]\d*)/m.exec(text.trimEnd().split('\n').slice(-3).join('\n'));
  return m ? 'exit code ' + m[1] : null;
}

function translate(agent, raw) {
  const i = { ...raw };
  let child = false;
  if (agent === 'antigravity') {
    const call = obj(raw.toolCall), root = str(raw.rootConversationId);
    child = !!root && root !== raw.conversationId; // a sub-agent's own conversation
    i.session_id = root || str(raw.conversationId);
    i.cwd = str(raw.cwd, Array.isArray(raw.workspacePaths) ? raw.workspacePaths[0] : '');
    i.hook_event_name = raw.hookEventName;
    i.tool_name = call.name; i.tool_input = call.args; i.tool_use_id = str(call.id);
    i.tool_response = raw.result;
    if (raw.hookEventName === 'PreInvocation') { // before every model call, so mostly the same prompt again
      if (!str(raw.lastUserInput)) return null;
      i.hook_event_name = 'UserPromptSubmit'; i.prompt = raw.lastUserInput;
      i.again = raw.invocationNum !== 0;
    }
  } else {
    if (agent === 'gemini') i.hook_event_name = GEMINI_EVENTS[raw.hook_event_name] || raw.hook_event_name;
    if (raw.tool_response === undefined) i.tool_response = raw.tool_result;
    // Kiro documents this variable for the prompt, and stdin only in part.
    if (agent === 'kiro' && raw.hook_event_name === 'UserPromptSubmit') i.prompt = str(raw.prompt, process.env.USER_PROMPT);
  }
  // A sub-agent's turn is not the session's: only its calls count.
  if (child && !/^(Pre|Post)ToolUse$/.test(i.hook_event_name)) return null;

  if (i.hook_event_name === 'PermissionRequest' || (agent === 'gemini' && i.hook_event_name === 'Notification')) {
    const own = TOOLS[agent][raw.tool_name] || str(raw.tool_name);
    i.message = i.hook_event_name === 'PermissionRequest' ? APPS[agent] + ' wants to run ' + (own || 'a tool') : str(raw.message) || APPS[agent] + ' needs your answer';
    if (i.hook_event_name === 'Notification' && raw.notification_type !== 'ToolPermission') return null;
    i.hook_event_name = 'Notification'; i.notification_type = 'permission_prompt';
    return i;
  }
  if (!/^(Pre|Post)ToolUse$/.test(i.hook_event_name)) return i;

  let name = str(i.tool_name), a = i.tool_input;
  if (!name) return null;
  if (agent === 'antigravity' && name === 'call_mcp_tool') {
    const c = obj(a);
    name = 'mcp__' + (str(c.ServerName) || 'server') + '__' + (str(c.ToolName) || 'tool');
    a = c.Arguments;
  }
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch (_) {} }
  a = obj(a);
  if (/(^|[^a-z])cockpit_plan$/.test(name)) { // our own MCP tool: the plan is in the call
    if (child || !Array.isArray(a.steps)) return null;
    i.tool_name = 'TodoWrite'; i.tool_input = { todos: todos(a.steps) };
    return i;
  }
  const own = Object.prototype.hasOwnProperty.call(TOOLS[agent], name) && TOOLS[agent][name];
  i.tool_name = own || name.replace(/^mcp_([^_]+)_(?=[^_])/, 'mcp__$1__');
  i.tool_input = own ? args(own, a, i.cwd) : a;
  // Antigravity doesn't say whether this comes back at the launch or at the end, so the end of the turn ends the agent.
  if (agent === 'antigravity' && own === 'Agent' && i.hook_event_name === 'PostToolUse') return null;
  // No call id: the same call before and after gets the same one, which is what pairs its start and end.
  if (!str(i.tool_use_id)) i.tool_use_id = crypto.createHash('sha1').update(name + JSON.stringify(a)).digest('hex').slice(0, 12);
  if (i.hook_event_name === 'PostToolUse') {
    const why = failure(own, i.tool_response, raw.error);
    if (why) { i.hook_event_name = 'PostToolUseFailure'; i.error = why; }
  }
  return i;
}

function fromAgent(agent, raw) {
  try { return translate(agent, obj(raw)); } catch (_) { return null; }
}

module.exports = { fromAgent };
