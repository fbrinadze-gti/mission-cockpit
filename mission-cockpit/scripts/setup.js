'use strict';
// cli.js setup <antigravity|gemini|kiro> [--remove]: put this folder's hooks, MCP server and skill into the tool's
// own user-level config, or take them out again. Everything it adds is under the name "mission-cockpit".
const fs = require('fs');
const os = require('os');
const path = require('path');

const NAME = 'mission-cockpit';
const ROOT = path.join(__dirname, '..').split(path.sep).join('/');
const LABEL = { antigravity: 'Antigravity', gemini: 'Gemini CLI', kiro: 'Kiro' };
const MARK = '<!-- written by mission-cockpit setup -->';
const BACKUP = '.before-' + NAME;

// One string that means the same in sh, cmd.exe and PowerShell: every unusual character of the path is a JS escape.
// It swallows a missing folder, because Kiro may block a prompt on a hook that fails.
function command(tool) {
  const file = (ROOT + '/scripts/hook.js').replace(/[^\w ./:-]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return `node -e "try{require('${file}').run()}catch(e){}" -- --agent ${tool}` + (process.platform === 'win32' ? '' : ' || true');
}
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// The object at o[key], made if it isn't there. Anything else there is the user's, so stop.
function at(o, key) {
  if (o[key] === undefined) o[key] = {};
  if (!isObj(o[key])) throw new Error('"' + key + '" is not an object');
  return o[key];
}
// What setup wrote, told by its content and not by its name: a user's own "mission-cockpit" entry is theirs.
const ourHook = h => isObj(h) && typeof h.command === 'string' && /hook\.js'\)\.run\(\).* --agent \w/.test(h.command);
const ourServer = o => isObj(o.mcpServers) && isObj(o.mcpServers[NAME]) && Array.isArray(o.mcpServers[NAME].args) && o.mcpServers[NAME].args.includes('--plan');
const ourGroup = g => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(ourHook);

// Each target: has(o) says setup's part is in there, add(o) puts it in or renews it, remove(o) runs only when has(o).
const mcp = {
  has: ourServer,
  add: o => { at(o, 'mcpServers')[NAME] = { command: 'node', args: [ROOT + '/scripts/cli.js', 'mcp', '--plan'] }; },
  remove: o => { delete o.mcpServers[NAME]; if (!Object.keys(o.mcpServers).length) delete o.mcpServers; }
};

const antigravity = {
  has: o => isObj(o[NAME]) && Object.values(o[NAME]).some(l => Array.isArray(l) && l.some(h => ourHook(h) || ourGroup(h))),
  add(o) {
    const h = { type: 'command', command: command('antigravity'), timeout: 10 }; // seconds
    const off = isObj(o[NAME]) && o[NAME].enabled === false ? { enabled: false } : {}; // switched off by the user: stays off
    o[NAME] = { ...off, SessionStart: [h], PreInvocation: [h], PreToolUse: [{ matcher: '*', hooks: [h] }], PostToolUse: [{ matcher: '*', hooks: [h] }], Stop: [h] };
  },
  remove: o => { delete o[NAME]; }
};

const GEMINI_EVENTS = ['SessionStart', 'BeforeAgent', 'BeforeTool', 'AfterTool', 'AfterAgent', 'Notification', 'PreCompress', 'SessionEnd'];
const gemini = {
  has: o => ourServer(o) || (isObj(o.hooks) && Object.values(o.hooks).some(l => Array.isArray(l) && l.some(ourGroup))),
  add(o) {
    const hooks = at(o, 'hooks');
    for (const ev of GEMINI_EVENTS) {
      if (hooks[ev] !== undefined && !Array.isArray(hooks[ev])) throw new Error('"hooks.' + ev + '" is not a list');
      const hook = { name: NAME, type: 'command', command: command('gemini'), timeout: 10000 }; // milliseconds
      const list = hooks[ev] = hooks[ev] || [], g = list.find(ourGroup);
      if (g) g.hooks = g.hooks.map(h => (ourHook(h) ? hook : h)); else list.push({ hooks: [hook] });
    }
    mcp.add(o);
  },
  remove(o) {
    if (ourServer(o)) mcp.remove(o);
    if (!isObj(o.hooks)) return;
    for (const ev of Object.keys(o.hooks)) {
      if (!Array.isArray(o.hooks[ev]) || !o.hooks[ev].some(ourGroup)) continue;
      for (const g of o.hooks[ev].filter(ourGroup)) g.hooks = g.hooks.filter(h => !ourHook(h));
      o.hooks[ev] = o.hooks[ev].filter(g => !(isObj(g) && Array.isArray(g.hooks) && !g.hooks.length));
      if (!o.hooks[ev].length) delete o.hooks[ev];
    }
    if (!Object.keys(o.hooks).length) delete o.hooks;
  }
};

const kiroHooks = triggers => ({
  whole: true, // the file itself is ours
  has: o => Array.isArray(o.hooks) && o.hooks.some(h => isObj(h) && ourHook(h.action)),
  add(o) {
    const old = Array.isArray(o.hooks) ? o.hooks : [];
    o.version = 'v1';
    o.hooks = triggers.map(t => {
      const name = NAME + ' ' + t, off = old.some(h => isObj(h) && h.name === name && h.enabled === false) ? { enabled: false } : {};
      return { name, trigger: t, action: { type: 'command', command: command('kiro') }, timeout: 10, ...off }; // seconds
    });
  },
  remove: o => { for (const k of Object.keys(o)) delete o[k]; }
});

const TARGETS = {
  antigravity: [['.gemini/config/hooks.json', antigravity], ['.gemini/config/mcp_config.json', mcp]],
  gemini: [['.gemini/settings.json', gemini]],
  // Two files: a Kiro that doesn't know the newer events must still load the first.
  kiro: [
    ['.kiro/hooks/mission-cockpit.json', kiroHooks(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'])],
    ['.kiro/hooks/mission-cockpit-more.json', kiroHooks(['PermissionRequest', 'PreCompact', 'SessionEnd'])],
    ['.kiro/settings/mcp.json', mcp]
  ]
};
const SKILLS = { antigravity: '.gemini/config/skills', gemini: '.gemini/skills', kiro: '.kiro/skills' };

const read = f => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
// Written in place, so a linked dotfile stays a link. The copy beside it is the file as it was without us.
function write(file, before, after, had) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before !== null && !had) fs.copyFileSync(file, file + BACKUP);
  fs.writeFileSync(file, after);
}

// Change one JSON file. Returns what happened, in words; throws when the file is not ours to touch.
function edit(file, t, remove) {
  const before = read(file);
  let o = {};
  if (before !== null && before.trim()) {
    try { o = JSON.parse(before); } catch (_) { throw new Error('it is not plain JSON'); }
    if (!isObj(o)) throw new Error('it is not a JSON object');
  }
  const was = JSON.stringify(o), had = t.has(o);
  if (remove && !had) return 'unchanged';
  (remove ? t.remove : t.add)(o);
  if (JSON.stringify(o) === was) return 'unchanged';
  if (remove && !Object.keys(o).length) {
    if (!fs.existsSync(file + BACKUP)) { fs.unlinkSync(file); return 'removed'; }
    if (t.whole) { fs.renameSync(file + BACKUP, file); return 'put back'; }
  }
  write(file, before, JSON.stringify(o, null, 2) + '\n', had);
  return 'updated';
}

function skill(file, remove) {
  const before = read(file);
  if (remove) {
    if (before === null || !before.includes(MARK)) return 'unchanged';
    if (fs.existsSync(file + BACKUP)) { fs.renameSync(file + BACKUP, file); return 'put back'; }
    fs.unlinkSync(file);
    try { fs.rmdirSync(path.dirname(file)); } catch (_) {} // something else is in there
    return 'removed';
  }
  const text = fs.readFileSync(path.join(ROOT, 'skills/cockpit/SKILL.md'), 'utf8').split('<base>/../../scripts/cli.js').join('"' + ROOT + '/scripts/cli.js"').split('<base>/../..').join(ROOT).trimEnd() + '\n\n' + MARK + '\n';
  if (before === text) return 'unchanged';
  write(file, before, text, before !== null && before.includes(MARK));
  return 'updated';
}

function cli(argv, home = os.homedir()) {
  const remove = argv.includes('--remove'), tool = argv.find(a => Object.prototype.hasOwnProperty.call(TARGETS, a));
  if (!tool) { console.log('Usage: node cli.js setup <antigravity | gemini | kiro> [--remove]'); return 1; }
  let failed = 0;
  const step = (file, run, byHand) => {
    try { console.log('  ' + run() + ': ' + file); }
    catch (e) {
      failed++;
      console.log('  left alone: ' + file + ' (' + e.message + ')');
      if (byHand) console.log('  ' + (remove ? 'Take this out of it by hand:' : 'Add this to it by hand:') + '\n' + byHand());
    }
  };
  console.log((remove ? 'Removing Mission Cockpit from ' : 'Setting up Mission Cockpit for ') + LABEL[tool]);
  for (const [rel, t] of TARGETS[tool]) {
    const file = path.join(home, rel);
    step(file, () => edit(file, t, remove), () => { const o = {}; t.add(o); return JSON.stringify(o, null, 2); });
  }
  const file = path.join(home, SKILLS[tool], 'cockpit', 'SKILL.md');
  step(file, () => skill(file, remove));
  if (failed) console.log('Not finished: see the ' + (failed === 1 ? 'file' : 'files') + ' left alone above.');
  else console.log('Restart ' + LABEL[tool] + (remove ? '.' : ', then ask it to build something with a few steps. Keep this folder where it is: ' + ROOT));
  return failed ? 1 : 0;
}

module.exports = { cli, command };
