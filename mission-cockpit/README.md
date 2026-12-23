# Mission Cockpit for Claude Code

See what your agents are doing, and answer them without leaving the page.

A live local page for Claude Code and Codex. When your agent starts building something, your browser opens a cockpit for that session that shows:

- **Answer from the page** (Claude Code): answer questions, approve a plan or send it back, and send notes, after pairing the page with `cli.js pair <code>`. Shell permissions stay in the terminal.
- **Story and review**: the mission in plain sentences, every changed file under its task (marked shared when several tasks edited it) or under "Not tied to a task", CI or linter findings on the task that edited the file, and a recap image with no file names, prompts or cost.
- **Flight plan**: a Gantt chart of every task on a live timeline, with dependency arrows, a NOW line, forecast bars for work not started, and blocked tasks outlined in red. The critical path is outlined in cyan, with an ETA in the header. Hover a task to light up everything upstream and downstream of it; click it to see the files it read and edited.
- **Crew**: the main agent and every sub-agent, the task each one is on, run time, last action, and tokens and cost.
- **Comms**: a live feed of prompts, task changes, agent launches and tool calls.
- **KPIs**: tasks, done, in flight, blocked, stalled, ready, active agents, tool calls, files changed, and tokens and cost.
- **Signals**: a "waiting on you" banner during permission prompts, a status dot on the tab icon, red markers for failures and violet ones for context compaction.
- **Desktop notifications (opt-in)**: press the bell in the header. You're notified when Claude is waiting on you, an agent is looping, or a mission is done, while you're not looking at the cockpit.
- **Loop detection**: an amber LOOPING badge on an agent that edits the same file over and over, runs the same failing command 3 times, or repeats the same call 4 times. The looping agent also gets a one-line note, and a stuck task's card offers COPY RECOVERY PROMPT.
- **Replay**: play any recorded session back from the start.
- **AGENTS view**: switch the Flight Plan to one lane per agent, with its busy time, idle gaps, tasks and marks, and a strip showing how many agents were busy at once.
- **Plan vs. actual**: once a mission is done, each task's forecast shows as a dashed ghost behind what really happened, and the header gives the verdict against the ETA at the start.
- **Team board (opt-in)**: share an allowlisted summary of your missions with a board your team hosts, so PMs, POs, executives and QA can see who is on which project and catch two people on the same one. Off by default.
- **Light theme**: follows the system setting; the ☀/☾ header button overrides it.
- **Missions**: each new feature in a session gets its own tab, marked ✓ when done and 🚀 while in flight. `http://127.0.0.1:47777/` sorts every session into Needs you, Working, Idle and Done, and the tab title counts the ones that need you.
- **Since you left**: back on a page after a minute or more, a strip lists what finished, failed or is waiting.

## Install

Needs Node 18 or later on your PATH (Codex doesn't need Node itself, but its hooks do). For Claude Code:

```bash
claude plugin install mission-cockpit --marketplace fbrinadze-gti/mission-cockpit
```

Run it in your terminal (Claude Code 2.1.292 or later), then start Claude Code. On an older version run `/plugin marketplace add fbrinadze-gti/mission-cockpit`, then `/plugin install mission-cockpit@mission-cockpit-local`. For Codex, run `codex plugin marketplace add fbrinadze-gti/mission-cockpit`, enable it in `/plugins` and approve its hooks in `/hooks`. To see it right away, run `/cockpit demo` or `node scripts/cli.js demo` from this folder.

Full docs (including how it works), screenshots and a live demo: https://github.com/fbrinadze-gti/mission-cockpit. To try the team board locally, run `npm run demo -- --team` from the repository root.

## What it runs

- **Hooks** run `node scripts/hook.js` on session, prompt, task, agent and tool events, and `scripts/ask.js` beside question and plan prompts. A background notes waiter (`ask.js --notes`) also starts on `SessionStart` and `Stop`, and exits at once unless a page was ever paired on this machine.
- **A local server** (`scripts/server.js`) starts when needed, listens on `127.0.0.1:47777` and stops after 8 quiet hours.
- **Your browser** is opened on the first task of a feature (`COCKPIT_OPEN=never` turns that off).
- **Files** are written under `~/.claude/cockpit/`: the access token, session logs, plan versions and duration history.
- **Network:** no outside requests by default. Only the team board and phone access, both off by default, let data leave your machine.

## Settings

Environment variables, or `~/.claude/cockpit/config.json` (`{"open":"session","port":47778}`):

| Setting | Values |
|---|---|
| `COCKPIT_OPEN` | `first-task` (default), `session`, `never` |
| `COCKPIT_PORT` | default `47777` |
| `COCKPIT_NO_BROWSER=1` | never launch a browser |
| `COCKPIT_DISABLE=1` | turn the hooks off for this session |
| `COCKPIT_SUMMARY_FOOTER=0` | drop the "Tracked with Mission Cockpit" line from PR summaries |

`"remoteHost"` in `config.json` (off by default) names one extra host the server accepts, for phone access through something like `tailscale serve`. A phone you pair can also answer, and then receives question, plan and diff text.

In `config.json` only: `"history": false` turns off the local duration history behind the first ETA, and `"historyDays"` (default 90) sets how long it's kept. In `config.json`: `"loop": {"edits": 6, "editMinutes": 10, "fails": 3, "repeats": 4}` (the defaults shown). Budgets were removed in 1.8.0; an old `budget` key or `COCKPIT_BUDGET_*` variable is ignored. Settings are read when the server starts: run `cli.js stop` after changing them.

**Team board** (opt-in, `config.json` only; nothing is sent unless `url`, `name` and `postToken` are all set):

```json
{ "team": { "url": "https://board.example.com", "name": "alex", "postToken": "<from team-board add>", "shareLabels": true, "caFile": "optional path to a PEM" } }
```

`url` must be `https://` (or `http://` to a loopback address). `postToken` is your own key from the board host's `team-board add <name>`. `shareLabels: false` replaces labels and subjects with "Mission N" and "Task #N" and drops the branch name. `caFile` trusts a board served with your company's own certificate. Environment variables can only tighten: `COCKPIT_TEAM=off` stops publishing and `COCKPIT_TEAM_SHARE_LABELS=0` stops sharing labels. There is no setting to turn certificate checks off.

## Privacy and safety

Nothing leaves the machine unless you turn on a feature that says it will. Two do, both off by default: the team board and phone access (a paired phone can also answer, and then receives question, plan and diff text). Without them the server binds to 127.0.0.1, only accepts events carrying its token, and needs a separate sending key (given after `cli.js pair`) for anything the page sends and for question, plan and diff text, only serves its session list and streams to a page that holds the read-only page key from the link the cockpit opens (the token persists across restarts; a web page can't send either), masks obvious secrets in shell commands, keeps 14 days of history and stops after 8 quiet hours, and makes no outbound request.

With the team board on, per session the board gets the project id (git remote, or folder name; with `shareLabels: false` and no remote, a `local:` hash instead of the folder name), the branch name (only when labels are shared) with a branch hash, the status and the last activity time. Per mission it gets the label (the first 80 characters of the prompt that started it, scrubbed), task subjects, statuses, times, dependencies, counts, the ETA, tokens and cost, and agent types. It never gets agent descriptions, tool calls, commands, file paths, your working folder, session ids or the activity log. Anyone with the board's view link can see when you are working. The cockpit footer shows **Sharing with** the board's host name and the last result while it is on. See the repository's `docs/team-board.md`.

## Commands

```
node scripts/cli.js open [sessionId]   # open the page (only with active work)
node scripts/cli.js open [id] --force  # open it even when idle
node scripts/cli.js status             # list sessions and URLs
node scripts/cli.js demo               # play a demo session
node scripts/cli.js pair <code>        # let a page send answers and notes
node scripts/cli.js findings <file|->  # put CI or linter results on tasks
node scripts/cli.js stop               # stop the server
node scripts/cli.js summary [id] [--mission N]  # a mission as Markdown for a PR body
node scripts/cli.js status --json | summary --json   # the same as JSON
node scripts/cli.js wait [id] --until done|blocked|waiting [--timeout 30m]   # exit 0 when it gets there, 124 on timeout
node scripts/cli.js mcp                # read-only MCP server (opt-in: claude mcp add cockpit -- node <this folder>/scripts/cli.js mcp)
node scripts/cli.js doctor [--fix] [--json]   # check the install; --fix repairs what it safely can
node scripts/cli.js team-board init | add <name> | remove <name> | rotate view | rotate master | show | serve   # host a team board
```

The **COPY SUMMARY** button in the page header copies the same Markdown. The read API, the JSON shape and the MCP tools are in [docs/api.md](https://github.com/fbrinadze-gti/mission-cockpit/blob/main/docs/api.md).
