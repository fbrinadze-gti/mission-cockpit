<div align="center">

<img src="mission-cockpit/.claude-plugin/icon.png" width="96" alt="Mission Cockpit icon">

# Mission Cockpit

**See what your agents are doing, and answer them without leaving the page.**

Mission Cockpit is a free, open source dashboard for Claude Code, Codex, Google Antigravity and Kiro, with experimental support for Gemini CLI. It is a web page on your own computer that opens when your agent starts building. It shows each task on a timeline and tells the story in plain sentences. With Claude Code you can also answer questions and approve plans there.

<img src="docs/media/demo.gif" alt="Mission Cockpit following a build: tasks on a timeline, a question from Claude answered on the page, and a plan approved" width="100%">

```bash
claude plugin install mission-cockpit --marketplace fbrinadze-gti/mission-cockpit
```

Run it in your terminal (Claude Code 2.1.292 or later), then start Claude Code. Needs Node 18 or later. [Older Claude Code, Codex, Antigravity, Gemini CLI or Kiro](#install).

[![CI](https://github.com/fbrinadze-gti/mission-cockpit/actions/workflows/ci.yml/badge.svg)](https://github.com/fbrinadze-gti/mission-cockpit/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/fbrinadze-gti/mission-cockpit?color=4fd1ff)](https://github.com/fbrinadze-gti/mission-cockpit/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-3ee08f.svg)](LICENSE)
[![Works with Claude Code · Codex · Antigravity · Kiro](https://img.shields.io/badge/works%20with-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Antigravity%20%C2%B7%20Kiro-ffb347.svg)](#install)
[![Experimental: Gemini CLI](https://img.shields.io/badge/experimental-Gemini%20CLI-8b9bb4.svg)](#antigravity-kiro-and-gemini-cli)
![Node 18+](https://img.shields.io/badge/node-%E2%89%A518-4fd1ff.svg)
![Zero dependencies](https://img.shields.io/badge/dependencies-0-a78bfa.svg)

[**Live demo**](https://fbrinadze-gti.github.io/mission-cockpit/) · [The page](#the-page) · [Answer from the page](#answer-from-the-page) · [Privacy](#what-never-leaves-your-machine) · [Phone](#phone-access) · [Settings](#settings) · [Limits](#limits) · [FAQ](#faq)

</div>

## Install

**Claude Code** 2.1.292 or later: the one command above. On an older version, run these two inside Claude Code:

```
/plugin marketplace add fbrinadze-gti/mission-cockpit
/plugin install mission-cockpit@mission-cockpit-local
```

Restart Claude Code, then ask it to build something with a few steps. To look first, run `/cockpit demo`.

**Codex:**

```
codex plugin marketplace add fbrinadze-gti/mission-cockpit
```

Enable Mission Cockpit in `/plugins`, approve its hooks in `/hooks` (again after each update), then restart Codex. The hooks need Node 18 or later on your PATH. In Codex the page shows the plan, the agents and the story. It has no answering or notes, no arrows between tasks, no cost, no web searches, and no red marks for failed commands.

### Antigravity, Kiro and Gemini CLI

Get the code, then run setup for the tool you use (`antigravity`, `kiro` or `gemini`):

```
git clone https://github.com/fbrinadze-gti/mission-cockpit
node mission-cockpit/mission-cockpit/scripts/cli.js setup antigravity
```

Restart the tool and ask it to build something with a few steps. Keep the folder where it is; to update, run `git pull` in it. If the changelog says so, run setup again. To undo it, add `--remove`.

- **What it changes.** Setup adds hooks, an MCP server and the cockpit skill to that tool's own settings, under `~/.gemini` or `~/.kiro`. It keeps your other entries and first copies a file it changes to `<name>.before-mission-cockpit`. A settings file with comments in it is left alone, and setup prints what to add.
- **What you see.** The session, your prompts, commands, file edits and the story. The timeline comes from the plan the agent sends through the `cockpit_plan` tool, which the skill asks it to do. If it sends none, the page shows what happened turn by turn. There is no answering, notes, arrows or cost.
- **Waiting on you** shows for permission prompts in Gemini CLI and Kiro, not in Antigravity.
- **Versions.** Antigravity (app, IDE and command line), Kiro IDE 1.0 and Kiro CLI 3.0 or later. Since June 2026 Gemini CLI needs a Code Assist Standard or Enterprise licence or a paid API key; Google's replacement for everyone else is Antigravity.
- **What was checked.** Antigravity and Kiro in real sessions on Windows, timeline included. Gemini CLI is experimental: it is built from its documentation as of 28 December 2026 and tested with sample data only. If something is missing, please [open an issue](https://github.com/fbrinadze-gti/mission-cockpit/issues).

## The page

The page opens by itself when the first task of a feature is filed. If a cockpit page is already open, it is reused.

<img src="docs/media/flight-plan.png" alt="The timeline: one row per task, with its bar, its state in words and what happened" width="100%">

- **Sessions.** The list on the left puts what needs you first, then what is working. Search it, or set a session aside with **Later** until it asks something new.
- **All sessions.** Every session from the last 6 hours as a bar on one clock.
- **Header.** The mission, how many tasks are done, when it should finish and the cost so far. **More numbers** shows the rest.
- **Timeline.** One row per task, with its state in words, its bar and its own sentences. A waiting task says what it waits for; point at it to see the arrows (Claude Code). It opens on now; **Whole mission** shows all of it. A session without tasks shows what happened turn by turn.
- **Story and Details.** Story says what happened in plain sentences, such as which tasks a finished one unblocked. Details is the full log.
- **What the agent says.** Under what the cockpit saw, a task shows its agent's own words in quotation marks: where it is, how far along, and what it is unsure of. An agent that goes 10 minutes and 5 calls without updating its task gets one reminder. Claude Code only, and a sub-agent needs the `TaskUpdate` tool. Reports stay on your machine: they are not in the team board, the API or the PR summary.
- **Tasks and Agents.** Switch to one lane per agent, with busy time and gaps.
- **Waiting and stuck.** What needs you is at the top, in amber. An agent going in circles is marked, and Claude is told. A stuck task offers **Copy recovery prompt**.
- **A list that makes room.** Drag the edge of the session list to any width, or down to short names. B switches between the two.
- **Keyboard.** J and K move between sessions, N opens the next one that needs you, ? lists the rest.
- **Also.** **Replay**, **Copy summary** (Markdown for a pull request), desktop notifications, and light and dark themes.

<img src="docs/media/agents-view.png" alt="The Agents view: one lane per agent with busy time and gaps" width="100%">

<details>
<summary>More pictures</summary>

<img src="docs/media/phone.png" alt="The session list on a phone, with three sessions that need you and an Answer button" width="300">
<img src="docs/media/hangar.png" alt="All sessions on one clock, with a plan to review above it">
<img src="docs/media/agent-says.png" alt="Tasks under way, each with its agent's own sentence, how far along it is and what it is unsure of">
<img src="docs/media/loops.png" alt="A stuck task in red, with what failed and a recovery prompt to copy">

</details>

## Answer from the page

This works with Claude Code. Your terminal keeps working: the first answer wins, and every card has **Answer in the terminal**.

<img src="docs/media/answer.png" alt="A question from Claude on the page, with the options to pick from and a Send answer button" width="100%">

**Pair the page** once per browser:

1. When Claude asks something, the page shows **Turn on answering**. Press it to get a six-digit code.
2. Type `/cockpit pair <code>` in Claude Code. If a question is open there, run the second command the page shows in another terminal instead.
3. The question or plan appears on the page. Answer it.

Then you can:

- **Answer questions**, by picking options or writing your own.
- **Approve a plan or send it back.** Select text to comment on it. A revised plan shows what changed.
- **Send a note** to a session or a task, even when it is idle. This needs Claude Code in a terminal; notes can't reach VS Code, the desktop app or `claude -p`. It shows Queued, Sent, then Picked up.

**What stays in the terminal:** shell command permissions, and every other permission prompt. The page answers questions and plans only. It cannot allow or deny a command.

## Changes and findings

The changes view lists each file changed since the session started, under the task that changed it. A file that several tasks edited is marked shared. The rest sit under "Not tied to a task". Comment on a line and send it to Claude as a note. It needs a git repository and a paired page.

To put CI or linter results on the task that last edited each file:

```
/cockpit findings results.json
```

The file is a JSON list of `{file, line, severity, text}`.

**Save recap** makes a picture to share: title, tasks, agents, time and forecast accuracy. It has no file names, prompts or cost, and you can change the title first.

**Share** draws a finished mission as rings, one mark per task, with the time it took. Names are off unless you add one. The picture is made on your computer and nothing is uploaded.

## What never leaves your machine

With no settings changed, the cockpit makes no outside requests. Your prompts, code, diffs, plans and answers stay on your computer. The server listens only on `127.0.0.1`. Two features send something elsewhere, and both are off until you turn them on: [phone access](#phone-access) and the [team board](#team-board-opt-in).

- **Keys.** Reading the page needs the key in the link the cockpit opens. Answering, notes, plan text and diffs need a second key that a page gets only by pairing. [SECURITY.md](SECURITY.md) says what this does not protect against.
- **Secrets.** Tokens and passwords in shell commands, agents' reports, plans and findings are masked before they are stored (best effort).
- **Storage.** Under `~/.claude/cockpit`. Sessions and plans are kept for 14 days. Task durations, with no task or file names, are kept for 90 days to improve the forecast.
- **Fail-safe.** If something goes wrong, the hooks exit quietly and Claude carries on.

## Phone access

Watch and answer from your phone, over your own [Tailscale](https://tailscale.com) network.

1. Add `"remoteHost": "<this computer's Tailscale name>"` to `~/.claude/cockpit/config.json`, then run `/cockpit stop`.
2. Run `/cockpit`, then `/cockpit phone`. It prints the `tailscale serve` command and the link. It changes nothing itself.
3. Open the link on the phone. Pair the phone the same way to answer from it.

A paired phone receives question, plan and diff text. Use `tailscale serve`, never `funnel`, which would publish the cockpit to the internet.

## Team board (opt-in)

By default Mission Cockpit is for you alone. Two features send anything off your machine, the team board and phone access (`remoteHost`), and both are off by default. The team board is off until you set `team` in `config.json` (see [Settings](#settings)).

**What it is.** One teammate runs a small board server anywhere the whole team can reach: a cloud VM, an internal server, or a laptop behind Cloudflare Tunnel or Tailscale Funnel. Each member's cockpit posts a short summary to it. Project managers, product owners, executives and QA open the board from a share link, read-only, with nothing to install. The board shows projects first: one card per project with who is on it, their missions, progress and ETA. When 2 or more people are active on the same project it shows an amber callout, and a red one when they are on the same branch too. Click a person to see their mission's chart, read-only. It keeps the current state in memory only: no history, no accounts.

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

## Settings

Set these as environment variables, or put them in `~/.claude/cockpit/config.json` (for example `{"open": "session", "port": 47778}`).

| Setting | Default | Options |
|---|---|---|
| `COCKPIT_OPEN` | `first-task` | `first-task`, `session` (on every session start), `never` (only with `/cockpit`) |
| `COCKPIT_PORT` | `47777` | any free port |
| `COCKPIT_NO_BROWSER` | off | `1` never launches a browser; the page still works at its URL |
| `COCKPIT_DISABLE` | off | `1` turns the hooks off for that session |
| `COCKPIT_SUMMARY_FOOTER` | on | `0` drops the "Tracked with Mission Cockpit" line from PR summaries |

In `config.json` only:

| Setting | Default | What it does |
|---|---|---|
| `remoteHost` | none | One extra host name the server accepts, for [phone access](#phone-access) |
| `retentionDays` | `14` | Days a session and its plans are kept |
| `history`, `historyDays` | `true`, `90` | The duration history behind the first forecast |
| `loop` | `{"edits": 6, "editMinutes": 10, "fails": 3, "repeats": 4}` | When an agent counts as looping. Counts are whole numbers of 2 or more |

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

Settings are read when the cockpit server starts. After changing them, run `/cockpit stop`; the next event starts it again.

**Commands.** In Claude Code use `/cockpit` (or `/mission-cockpit:cockpit` if another plugin also has a `cockpit` skill): `status`, `demo`, `stop`, `doctor`, `pair <code>`, `findings <file>`, `phone`, `summary`. `/cockpit doctor` checks the install, and can repair what is safe to repair. From a terminal the same commands are `node mission-cockpit/scripts/cli.js <command>`.

**Scripts, CI and MCP.** `status --json` and `summary --json` print the session state, and `wait --until done|blocked|waiting [--timeout 30m]` exits 0 when a mission gets there (124 on timeout). `cli.js mcp` is an opt-in, read-only MCP server. See [docs/api.md](docs/api.md).

## Limits

- Answering from the page works with Claude Code only.
- Notes reach interactive terminal sessions only. They do not reach `claude -p`, the Agent SDK or the other tools.
- Gemini CLI has not been tested in a real session. Antigravity and Kiro were checked on Windows only.
- Antigravity, Gemini CLI and Kiro hooks have no background mode, so each tool call waits for the hook, normally well under a second and never more than about 4.
- The changes view needs git. Submodule changes are not listed, and files that use a git filter (such as Git LFS) may show no contents.
- Answering, plan review and notes were checked in real sessions on Claude Code 2.1.357 on Windows.
- Not tested on macOS or Linux with the real Claude Code dialog. Phone access was checked on an iPhone, not on Android.

## Compared with `claude agents`

[`claude agents`](https://code.claude.com/docs/en/agent-view) comes with Claude Code. It is a terminal screen that lists the sessions you send to the background, with the ones that need you grouped together, and you can answer them there. If that is all you need, there is nothing to install.

Mission Cockpit also follows sessions left open in ordinary terminals, and in Codex, Antigravity and Kiro. It opens each session up: every task on a timeline, what waits for what, when it should finish, what it has cost so far, and whether it is stuck. You can use both.

## Compared with Plannotator

[Plannotator](https://github.com/backnotprop/plannotator) is built for review: plan review, annotation and code review, across about a dozen agents. If you want to mark up plans and diffs in detail, or you use an agent that is not listed here, look there.

Mission Cockpit is built to watch the work while it runs: a live task chart, a dependency view and a finish forecast, which Plannotator does not have. You can answer questions and plans from the same page.

## How it works

Each agent has its own hooks file. Codex's goes through `hook.js --agent codex`, which translates Codex's events. Antigravity, Gemini CLI and Kiro go through `hook.js --agent <tool>` too, from the settings `cli.js setup` writes. All feed the same local server and page.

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
| `hooks/hooks.json` | Listens to `SessionStart`, `UserPromptSubmit`, `Pre/PostToolUse` (TaskCreate, TaskUpdate, TodoWrite, Agent), `SubagentStart/Stop`, `Stop` and `SessionEnd`. Every other tool call's end (and the start of the ones that can take a while or wait on you: shell, web, questions, plan approval, Monitor, MCP tools), `PostToolUseFailure`, `Notification` (blocking prompts only) and `PreCompact` go through **background** hooks, so Claude never waits for them. On `Stop` the hook adds up token usage from the session transcript, reading only what's new since the last turn. |
| `scripts/hook.js` | Turns each hook payload into a small event, masks secrets and posts it. Starts the server if it isn't running. It never blocks or breaks Claude: it exits 0, except to hand an agent a one-line note, that it is looping or that its task needs an update, after the call has already run. |
| `scripts/ask.js` | Waits beside a question or plan prompt for your answer from the page, and hands over notes. On any failure it exits quietly and the terminal prompt is unaffected. |
| `scripts/server.js` | HTTP, authentication and routing for the local cockpit: streams events to open pages and opens the browser. |
| `scripts/sessions.js` | Keeps one event log per session, saves it to disk and applies the retention rules. |
| `scripts/gitremote.js` | Reads the repository's git remote from its git config (no `git` needed) to give each session a project id. |
| `scripts/team.js` | The opt-in publisher: builds the allowlisted summary, signs it and posts it to your team's board. Does nothing unless the `team` setting is present. |
| `scripts/board.js` | The team board server, started with `cli.js team-board serve`. |
| `web/core.js` | One reducer that turns events into state, plus the function that builds the team summary. The server and the page both run it, so they always agree. |
| `web/page.js` | The cockpit page: header, timeline and story. |
| `web/sessions.js`, `motion.js`, `share.js` | The session list and shared clock; sheets and swipes; the finish moment and the picture to share. |
| `web/reply.js`, `plan.js`, `review.js` | Answer cards and notes; plan display; the changes view and the recap picture. |
| `scripts/replies.js`, `plans.js`, `changes.js` | Open cards and notes (memory only); saved plan versions; the read-only git diff. |
| `web/gantt.js` | The timeline chart (Tasks and Agents views), shared by the cockpit page and the team board page. |
| `web/board.html`, `board.css`, `board-page.js` | The team board page. |
| `skills/cockpit` | Teaches Claude to plan in tasks, wire dependencies, keep status honest and tag sub-agents with task numbers, to say where they are, and what the loop note and the reminder mean. It also adds `/cockpit` (open, status, demo, stop, summary). |

## Get the most out of it

The chart can only show what Claude records. The bundled skill already tells Claude to do this, but you can also say it yourself in a prompt or your `CLAUDE.md`:

> Plan the work as tasks first. Mark which tasks depend on others. Set each task to in progress before starting it and completed right after. When you hand a task to a sub-agent, put "task #N" in its description.

## FAQ

**Does it slow Claude down?**
Task and agent hooks take about 40 ms. Other tool calls are recorded in the background. The hook that waits for your answer runs beside a prompt that is already waiting for you.

**Which systems does it run on?**
It is developed and tested on Windows. CI runs the tests on Linux and Windows with Node 18, 20 and 22, and on macOS on demand. On a remote machine, forward port 47777, or set `COCKPIT_NO_BROWSER=1` and open the link yourself.

**Does it work in Claude Desktop or Cowork?**
The Desktop app's Code tab (local sessions): yes. Cowork and regular chat: no. VS Code and JetBrains: yes.

**Does it work with Antigravity, Gemini CLI, Kiro or Cursor?**
[Antigravity and Kiro](#antigravity-kiro-and-gemini-cli), yes. Gemini CLI, as an experiment. Cursor, not yet.

**What if my sessions use TodoWrite?**
Todos show up as tasks, without arrows.

**Can my manager see what I'm working on?**
Only if your team runs a board and you set `team` in your `config.json`. See [Team board](#team-board-opt-in). `COCKPIT_TEAM=off` switches it off.

**The page never opened.**
It opens once a feature has tasks and there was activity in the last 10 minutes. Run `/cockpit doctor`. Server errors are in `~/.claude/cockpit/server.log`.

## Roadmap

Ideas for future versions ([CHANGELOG](CHANGELOG.md) has what's shipped). [Pick one up](CONTRIBUTING.md)!

- [ ] Replay speed control
- [ ] Gamification of the page
- [ ] Show when local CI and GitHub Actions runs are in progress

## Contributing

Pull requests are welcome. There are no build steps: edit, run `npm test`, then run `npm run demo` and look at the result. See [CONTRIBUTING.md](CONTRIBUTING.md).

If Mission Cockpit helps you, a ⭐ helps other Claude Code users find it.

## License

[MIT](LICENSE). Mission Cockpit is a community project and is not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic.
