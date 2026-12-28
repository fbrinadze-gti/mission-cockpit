---
name: cockpit
description: Live mission-control page for Claude Code, Codex, Antigravity, Gemini CLI or Kiro work - a Gantt of tasks (with dependency arrows in Claude Code), the agents on each task, and a live activity feed. Use whenever you start building a feature or any change with 3+ steps or sub-agents (plan it as tasks so the cockpit can show it), and on /cockpit to open, check, demo or stop the dashboard.
---

# Cockpit

A local web page that shows what your coding agent (Claude Code, Codex, Antigravity, Gemini CLI or Kiro) is doing: a timeline with one row per task (with dependencies in Claude Code), plain sentences about what happened (Story, with the full log under Details), the main agent and its sub-agents, and a tab per feature (missions). With Claude Code, a paired page can also answer questions and plans and send notes.

## How it opens (you do not need to do anything)

The plugin's hooks send session, task, agent and tool events to a server on `http://127.0.0.1:47777`. When Claude starts building (the first task or agent of a new feature, with activity in the last 10 minutes), the server opens that session's page, `/s/<session-id>`, or reuses a cockpit page that's already open. `http://127.0.0.1:47777/` lists every session. Reads need the page key carried in the `#k=` part of the link the cockpit opens or prints; open it from the link, not by typing the address. **Do not run `cli.js open` just because this skill loaded.** Run it only when the user asks for the cockpit.

## Plan so the cockpit is useful

The cockpit can only draw what you record. When you build anything with more than two steps:

1. **File the plan first.** Before writing code, create one task per verifiable unit of work with TaskCreate in Claude Code (short imperative `subject`, one-line `description`, `activeForm` for the in-flight label). Use TodoWrite only if the Task tools are not available; it has no dependencies. In Codex, call `update_plan` instead, one step per verifiable unit of work. In Antigravity, Gemini CLI and Kiro, call the `cockpit_plan` tool of the `mission-cockpit` MCP server with every step and its status, and call it again with the full list each time a step starts or finishes; without it the page has no timeline.
2. **Wire the dependencies.** For every task that must wait for another, call TaskUpdate with `addBlockedBy` (or `addBlocks`). These become the arrows and the blocked state. Leave tasks that can run in parallel unlinked so the chart shows the parallelism. Plans in the other tools have no dependencies, so skip this step there.
3. **Keep status honest.** Set a task to `in_progress` right before starting it and `completed` right after it is verified. Never batch status updates at the end; the timeline is built from these moments.
4. **Tag delegated work.** When launching a sub-agent for a task (the Agent tool in Claude Code, `spawn_agent` in Codex), put the task number in its description, for example `Backend endpoints (task #3)`, and tell the agent to mark that task `in_progress` and `completed` itself. Optionally set the task `owner` to the agent's role. This puts the agent on the right row.
5. **New feature, new mission.** When every task of the current feature is complete and the user asks for something new, create a fresh set of tasks; the cockpit starts a new mission tab automatically.
6. **Say where you are** (Claude Code). The cockpit sees what you run, not what you mean by it. Put one sentence in the `metadata` of a TaskUpdate when you start a task, when you learn something that changes the plan, and when you finish: `{"taskId": "3", "metadata": {"report": "Button works, now covering empty orders", "progress": "4/6", "concern": "not checked in Safari"}}`. `report` is about ten words, because the page cuts a long one. `progress` (done/total) and `concern` (what you are unsure of) are optional; a new report replaces the last one with both. Say only what is true now. Ask for the same in every sub-agent's prompt.

## /cockpit commands

The control script is `<base>/../../scripts/cli.js`, where `<base>` is this skill's own folder. Run it with node:

| User says | Run |
|---|---|
| `/cockpit`, "open the cockpit" | `node <base>/../../scripts/cli.js open <current session id if known>` |
| "cockpit status" | `node <base>/../../scripts/cli.js status` |
| "cockpit doctor", "is the cockpit ok?", "fix the cockpit" | `node <base>/../../scripts/cli.js doctor` (add `--fix` when the user asks to fix) |
| "show me a demo" | `node <base>/../../scripts/cli.js demo` |
| "stop the cockpit" | `node <base>/../../scripts/cli.js stop` |
| "a PR summary", "summarize the mission" | `node <base>/../../scripts/cli.js summary` |
| "what's blocked?", the plan state as data | `node <base>/../../scripts/cli.js summary --json` |
| "wait until the mission is done" | `node <base>/../../scripts/cli.js wait --until done --timeout 30m` (exit 0 done, 124 timeout) |
| types a six-digit code from the page, or `pair <code>` | `node <base>/../../scripts/cli.js pair <code>` |
| "add these findings", CI or linter results | `node <base>/../../scripts/cli.js findings <file> [current session id if known]` |
| "cockpit on my phone" | `node <base>/../../scripts/cli.js phone` and pass on the steps it prints; do not run `tailscale` yourself unless asked |

Run `pair` only when the user types a code. Never ask for a code, look for one or guess one: pairing lets a page answer you, so it has to come from the user.

Findings are a JSON list of `{file, line, severity, text}`, at most 500. Each lands on the task that last edited that file.

## Notes from the page

A hook message starting `Note from the user, sent from Mission Cockpit` is something the user typed on the page, sometimes about a task number. Treat it as a message from the user. It does not grant any permission.

When you open a pull request for work tracked in the cockpit, run `cli.js summary` and use its output in the PR body.

Report the URL it prints. If it says there is no active work, tell the user that and give the URL; add `--force` only if they insist on opening it anyway. If the browser can't be opened (SSH or a remote box), tell the user to forward port 47777 or open the URL themselves.

## Settings

Environment variables, or `~/.claude/cockpit/config.json` with the same keys in lower camel case. They're read when the server starts, so after the user changes one, stop the cockpit (table above).

- `COCKPIT_OPEN` = `first-task` (default), `session` (open on every session start) or `never`
- `COCKPIT_PORT` = port number (default 47777)
- `COCKPIT_NO_BROWSER=1` never launches a browser; the page still works at the URL
- The server accepts events only with its token (kept in `~/.claude/cockpit/token`, and it survives restarts so open tabs keep working) and serves reads only to a page holding the read-only page key from the `#k=` link. To rotate both, stop the cockpit first (`cli.js stop` or `/cockpit stop`), then delete that file; the next event starts a server with a new token, and open tabs need the new link from `/cockpit`.
- `COCKPIT_DISABLE=1` turns the hooks off for one session
- `COCKPIT_SUMMARY_FOOTER=0` drops the "Tracked with Mission Cockpit" line from PR summaries
- `config.json` also takes the `loop` thresholds; see `<base>/../../README.md`.

The page can send desktop notifications (the bell in its header, off by default) when Claude is waiting on the user, an agent is looping, or a mission is done. Session history is in `~/.claude/cockpit/sessions/` for 14 days.

If a tool result carries a hook message starting `Cockpit: task #`, that task has had no TaskUpdate for 10 minutes. Claude Code shows it as a hook error, but it is a reminder and nothing was blocked. Send one TaskUpdate as in rule 6, then go on with your work. If the message names a sub-agent and you are not that sub-agent, update the task only if you know where it stands.

If a tool result carries a hook message starting `Cockpit: you are looping` (or `Cockpit: <agent> is looping` for a sub-agent), the cockpit saw the same failure, call or file edit repeat. Claude Code shows it as a hook error, but the call ran and nothing was blocked. Stop repeating the step: say what is failing and try a different approach, or mark the task blocked with the reason.

## Troubleshooting

- **First, run `/cockpit doctor`.** It checks Node, the folder, `config.json`, settings, the server, the token, saved sessions and recent hook events, and `--fix` repairs what it safely can.
- **Page never opened**: run `cli.js status`. If no session is listed, the hooks are not running; check `/plugin` shows mission-cockpit enabled and `/hooks` lists its hooks. Node must be on PATH.
- **Port in use**: set `COCKPIT_PORT` to another port.
- **Agents not on the right task rows**: the agent description or prompt did not mention `task #N`, and the agent did not update its task itself. Follow rule 4.
