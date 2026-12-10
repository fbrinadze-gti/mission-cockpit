---
name: cockpit
description: Live mission-control page for Claude Code work - a Gantt of tasks with dependency arrows, the agents on each task, and a live activity feed. Use whenever you start building a feature or any change with 3+ steps or sub-agents (plan it as tasks so the cockpit can show it), and on /cockpit to open, check, demo or stop the dashboard.
---

# Cockpit

A local web page that shows what Claude Code is doing, like a command-and-control screen:

- **Flight plan**: every task as a Gantt bar on a live timeline, with arrows for dependencies, a NOW line, and forecast bars for work not started yet. Blocked tasks are outlined in red.
- **Crew**: the main agent and every sub-agent, what task each one is on, how long it has run, and its last action.
- **Comms**: a live feed of prompts, task changes, agent launches and tool calls.
- **Missions**: each feature you build in a session is a mission, with its own tab: ✓ when every task is done, 🚀 for the one in flight.

## How it opens (you do not need to do anything)

This plugin's hooks send every session, task, agent and tool event to a small server on `http://127.0.0.1:47777`. When Claude starts building (the first task or agent of a new feature), the server opens the session's page in the browser. Each Claude Code session gets its own page (`/s/<session-id>`). If the page is already open, it switches to the new mission instead of opening another tab. When a new session starts while a cockpit page is open on another one, no new window opens: a page whose session has ended moves to the new session, and any other page offers a link to it. The hook then reports "the open page switched to this session" or "offers a link". All sessions are listed at `http://127.0.0.1:47777/`.

The page only ever opens while there is active work: a running sub-agent, or a pending or in-progress task in the current feature, with activity in the last 10 minutes. **Do not run `cli.js open` just because this skill loaded.** Run it only when the user asks for the cockpit.

## Plan so the cockpit is useful

The cockpit can only draw what you record. When you build anything with more than two steps:

1. **File the plan first.** Before writing code, create one task per verifiable unit of work with TaskCreate (short imperative `subject`, one-line `description`, `activeForm` for the in-flight label). Use TodoWrite only if the Task tools are not available; it has no dependencies.
2. **Wire the dependencies.** For every task that must wait for another, call TaskUpdate with `addBlockedBy` (or `addBlocks`). These become the arrows and the blocked state. Leave tasks that can run in parallel unlinked so the chart shows the parallelism.
3. **Keep status honest.** Set a task to `in_progress` right before starting it and `completed` right after it is verified. Never batch status updates at the end; the timeline is built from these moments.
4. **Tag delegated work.** When launching a sub-agent for a task, put the task number in its description, for example `Backend endpoints (task #3)`, and tell the agent to mark that task `in_progress` and `completed` itself. Optionally set the task `owner` to the agent's role. This puts the agent on the right row.
5. **New feature, new mission.** When every task of the current feature is complete and the user asks for something new, create a fresh set of tasks; the cockpit starts a new mission tab automatically.

## /cockpit commands

The control script is two folders up from this skill's base directory: `<base>/../../scripts/cli.js`. Run it with node:

| User says | Run |
|---|---|
| `/cockpit`, "open the cockpit" | `node <base>/../../scripts/cli.js open <current session id if known>` |
| "cockpit status" | `node <base>/../../scripts/cli.js status` |
| "show me a demo" | `node <base>/../../scripts/cli.js demo` |
| "stop the cockpit" | `node <base>/../../scripts/cli.js stop` |
| "a PR summary", "summarize the mission" | `node <base>/../../scripts/cli.js summary` |

When you open a pull request for work tracked in the cockpit, run `cli.js summary` and use its output in the PR body.

Report the URL it prints. If it says there is no active work, tell the user that and give the URL; add `--force` only if they insist on opening it anyway. If the browser can't be opened (SSH or a remote box), tell the user to forward port 47777 or open the URL themselves.

## Settings

Environment variables, or `~/.claude/cockpit/config.json` with the same keys in lower camel case:

- `COCKPIT_OPEN` = `first-task` (default), `session` (open on every session start) or `never`
- `COCKPIT_PORT` = port number (default 47777)
- `COCKPIT_NO_BROWSER=1` never launches a browser; the page still works at the URL
- `COCKPIT_DISABLE=1` turns the hooks off for one session
- `COCKPIT_SUMMARY_FOOTER=0` drops the "Tracked with Mission Cockpit" line from PR summaries
- `COCKPIT_BUDGET_COST` / `COCKPIT_BUDGET_TOKENS` = a default budget (dollars / tokens) for every new mission. In `config.json` these are `budget.missionCost` and `budget.missionTokens`, with `budget.warnAt` (default 0.8) for the amber line, and `loop` holds the loop thresholds (`edits` 6 in `editMinutes` 10, `fails` 3, `repeats` 4)

The budget can be set or cleared from the page (✎ in the Budget box). When a turn crosses the warning line (80% by default) or the budget itself, the Stop hook shows the user a one-line "Cockpit: mission N …" note in Claude Code (you don't receive it). A budget warns but never stops work. Settings are read when the server starts, so after the user changes them, stop the cockpit (see the table above).

Session history is kept in `~/.claude/cockpit/sessions/` for 14 days. The server listens on 127.0.0.1 only, accepts events only with its per-run token (`~/.claude/cockpit/token`), apart from budget changes from the cockpit page itself, masks obvious secrets in shell commands, and shuts itself down after 8 quiet hours.

## Troubleshooting

- **Page never opened**: run `cli.js status`. If no session is listed, the hooks are not running; check `/plugin` shows mission-cockpit enabled and `/hooks` lists its hooks. Node must be on PATH.
- **Port in use**: set `COCKPIT_PORT` to another port.
- **Agents not on the right task rows**: the agent description or prompt did not mention `task #N`, and the agent did not update its task itself. Follow rule 4.
