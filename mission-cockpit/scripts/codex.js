'use strict';
// Translate a Codex hook payload into the Claude-shaped payload hook.js normalize() reads. Pure; never throws.
// spawn_agent / update_plan input names are mapped defensively until a real capture pins them.
const path = require('path');

const STATUS = new Set(['pending', 'in_progress', 'completed']);
// Lazy: Task 4 makes hook.js require this file, so a top-level require would be circular.
const redact = s => (s == null ? s : require('./hook.js').redact(s));
const first = (...v) => v.find(x => typeof x === 'string' && x) || undefined;

function patchPaths(patch) {
  const out = [];
  const re = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
  let m;
  while ((m = re.exec(String(patch || '')))) if (m[1].trim()) out.push(m[1].trim());
  return out;
}

function fromCodex(input) {
  try {
    const i = { ...input };
    const ti = i.tool_input && typeof i.tool_input === 'object' ? i.tool_input : {};
    let more = 0;
    if (i.hook_event_name === 'PermissionRequest') {
      i.hook_event_name = 'Notification';
      i.notification_type = 'permission_prompt';
      i.message = 'Codex wants to run ' + (i.tool_name === 'exec_command' ? 'Bash' : i.tool_name || 'a tool') +
        (typeof ti.description === 'string' && ti.description ? ': ' + ti.description : '');
      return { input: i, more };
    }
    switch (i.tool_name) {
      case 'exec_command': i.tool_name = 'Bash'; break;
      case 'apply_patch': {
        const paths = patchPaths(ti.command);
        i.tool_name = 'Edit';
        i.tool_input = { ...ti };
        if (paths.length) { i.tool_input.file_path = path.resolve(i.cwd || '.', paths[0]); more = paths.length - 1; }
        break;
      }
      case 'update_plan':
        i.tool_name = 'TodoWrite';
        i.tool_input = { todos: (Array.isArray(ti.plan) ? ti.plan : []).filter(p => p && typeof p === 'object').map(p => { const step = typeof p.step === 'string' ? redact(p.step) : ''; return { content: step, status: STATUS.has(p.status) ? p.status : 'pending', activeForm: step }; }) };
        break;
      case 'spawn_agent': {
        const msg = first(ti.prompt, ti.message);
        i.tool_name = 'Agent';
        i.tool_input = { description: redact(first(ti.description, ti.name, msg && msg.split('\n')[0])), prompt: msg, subagent_type: first(ti.agent_type, ti.subagent_type) };
        break;
      }
    }
    return { input: i, more };
  } catch (_) { return { input, more: 0 }; }
}

module.exports = { fromCodex, patchPaths };
