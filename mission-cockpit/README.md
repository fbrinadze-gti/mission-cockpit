# Mission Cockpit for Claude Code

A live command-and-control page for Claude Code. When Claude starts building something, your browser opens a cockpit for that session that shows:

- **Flight plan**: a Gantt chart of every task on a live timeline, with dependency arrows, a NOW line, forecast bars for work not started, and blocked tasks outlined in red. The critical path is outlined in cyan, with an ETA in the header. Hover a task to light up everything upstream and downstream of it; click it to see the files it read and edited.
- **Crew**: the main agent and every sub-agent, the task each one is on, run time, last action, and tokens and cost.
- **Comms**: a live feed of prompts, task changes, agent launches and tool calls.
- **KPIs**: tasks, done, in flight, blocked, stalled, ready, active agents, tool calls, files changed, tokens and cost.
- **Signals**: a "waiting on you" banner during permission prompts, red markers for failures and violet ones for context compaction.
- **Replay**: play any recorded session back from the start.
- **Light theme**: follows the system setting; the ☀/☾ header button overrides it.
- **Missions**: each new feature in a session gets its own tab. `http://127.0.0.1:47777/` lists every session.

## Install

Needs Node 18 or later on your PATH (Claude Code already needs it). In Claude Code:

```
/plugin marketplace add fbrinadze-gti/mission-cockpit
/plugin install mission-cockpit@mission-cockpit-local
```

Restart Claude Code. To see it right away, run `/cockpit demo` or `node scripts/cli.js demo` from this folder.

Full docs, screenshots and a live demo: https://github.com/fbrinadze-gti/mission-cockpit

## How it works

```
Claude Code ──hooks──▶ scripts/hook.js ──POST──▶ scripts/server.js (127.0.0.1:47777) ──SSE──▶ web/index.html
                                                     │
                                                     └── opens the browser on the first task or agent of a feature
```

- `hooks/hooks.json` listens to SessionStart, UserPromptSubmit, Pre/PostToolUse (TaskCreate, TaskUpdate, TodoWrite, Agent), SubagentStart/Stop, Stop and SessionEnd. Separate async hooks record every other tool call, failed tool calls, blocking notifications and context compaction, so they never slow Claude down. On Stop the hook adds up token usage from the transcript.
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
| `COCKPIT_SUMMARY_FOOTER=0` | drop the "Tracked with Mission Cockpit" line from PR summaries |

## Privacy and safety

Local only: the server binds to 127.0.0.1, only accepts events carrying an `x-cockpit` header (a web page can't send it), masks obvious secrets in shell commands, keeps 14 days of history and stops after 8 quiet hours. Nothing leaves your machine.

## Commands

```
node scripts/cli.js open [sessionId]   # open the page (only with active work)
node scripts/cli.js open [id] --force  # open it even when idle
node scripts/cli.js status             # list sessions and URLs
node scripts/cli.js demo               # play a demo session
node scripts/cli.js stop               # stop the server
node scripts/cli.js summary [id] [--mission N]  # a mission as Markdown for a PR body
```

The **COPY SUMMARY** button in the page header copies the same Markdown.
