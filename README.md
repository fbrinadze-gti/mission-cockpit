<div align="center">

<img src="mission-cockpit/.claude-plugin/icon.png" width="96" alt="Mission Cockpit icon">

# Mission Cockpit

**Mission control for Claude Code.** See every task, dependency and sub-agent on a live Gantt chart that opens the moment Claude starts building.

[![CI](https://github.com/fbrinadze-gti/mission-cockpit/actions/workflows/ci.yml/badge.svg)](https://github.com/fbrinadze-gti/mission-cockpit/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/fbrinadze-gti/mission-cockpit?color=4fd1ff)](https://github.com/fbrinadze-gti/mission-cockpit/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-3ee08f.svg)](LICENSE)
[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-ffb347.svg)](#install)
![Node 18+](https://img.shields.io/badge/node-%E2%89%A518-4fd1ff.svg)
![Zero dependencies](https://img.shields.io/badge/dependencies-0-a78bfa.svg)

[**Live demo**](https://fbrinadze-gti.github.io/mission-cockpit/) · [Install](#install) · [How it works](#how-it-works) · [Team board](#team-board-opt-in) · [Settings](#settings) · [FAQ](#faq)

<img src="docs/media/demo.gif" alt="Mission Cockpit playing a build session: tasks turn green on a Gantt chart while sub-agents pick up work in parallel" width="100%">

</div>

## Why

Claude Code can plan a feature, fan it out to five sub-agents and finish while you get coffee. The terminal shows you a scrolling wall of text. You can't easily tell:

- what's done, what's running and what's stuck,
- which agent is working on what,
- what is waiting on what.

Mission Cockpit turns that into one screen you can glance at, like a flight controller's console.

## Features

<table>
<tr>
<td width="58%"><img src="docs/media/flight-plan.png" alt="Flight plan Gantt chart with dependency arrows, plan-vs-actual ghosts and the verdict in the header"></td>
<td>

### 🛰 Flight plan
A Gantt chart of every task on a live timeline.
- Arrows for every dependency
- A **NOW** line and forecast bars for work not started
- Blocked tasks outlined in red, and **stalled** ones flagged when nothing has happened for 5 minutes
- Marks on the row of the task whose agent caused them: red where a tool call or sub-agent failed or a budget ran over, amber where an agent started looping or a budget reached its warning line, violet where Claude Code compacted the context
- The **critical path** (the chain that decides when the mission ends) underlined in cyan, and an **ETA** in the header
- Hover a task, or Tab to it, to light up its whole chain; **click** it or press Enter to see the files it read and edited
- **Plan vs. actual:** once a mission is done, each task's forecast appears as a dashed ghost behind what really happened, with the difference, and the header compares the finish with the ETA at the start
- **AGENTS view:** switch to one lane per agent, with its busy time, idle gaps, tasks and marks, and a strip showing how many agents were busy at once

</td>
</tr>
<tr>
<td colspan="2"><img src="docs/media/agents-view.png" alt="The AGENTS view: one lane per agent with busy time, idle gaps and marks, a busy-at-once strip, and the plan vs. actual verdict in the header"></td>
</tr>
<tr>
<td><img src="docs/media/crew.png" alt="Crew panel listing sub-agents and their tasks"></td>
<td>

### 👩‍🚀 Crew
The main agent and every sub-agent: the task it's on, how long it's been running, its last action, its tool-call count, and its tokens and cost.

### 📡 Comms
A live, color-coded feed of prompts, task changes, agent launches and tool calls.

### 🗂 Missions
Each feature you build in a session gets its own tab: ✓ once every task is done, 🚀 for the one in flight. All sessions are listed at `localhost:47777`.

### ⚠ Waiting on you
When Claude stops for a permission prompt or a question, the cockpit says so: an amber banner with a timer, and "⚠ Waiting" in the tab title.

### 💰 Tokens and cost
Tokens used by each mission and by each agent on the crew, and what they would cost at API list prices. On a Claude subscription you aren't billed per token, so read it as a measure of work.

### ☀ Light theme
Follows your system setting. The ☀/☾ button in the header overrides it and remembers your choice.

### ⏪ Replay
Press **REPLAY** on any session to play it back from the start, with quiet stretches squeezed.

### 👥 Team board (opt-in)
Off by default. Turn it on and your cockpit shares a short summary of your missions with a board your team hosts, so project managers, product owners, executives and QA can see who is working on which project, and you can catch two people on the same project before their work collides. See [Team board](#team-board-opt-in).

[Try the board demo](https://fbrinadze-gti.github.io/mission-cockpit/board.html#demo)

<img src="docs/media/team-board.png" alt="The team board: one card per project, a red callout where two people work on the same branch, and each member's progress, ETA and blocked or waiting state">

### 📋 PR summary
Press **COPY SUMMARY** to copy the mission as Markdown for a pull request: tasks, agents, files edited, tokens and cost. Files are listed relative to the repository; files outside the project are counted, not named, so no local paths end up in the PR.

</td>
</tr>
<tr>
<td><img src="docs/media/loops-and-budget.png" alt="A sub-agent flagged LOOPING on the crew panel and the flight plan, and the budget meter in amber"></td>
<td>

### 🔁 Loop detection
An agent going in circles gets an amber **LOOPING** badge on its crew card and its task row, with the reason on hover:
- the same file edited 6 times in 10 minutes without a successful shell command in between
- the same shell command failing 3 times in a row
- the same tool call with the same result 4 times in a row

The badge clears as soon as the pattern breaks (the command passes, say), and when the agent finishes.

### 🎯 Budgets
Give a mission a budget in dollars, tokens or both: press **✎** in the **Budget** box, or set a default for every new mission (see Settings). The meter turns amber at 80% and red when it's over. Crossing either line marks the time axis, puts "⚠ Budget" in the tab title while the mission is in flight, and adds a line to Claude Code, such as `Cockpit: mission 2 has used 84% of its $5.00 budget ($4.21).` It warns; it never stops Claude.

</td>
</tr>
</table>

**It opens by itself.** No command to remember. When Claude files the first task or launches the first agent of a feature, your browser opens on that session's cockpit. If it's already open, it switches to the new mission instead of opening another tab. Start a new session and an open cockpit page is reused rather than joined by another window: a page whose session has ended moves to the new one, and a page on a session that's still going offers a **FOLLOW IT →** link. When a session ends, its page says so. It never opens when nothing is happening: only while a sub-agent is running or the current feature still has open tasks, with activity in the last 10 minutes.

**Zero setup, zero dependencies.** It's plain Node, which Claude Code already needs, and everything runs on your machine. The one thing that can leave it is the opt-in [team board](#team-board-opt-in).

## Install

In Claude Code:

```
/plugin marketplace add fbrinadze-gti/mission-cockpit
/plugin install mission-cockpit@mission-cockpit-local
```

Restart Claude Code, then ask it to build something with a few steps. That's it.

<details>
<summary>Try it first without installing</summary>

```bash
git clone https://github.com/fbrinadze-gti/mission-cockpit
cd mission-cockpit
npm run demo        # plays a scripted build session in your browser
npm run demo -- --team   # also starts a local team board with two simulated members
claude --plugin-dir ./mission-cockpit   # one-off session with the plugin loaded
```

</details>

### In VS Code

Run Claude Code inside VS Code? The **Mission Cockpit** extension (in [`vscode/`](vscode/README.md)) shows the cockpit in an editor panel beside your code instead of a browser tab, and puts running agents and the ETA in the status bar. It follows the session started in the open workspace, and also works in WSL and over Remote-SSH. The plugin above is still what records the work.

## How it works

```mermaid
flowchart LR
  CC["Claude Code"] -- "hooks: session, prompt,<br/>task, agent, tool events" --> H["hook.js"]
  H -- "POST (localhost)" --> S["server.js<br/>127.0.0.1:47777"]
  S -- "live stream (SSE)" --> P["Cockpit page"]
  S -. "opens the browser on<br/>the first task of a feature" .-> P
  S --> D[("~/.claude/cockpit<br/>session history")]
  S -. "opt-in: allowlisted summary,<br/>signed, over HTTPS" .-> B["Team board<br/>(you host it)"]
```

| Part | What it does |
|---|---|
| `hooks/hooks.json` | Listens to `SessionStart`, `UserPromptSubmit`, `Pre/PostToolUse` (TaskCreate, TaskUpdate, TodoWrite, Agent), `SubagentStart/Stop`, `Stop` and `SessionEnd`. Every other tool call (its start and its end), `PostToolUseFailure`, `Notification` (blocking prompts only) and `PreCompact` go through **async** hooks, so Claude never waits for them. On `Stop` the hook adds up token usage from the session transcript. |
| `scripts/hook.js` | Turns each hook payload into a small event, masks secrets and posts it. Starts the server if it isn't running. Always exits 0, so it can never block or break Claude. |
| `scripts/server.js` | HTTP, authentication and routing for the local cockpit: streams events to open pages and opens the browser. |
| `scripts/sessions.js` | Keeps one event log per session, saves it to disk and applies the retention rules. |
| `scripts/gitremote.js` | Reads the repository's git remote from its git config (no `git` needed) to give each session a project id. |
| `scripts/team.js` | The opt-in publisher: builds the allowlisted summary, signs it and posts it to your team's board. Does nothing unless the `team` setting is present. |
| `scripts/board.js` | The team board server, started with `cli.js team-board serve`. |
| `web/core.js` | One reducer that turns events into state, plus the function that builds the team summary. The server and the page both run it, so they always agree. |
| `web/gantt.js` | The Flight Plan renderer (TASKS and AGENTS views), shared by the cockpit page and the team board page. |
| `web/board.html`, `board.css`, `board-page.js` | The team board page. |
| `skills/cockpit` | Teaches Claude to plan in tasks, wire dependencies, keep status honest and tag sub-agents with task numbers. It also adds `/cockpit` (open, status, demo, stop). |

## Get the most out of it

The chart can only show what Claude records. The bundled skill already tells Claude to do this, but you can also say it yourself in a prompt or your `CLAUDE.md`:

> Plan the work as tasks first. Mark which tasks depend on others. Set each task to in progress before starting it and completed right after. When you hand a task to a sub-agent, put "task #N" in its description.

## Settings

Set these as environment variables, or put them in `~/.claude/cockpit/config.json` (for example `{"open": "session", "port": 47778}`).

| Setting | Default | Options |
|---|---|---|
| `COCKPIT_OPEN` | `first-task` | `first-task`, `session` (on every session start), `never` (only with `/cockpit`) |
| `COCKPIT_PORT` | `47777` | any free port |
| `COCKPIT_NO_BROWSER` | off | `1` never launches a browser; the page still works at its URL |
| `COCKPIT_DISABLE` | off | `1` turns the hooks off for that session |
| `COCKPIT_SUMMARY_FOOTER` | on | `0` drops the "Tracked with Mission Cockpit" line from PR summaries |
| `COCKPIT_BUDGET_COST` | none | a default budget in dollars for every new mission, such as `5` |
| `COCKPIT_BUDGET_TOKENS` | none | a default budget in tokens for every new mission, such as `2000000` |

In `config.json` only: `"history": false` stops the duration history (on by default), and `"historyDays": 90` sets how many days of it are kept.

In `config.json`, the same defaults go under `budget`, with the warning line and the loop thresholds:

```json
{
  "budget": { "missionCost": 5, "missionTokens": 2000000, "warnAt": 0.8 },
  "loop": { "edits": 6, "editMinutes": 10, "fails": 3, "repeats": 4 }
}
```

`warnAt` is a fraction between 0 and 1. The loop counts must be whole numbers of 2 or more; anything else falls back to the default. Budgets must be numbers too: `"5"` in quotes is ignored. A budget set on the page replaces the default for that mission.

**Team board** (opt-in, in `config.json` only). Nothing is sent unless `url`, `name` and `postToken` are all set:

```json
{
  "team": {
    "url": "https://board.example.com",
    "name": "alex",
    "postToken": "<from team-board add>",
    "shareLabels": true,
    "caFile": "optional path to a PEM"
  }
}
```

| Setting | Default | What it does |
|---|---|---|
| `team.url` | none | The board's address. Must be `https://`, or `http://` to `localhost` or another loopback address. |
| `team.name` | none | Your name on the board. |
| `team.postToken` | none | Your own key, printed by the board host's `team-board add <name>`. Keep `config.json` private. |
| `team.shareLabels` | `true` | `false` replaces mission labels and task subjects with "Mission N" and "Task #N" and drops the branch name. |
| `team.caFile` | none | A PEM file that lets you trust a board served with your company's own certificate. |

These come only from your user-level `config.json`, never from environment variables or a repo's `.claude/settings.json`, so a repo can't turn sharing on. Environment variables can only tighten: `COCKPIT_TEAM=off` stops publishing, and `COCKPIT_TEAM_SHARE_LABELS=0` stops sharing labels. There is no setting that turns certificate checking off.

Settings are read when the cockpit server starts. After changing them, run `cli.js stop`; the next event starts it again. To drop a default from `config.json`, remove it there: `COCKPIT_BUDGET_COST=0` doesn't override it.

**About budgets.**
- They're checked each time Claude stops, so a long turn can run past the line before you hear about it.
- On a Claude subscription the cost is notional: what the tokens would cost at API list prices.
- A model with no known price has no cost, so only a token budget applies to it.
- The token count includes cache reads, which are most of the tokens on a long session but cost little. To cap spending, a cost budget is the better measure.

Commands: `/cockpit` inside Claude Code, or `node mission-cockpit/scripts/cli.js open | status | demo | stop | summary | team-board`. With no active work, `open` prints the URL instead of opening the browser; add `--force` to open it anyway. `summary [sessionId] [--mission N]` prints a mission as Markdown for a PR body (default: the newest session in the current folder, its current mission), the same text as the **COPY SUMMARY** button. `team-board` is for the person who hosts a team board; see [docs/team-board.md](docs/team-board.md).

## Team board (opt-in)

By default Mission Cockpit is for you alone. The team board is the one feature that sends anything off your machine, and it is off until you set `team` in `config.json` (see [Settings](#settings)).

**What it is.** One teammate runs a small board server anywhere the whole team can reach: a cloud VM, an internal server, or a laptop behind Cloudflare Tunnel or Tailscale Funnel. Each member's cockpit posts a short summary to it. Project managers, product owners, executives and QA open the board from a share link, read-only, with nothing to install. The board shows projects first: one card per project with who is on it, their missions, progress and ETA. When 2 or more people are active on the same project it shows an amber callout, and a red one when they are on the same branch too. Click a person to see their mission's Flight Plan, read-only. It keeps the current state in memory only: no history, no accounts.

**What is shared**
- Per session: the project id (the normalized git remote, or the folder name when there is no remote), the branch name (only when labels are shared) plus a branch hash used to spot the same branch, the status and the last activity time.
- Per mission: the mission label (the first 80 characters of the prompt that started it, scrubbed), task subjects, statuses, start and finish times, dependencies, counts, the ETA, tokens and cost, and the agent types.

**What is never shared:** agent descriptions, tool calls, shell commands, file paths, your working folder, session ids and the activity log.

- With `shareLabels: false`, labels and subjects become "Mission N" and "Task #N", and the branch name is dropped. The same-branch callout still works.
- A scrubber drops any label, subject, branch or project name that looks like a path, URL, email address or secret.
- **Working hours are visible.** Anyone with the view link can see when each member is active and what state they are in. Share the link only with people who should know that.
- Your cockpit footer shows **Sharing with** and the board's host name, and the result of the last post (sent, retrying, refused, clock or tls) for as long as sharing is on.

**Try it:** `npm run demo -- --team` starts a local board with two simulated members on the same project and branch, so you can see the callout. The live demo also has a [static board preview](https://fbrinadze-gti.github.io/mission-cockpit/board.html#demo).

**Host one:** [docs/team-board.md](docs/team-board.md) has the setup for a VM with a certificate, Cloudflare Tunnel and Tailscale Funnel, how to add and remove members, and how to rotate the share link.

## Privacy and safety

- **Nothing leaves the machine unless you turn on a feature that says it will.** The one such feature is the [team board](#team-board-opt-in), which is off by default. With no `team` setting the cockpit makes no outbound request. The local server binds to `127.0.0.1`.
- **The team board shares an allowlist, and only when you turn it on.** The list is under [Team board](#team-board-opt-in). Posts are signed with a key that is yours alone, travel over HTTPS (plain HTTP only to a loopback address), and never follow redirects. Your cockpit always shows when it is sharing.
- **Only the plugin can post events.** Each event carries a random token that the server writes to `~/.claude/cockpit/token`, a file only your user can read. Reading the cockpit needs a key too: the page gets a read-only page key (derived from the token, never the token itself) in the `#k=` part of the link the cockpit opens, keeps it in the browser, and the `/api/sessions` and stream routes refuse requests without it. A web page can't send either one, or any custom header, to another site. Requests addressed to any host other than `127.0.0.1` or `localhost` are refused, which blocks DNS-rebinding pages, and events of unknown kinds are dropped.
- **One exception: the page's budget form.** The page can't read the token, so the server takes a budget change without it, but only as JSON with checked values and only from the cockpit page's own origin. Browsers won't let another site send that, though a program on your machine could. It can set or clear a budget and nothing else.
- **Nothing goes to a stranger on the port.** Before sending, the hook sends the server a random challenge, and the server must answer it with an HMAC computed from the token. A program that holds the port without the token gets nothing, even if it claims to be Mission Cockpit.
- **Secrets are masked.** Tokens, keys and passwords in shell commands are hidden before they're stored.
- **Bounded.** It keeps 14 days of sessions and stops itself after 8 quiet hours.
- **Duration history, durations only.** To give a new session a sensible first ETA, `~/.claude/cockpit/history.json` keeps one line per finished task: the day, the project folder's name with a short hash of its path (so two repos with the same folder name don't mix), the agent type and how long it took. No task names, prompts, file paths or session ids. Tasks open longer than 12 hours aren't recorded. 90 days and 5,000 lines at most; `"history": false` in `config.json` turns it off.
- **AGENTS view and unpaired agents.** A sub-agent the cockpit couldn't pair with its launch has its tool calls left out, so its lane can show less busy time than it had.
- **Fail-safe.** If anything goes wrong, the hooks exit quietly and Claude carries on.

## FAQ

**Does it slow Claude down?**
Task and agent hooks take about 40 ms. Every other tool call is recorded with an async hook that Claude doesn't wait for.

**Does it work on Windows, macOS, Linux and WSL?**
Yes. CI tests Linux and Windows on Node 18, 20 and 22, and macOS on demand. On a remote or SSH machine, forward port 47777 or set `COCKPIT_NO_BROWSER=1` and open the URL yourself.

**Does it work in Claude Desktop or Cowork?**
It needs Claude Code's hooks, `node` and your browser on the same machine.
- **Claude Code** (terminal, VS Code, JetBrains): yes.
- **Claude Desktop, Code tab** (local sessions): yes. It runs Claude Code on your machine, so its sessions show up on the same dashboard.
- **Cowork**: not supported yet. Cowork runs commands in a VM, so the dashboard server would start where your browser can't reach it.
- **Regular Claude chat**: no. Chat has no hooks to listen to.

**What if my sessions use TodoWrite instead of the Task tools?**
Todos show up as tasks too. They just don't have dependency arrows.

**Does anything leave my machine?**
Not unless you set up the team board. With no `team` setting, nothing is sent anywhere. With it, only the allowlist under [Team board](#team-board-opt-in) is sent to the board your team hosts, never to us: there is no hosted service.

**Can my manager see what I'm working on?**
Only if your team runs a board and you set `team` in your `config.json`. Anyone with the board's view link then sees which project you're on, your mission and task names (unless `shareLabels` is `false`), your progress, and when you're active. You can switch it off any time with `COCKPIT_TEAM=off` or by removing `team` from `config.json`.

**Can I watch several sessions at once?**
Yes. Each session has its own page, and `http://127.0.0.1:47777/` lists them all.

**The page never opened.**
It only opens while there is active work (see above), so a quick question with no tasks or agents never opens it. Run `/cockpit status`. If no sessions are listed, check that `/plugin` shows mission-cockpit enabled and that `node` is on your PATH. Server errors are written to `~/.claude/cockpit/server.log`.

## Roadmap

Ideas for future versions ([CHANGELOG](CHANGELOG.md) has what's shipped). [Pick one up](CONTRIBUTING.md)!

- [ ] Replay speed control
- [ ] Desktop notifications when a task gets blocked or a mission finishes
- [ ] Gamification of the page
- [ ] Show when local CI and GitHub Actions runs are in progress

## Contributing

Pull requests are welcome. There are no build steps: edit, run `npm test`, then run `npm run demo` and look at the result. See [CONTRIBUTING.md](CONTRIBUTING.md).

If Mission Cockpit helps you, a ⭐ helps other Claude Code users find it.

## License

[MIT](LICENSE). Mission Cockpit is a community project and is not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic.
