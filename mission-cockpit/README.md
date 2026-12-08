# Mission Cockpit for Claude Code

A live command-and-control page for Claude Code. When Claude starts building something, your browser opens a cockpit for that session that shows:

- **Flight plan**: a Gantt chart of every task on a live timeline, with dependency arrows, a NOW line, forecast bars for work not started, and blocked tasks outlined in red. Hover a task to light up everything upstream and downstream of it.
- **Crew**: the main agent and every sub-agent, the task each one is on, run time and last action.
- **Comms**: a live feed of prompts, task changes, agent launches and tool calls.
- **KPIs**: tasks, done, in flight, blocked, ready, active agents, tool calls, files changed.
- **Missions**: each new feature in a session gets its own tab. `http://127.0.0.1:47777/` lists every session.

## Install

Needs Node 18 or later on your PATH (Claude Code already needs it). Unzip this folder anywhere, then in Claude Code:

```
/plugin marketplace add /path/to/cockpit-marketplace
/plugin install mission-cockpit@mission-cockpit-local
```

Restart Claude Code. To try it without installing: `claude --plugin-dir /path/to/cockpit-marketplace/mission-cockpit`.

See it right away with a scripted demo session:

```
node /path/to/cockpit-marketplace/mission-cockpit/scripts/cli.js demo
```

## How it works

```
Claude Code ──hooks──▶ scripts/hook.js ──POST──▶ scripts/server.js (127.0.0.1:47777) ──SSE──▶ web/index.html
                                                     │
                                                     └── opens the browser on the first task or agent of a feature
```

- `hooks/hooks.json` listens to SessionStart, UserPromptSubmit, Pre/PostToolUse (TaskCreate, TaskUpdate, TodoWrite, Agent), SubagentStart/Stop, Stop and SessionEnd. A separate async hook records every other tool call for the activity feed, so it never slows Claude down.
- `scripts/hook.js` turns each hook payload into a small event and posts it. It starts the server if it isn't running, and always exits 0 so it can never block Claude.
- `scripts/server.js` keeps one event log per session, saves it to `~/.claude/cockpit/sessions/`, streams it to open pages, and opens the browser. If the page is already open it switches to the new mission instead of opening another tab.
- `web/core.js` turns events into state. The server and the page both use it, so they always agree.
- `skills/cockpit/SKILL.md` teaches Claude to plan in tasks with dependencies, keep status current and tag agents with task numbers, which is what makes the chart rich. It also handles `/cockpit` (open, status, demo, stop).

## Settings

Environment variables, or `~/.claude/cockpit/config.json` (`{"open":"session","port":47778}`):

| Setting | Values |
|---|---|
| `COCKPIT_OPEN` | `first-task` (default), `session`, `never` |
| `COCKPIT_PORT` | default `47777` |
| `COCKPIT_NO_BROWSER=1` | never launch a browser |
| `COCKPIT_DISABLE=1` | turn the hooks off for this session |

## Privacy and safety

Local only: the server binds to 127.0.0.1, only accepts events carrying an `x-cockpit` header (a web page can't send it), masks obvious secrets in shell commands, keeps 14 days of history and stops after 8 quiet hours. Nothing leaves your machine.

## Commands

```
node scripts/cli.js open [sessionId]   # open the page
node scripts/cli.js status             # list sessions and URLs
node scripts/cli.js demo               # play a demo session
node scripts/cli.js stop               # stop the server
```
