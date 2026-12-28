# Changelog

This project follows [Semantic Versioning](https://semver.org/). Changes are listed newest first.

## [Unreleased]

### Added
- **The source of the project website**, in `site/`: three static pages with no cookies, no analytics and nothing loaded from other sites. It is separate from the plugin, which does not change.

### Changed
- Antigravity and Kiro support is no longer experimental. Both have now been checked in real sessions on Windows, timeline included. Gemini CLI stays experimental.

### Removed
- **Phone access.** The `remoteHost` setting and `/cockpit phone` are gone, and the server answers only to this computer's own names. If you used it, run `tailscale serve --https=443 off` and remove `remoteHost` from `config.json`; `/cockpit doctor` lists it as an unknown key.

## [1.17.0] - 2026-12-28

### Added
- **Antigravity, Gemini CLI and Kiro (experimental).** `node mission-cockpit/scripts/cli.js setup antigravity` (or `gemini`, or `kiro`) connects the tool to the cockpit, and `--remove` undoes it. The page shows the session, prompts, commands, file edits and the story, under the tool's own name. Built from their documentation and not yet tested in real sessions.
- **A plan tool for agents without a to-do list.** Setup also adds the `cockpit_plan` MCP tool, which draws the timeline in those three tools. Claude Code and Codex don't get it, and nothing changes for them.

## [1.16.0] - 2026-12-28

### Added
- **Agents say where they are.** A task under way shows its agent's own sentence in quotation marks under what the cockpit saw, with how far along it is, what it is unsure of and how old that is. The Story keeps each one. Agents send it with the task update they already make (`report`, `progress` and `concern` in its metadata), and the skill tells them when. Secrets are masked, and reports stay on your machine. Claude Code only.
- **A reminder for a task nobody updates.** An agent that has gone 10 minutes and 5 calls without updating its task is told so once, after a call that has already run. Nothing is blocked.
- **A map of the page for contributors.** [docs/ui-map.md](docs/ui-map.md) lists every screen and component with its selector, code and styles. A test keeps its names in step with the page.

## [1.15.1] - 2026-12-25

### Changed
- **The narrow session list shows short names, not icons.** With many finished sessions the icons were a column of ticks and arrows that did not say which session was which. Now each session keeps its name on two lines, under Needs you, Working and Earlier. The list is 112 px wide when narrow.
- A dot marks only a session that needs you, is working or is stuck. Finished ones have none, at both widths.
- **Show all** is there in the narrow list too.

## [1.15.0] - 2026-12-25

### Added
- **A session list you can slide.** Drag its edge to the width you want, or down to a strip of icons to give the timeline the room. Double-click the edge or press B to switch. Point at an icon to read which session it is and what it says. Your browser remembers the width. On windows at least 1050 px wide.
- **An icon for each state,** in place of the dots: a question, a plan, working, stuck, your turn and done. You no longer need the colour to tell them apart.

## [1.14.0] - 2026-12-25

### Added
- **A new page, built around your sessions.** The list on the left puts what needs you first, then what is working, then the rest. Each session has one line that says what is going on. Switching is instant, without a reload, and an unsent answer waits for its own session.
- **Search and Later.** Find a session by name, project or branch. Set one aside with **Later**; it comes back when it asks something new.
- **All sessions on one clock.** Every session from the last 6 hours is a bar on the same time axis, with the expected finish in a lighter shade.
- **A page for sessions without tasks.** It shows what happened turn by turn instead of an empty timeline.
- **A finish moment, and a picture to share.** When a mission is done, its tasks draw as rings. **Share** copies or saves the picture. Names are off unless you add one, and nothing is uploaded.
- **Keyboard.** J and K move between sessions, N opens the next one that needs you, A opens All sessions, / searches, ? lists the keys.
- **On a phone** the page works like an app: questions open in a sheet, a swipe sets a session aside, and Sessions and Clock are tabs.

### Changed
- New look in light and dark, with motion that follows your system's Reduce Motion setting.
- The timeline opens on now. **Whole mission** shows all of it. A waiting task says what it waits for, and its arrows show when you point at it.
- A session that has only gone quiet is no longer called stuck. After 5 minutes with nothing running it says "Your turn. Nothing has happened for 5 minutes". Red is kept for real loops.
- **How long a mission took counts from your request**, not from its first task, to its last finished task. The page, the summary, the recap picture and `cli.js summary` all say the same, and write it in words ("47 sec", "3 h 10 min").
- **API:** each session in `/api/v1/sessions` has a new `view` field with its state, one line and its expected finish. See [docs/api.md](docs/api.md).
- **The Agents chart matches the timeline.** Rounded bars in the same colours, each agent's state in words, and on a phone it fits the screen without scrolling sideways.
- Codex support is no longer experimental. It has now been checked in a real Codex session.

### Fixed
- A question dismissed with Esc no longer shows as waiting for you.
- When two agents wait at once, answering one no longer hides the other.
- An agent you are waiting for that goes quiet still counts as working.

## [1.13.0] - 2026-12-23

Version 1.12.0 was never tagged or released, so its changes are listed here.

### Added
- **Answer Claude from the page.** Answer its questions, approve a plan, or send it back with comments on the text. A revised plan shows what changed. Pair the page once with a six-digit code (`/cockpit pair <code>`). The terminal keeps working, and whichever answers first wins. Shell permissions stay in the terminal. Claude Code only.
- **A new page: the living timeline.** One row per task, with its bar and what happened to it in plain sentences. The full log is one switch away under Details.
- **Notes.** Send a note to a session or a task, even an idle one. It shows Queued, Sent, then Picked up. Interactive Claude Code sessions only.
- **Changes by task.** Every file changed since the session started, under the task that changed it, marked shared when several did, or under "Not tied to a task". Comment on a line and send it to Claude. Needs git.
- **CI and linter findings.** `/cockpit findings <file>` puts each result on the task that last edited that file.
- **Phone access through Tailscale.** Off until you set `remoteHost` in `config.json`. `/cockpit phone` prints the steps. The server still listens only on your computer.
- **Recap picture.** Title, tasks, agents, time and forecast accuracy, with no file names, prompts or cost.
- **Codex support (experimental).** Mission Cockpit runs in OpenAI Codex from the same plugin folder: `codex plugin marketplace add fbrinadze-gti/mission-cockpit`, enable it in `/plugins`, approve its hooks in `/hooks`. Codex sessions show the plan, the agents and the story. They have no answering or notes, task dependencies, cost, red marks for failed tool calls or web search. Not yet checked in a real Codex session.

### Changed
- The Flight Plan, Crew and Comms panels are replaced by the timeline, an agents line and Details.
- Loop detection also reads PowerShell commands.

### Fixed
- **Replay.** It had stopped with an error since 1.7.0.
- **Empty page on an idle session.** Opening a session where nothing was happening showed a blank page.
- **Loops.** PowerShell loops were missed, and some false ones were raised.
- **"Waiting on you".** A sub-agent's work no longer clears the notice while your prompt is still open.
- **Prices.** Opus 5.6 and Sonnet 5.6 now show a cost.
- **Saving.** A crash while saving could cut off a session's log, and an update could lose its last second.
- **Accented and non-Latin text** could be garbled when a message arrived in two pieces.

### Security
- **The local API is closed by default.** Every `/api/` read needs a key, except the health check.
- **A second key for anything the page sends.** Question text, plan text, diffs and notes are readable only with it, and it is given only after pairing. It guards against leaked links and other websites, not against your coding agent, which runs as you.
- **Plan and question text stays out of the event log.** Before, the first 160 characters of a plan were logged. A log saved earlier keeps them until the session is saved again or expires.
- **Opening the browser on Windows.** The server started `cmd` by its short name, and Windows looks in the current folder first. If you opened a hostile project folder with its own `cmd.exe` in it, that program could have run when the cockpit opened your browser. It now uses the full path. Earlier versions are affected, mostly when the cockpit is started from your own terminal.
- **More secrets masked**, including quoted `"password": "..."` pairs.

## [1.11.1] - 2026-12-16

### Fixed
- **Doctor on an old cockpit.** A cockpit from before v1.0.2 now gets one ✗, on the server line, instead of a second one on the token line with advice that contradicted it.
- **`config.json` holding `null`.** A `config.json` that is valid JSON but not an object (`null`, an array, a number) is now ignored like a broken one, instead of crashing every command when it loads. `doctor` reports it.
- **Bad `COCKPIT_PORT`.** A port that isn't a number from 1 to 65535 now fails `doctor` with "set COCKPIT_PORT to a number", instead of "nothing on port NaN". `--fix` no longer tries to start a server on it.
- **Slow server start.** `doctor --fix` waits up to 10 seconds, not 5, for a new server to come up, so a cold start on Windows is no longer reported as a failed fix.

## [1.11.0] - 2026-12-16

### Added
- **Doctor.** `cli.js doctor` (or `/cockpit doctor`) runs eight checks and prints a pass, warning or fail for each with a fix line: node (18 or newer), folder (the cockpit folder and `sessions/` are writable), config (`config.json` parses, has no BOM, no unknown keys, a valid `open`), env (`COCKPIT_DISABLE` and friends), server (running, this version, or an older, pre-1.0.2 or other program on the port, or a token mismatch), token (the token file is there when a server runs), sessions (unreadable saved session files) and hooks (an event in the last 24 hours from a session started in this folder or one containing it). `--json` prints the same as data. It exits 0 when nothing fails and 1 otherwise. A plain run changes nothing. `--fix` makes four repairs: it starts the server if it is not running, replaces an older or pre-1.0.2 cockpit with the current one, creates missing folders, and moves unreadable session files to `sessions/broken/` without overwriting. It never edits `config.json`, never writes or rotates the token, never kills a process and never deletes a file.

## [1.10.0] - 2026-12-16

### Added
- **Read API, JSON output, wait and MCP (#87).** `/api/v1/sessions` and `/api/v1/s/<id>/state` serve a documented, versioned session state with the page key ([docs/api.md](docs/api.md), [schema](docs/api-v1.schema.json)). `cli.js status --json` and `summary --json` print it. `cli.js wait --until done|blocked|waiting` exits 0 when a mission gets there and 124 on timeout, for scripts and CI. `cli.js mcp` is an opt-in, read-only MCP server with `cockpit_status`, `cockpit_blocked_tasks` and `cockpit_mission_summary`. Nothing in it can change a session. The API and JSON carry mission labels and task subjects, never paths, commands or tool calls.

### Fixed
- **Mission tabs in long sessions (#96).** With more than 3 missions, finished ones collapse into one "✓ N done ▾" menu, newest first, so FOLLOW LIVE and the live mission always stay in view.
- **Agents on the wrong mission's task (#96).** "task #N" in an agent's description now pairs only with the current mission's task #N, never an older mission's.

## [1.9.0] - 2026-12-16

### Added
- **Attention inbox (#74, #75).** ALL SESSIONS sorts sessions into Needs you, Working, Idle and Done. A waiting session shows what Claude asked and how long it has waited, and the tab title counts the sessions that need you.
- **Claude hears about its own loops (#61).** When loop detection fires, the agent that is looping gets a one-line note right after the call that started it, once per loop. It never blocks a call.
- **Since you left (#63).** Back on a page after a minute or more away, a strip lists what finished, failed, looped or is waiting.
- **Recovery prompts (#90).** A looping, blocked or stalled task's card has COPY RECOVERY PROMPT, filled in from what the cockpit knows.

## [1.8.0] - 2026-12-16

### Added
- **Desktop notifications (#60).** A bell in the header turns them on; the browser asks once. You're notified when Claude is waiting on you, an agent starts looping, or a mission is done, only while you're not looking at the cockpit. Opening the page never replays old ones.
- **First-run panel (#71).** A session with no tasks yet explains what will appear on the Flight Plan, Crew and Comms, and points to `/cockpit demo`.
- **Status dot on the tab icon (#62).** Amber while Claude is waiting on you, green when the mission is done.
- **Unpriced models named (#66).** When a model has no price, the usage KPI shows `tok · cost ?` and its tooltip names the models.
- **Test-file guard (#68).** A test fails when a file in `tests/` is missing from `npm test`.

### Changed
- **Fewer hook processes (#64).** The before-tool-call hook runs only for tools that can take a while or wait on you (Bash, PowerShell, web fetch and search, questions, plan approval, Monitor, MCP tools), so Read, Edit, Grep and Glob start Node once instead of twice.
- **Incremental token counts (#65).** Each Stop reads the transcripts from where the last one stopped, using a small per-session cache in `~/.claude/cockpit/usage/`, deleted with the session after 14 days.
- **Exec-form hooks (#67).** The hooks run `node` directly with arguments instead of through a shell, so they behave the same under any shell on Windows.

### Removed
- **Budgets (#72).** The Budget box and its form, the budget marks and legend, the "⚠ Budget" tab title, the note Claude Code showed when a turn crossed a budget, and the `COCKPIT_BUDGET_COST` / `COCKPIT_BUDGET_TOKENS` settings and `budget` key in `config.json`. Old settings and saved sessions with budgets load as before; the budget parts are ignored. This also removes the one server route that took a request without the token. Token and cost tracking stay.

## [1.7.2] - 2026-12-15

### Fixed
- **No cockpit without a plan (#57).** The page used to open on "NO FLIGHT PLAN FILED" as soon as Claude launched any subagent, even with no task list. It now opens only when the first task of a mission is filed. A session that starts with a subagent and files tasks later still opens then. The `session` open mode and manual `/cockpit` opens are unchanged.

## [1.7.1] - 2026-12-11

### Added
- **Version in the footer (#42).** The cockpit footer shows the running version, linked to its release tag. The Pages demo shows none.

### Fixed
- **Thin themed scrollbars (#43)** on the cockpit and the board.
- A cockpit server whose own web files have been deleted (for example one started from a since-removed git worktree) shuts itself down, so the next event starts a fresh one.

### Security
- **Reads need a key (#50).** `/api/sessions`, `/api/stream` and `/api/s/:id/stream` refuse requests without one. The page gets a read-only page key in the `#k=` part of the link the cockpit opens or prints, keeps it in the browser, and shows "This tab has no key for the cockpit. Open it from Claude Code with /cockpit." without one. The page key can't post events or pass the hooks' proof, and the token is never put in a link. The token now survives server restarts so open tabs keep working, and `/api/health` answers only hex nonces. The key can show in the browser-open command line, the Claude Code transcript and browser history, and doesn't expire; to rotate it, run `cli.js stop` (or `/cockpit stop`) first, then delete `~/.claude/cockpit/token`; the next event starts a server with a new token, and open tabs need the new link from `/cockpit`. See `SECURITY.md`.
- **Upgrading from 1.7.0 (#50):** after updating, open the cockpit once with `/cockpit`. A tab left open from 1.7.0 shows "Reconnecting…" and a bookmark or typed address shows the no-key notice until then. `cli.js url` and `cli.js status` now print links with the key.
- **More secrets masked in hook events (#44):** Basic auth, `curl -u user:pass`, passwords in URLs, `--password`, AWS access keys and JWTs. Masking stays linear on long input.
- **Saved sessions are replayed through the same allowlist as live events (#45)**, keyed by file name; the server's own forecast history records are kept.
- **PR summaries escape task ids and file paths (#46).**
- **With `shareLabels` off, a repo with no remote sends `local:<hash>` instead of the folder name (#48).** Every member gets the same hash, so overlap callouts still work. Members still on 1.7.0 send the folder name, so local projects group only once everyone has updated.
- **`board.json` is written through a random temp file opened with `wx` (#49).**
- **The GitHub Pages copy of the board never offers Remember, never remembers a token, and clears one left in localStorage from before 1.7.1 (#47).**

## [1.7.0] - 2026-12-11

### Added
- **Team board (#11), opt-in.** A cockpit can share an allowlisted summary of its missions with a board your team hosts, so project managers, product owners, executives and QA can see who is working on which project and catch two people on the same one. It is off until `team.url`, `team.name` and `team.postToken` are set in `~/.claude/cockpit/config.json`. The board shows projects first, with an amber callout when 2 or more people are active on one project and a red one when they are on the same branch too (a folder-name match never goes red). Clicking a person opens their mission's Flight Plan, read-only. The cockpit footer shows **Sharing with** the board's host and the last result while sharing is on. Setup guide: `docs/team-board.md` (a VM with a certificate, Cloudflare Tunnel, Tailscale Funnel).
- **`cli.js team-board`** to run a board: `init`, `add <name>`, `remove <name>`, `rotate view`, `rotate master`, `show` and `serve` (`--port`, `--host`, `--cert`, `--key`, `--trust-proxy`, `--public-host`, `--file`).
- **Per-member keys.** The host issues each member their own `postToken` with `team-board add <name>`; `remove <name>` revokes one member without affecting the others, and nobody can post as someone else.
- **Share link.** Viewers open `https://<board>/#k=<view token>`. The token is in the URL fragment, so servers, proxies and logs never see it; rotating the view token revokes every old link.
- **`web/gantt.js`**, one Flight Plan renderer (TASKS and AGENTS views) shared by the cockpit page and the board page.
- **`npm run demo -- --team`** starts a local board with two simulated members on the same project and branch, so the overlap callout shows.
- **Board preview** on the live demo site at `board.html#demo`, with sample data and no network.
- `shareLabels: false` replaces mission labels and task subjects with "Mission N" and "Task #N" and drops the branch name; the same-branch callout still works through a branch hash.

### Changed
- **Re-architecture, no change for local users.** The server is split by job: `scripts/sessions.js` (session state, saving and retention), `scripts/gitremote.js` (project id from the git remote), `scripts/team.js` (the publisher) and `scripts/board.js` (the board server). The Flight Plan renderer moved out of `index.html` into `web/gantt.js`. The cockpit page, REPLAY and saved sessions from 1.6.x behave as before.
- The local server serves its static files (`core.js`, `gantt.js`, `index.html`) by basename from a fixed list.
- The privacy rule now reads: "Nothing leaves the machine unless you turn on a feature that says it will." With no `team` setting the cockpit makes no outbound request.

### Security
- Team settings come only from the user-level `config.json`, never from environment variables or a repo's `.claude/settings.json`; environment variables can only tighten (`COCKPIT_TEAM=off`, `COCKPIT_TEAM_SHARE_LABELS=0`).
- Posts are signed with each member's key (HMAC-SHA256 over the method, path, timestamp and body hash) and rejected if the clock is more than 120 seconds off or the signature was already used. The token itself is never sent.
- The cockpit refuses to publish to `http://` unless the host is a literal loopback address, verifies certificates, has no setting to turn verification off, refuses to start with `NODE_TLS_REJECT_UNAUTHORIZED=0`, never follows redirects and never reads the board's response body. The board refuses to bind a non-loopback address without a certificate.
- A scrubber drops any label, subject, branch or project name that looks like a path, URL, email address or secret, and cuts text at 80 characters.
- The board page is served with a strict Content-Security-Policy, `nosniff` and `no-referrer`; every value is escaped before it is shown. The view token travels in a request header, never in a query string, and the view and post tokens can't stand in for each other.
- Request-size caps, per-IP and per-member rate limits, and server timeouts on the board.

## [1.6.1] - 2026-12-11

### Fixed
- Two repos with the same folder name no longer share a duration history: a project is now its folder name plus a short hash of its path (the path itself is never stored). History recorded by 1.6.0 doesn't match the new names, so each project's first ETA builds up again over its next 3 finished tasks.
- A task left open for more than 12 hours is no longer recorded in the duration history.
- In the AGENTS view, a lane's busy % stays at or below 100% on long sessions, and a later mission no longer counts busy time from earlier ones.
- Recording the first ETA's history no longer marks a waiting session active.

## [1.6.0] - 2026-12-11

### Added
- **AGENTS view (#14).** A **TASKS | AGENTS** switch on the Flight Plan, remembered across reloads. AGENTS draws one lane per agent, MAIN first and then the sub-agents in launch order: when each one was making tool calls, its idle gaps (no call for 60 seconds or more, hatched; MAIN waiting on its crew counts as idle), the tasks it ran, and a **busy at once** strip that shows how many agents were working at each moment, with the peak labelled. Hover a lane, or focus it and press Enter, for its busy %, idle gaps, tool calls, tokens, cost and marks.
- **Plan vs. actual (#15).** Each task's forecast is frozen when it starts, and the mission's ETA when its first task starts. Once every task is done, each task shows its forecast as a dashed ghost behind the real bar with the difference (over in amber, under in green), its card adds forecast, actual, ratio and what the forecast was based on, and the header gives the verdict: actual time against the plan, with the percentage.
- **A better first ETA.** The cockpit keeps a local history of task durations in `history.json` (day, project, agent type and duration only). Until a session's first task finishes, its forecasts use the median for that project and agent type (from at least 3 runs) instead of half the time so far. `historyDays` (default 90) sets how long records are kept, at most 5,000 of them; `"history": false` turns it off. The figure a session starts with is stored in its own log, so REPLAY forecasts as the live page did.

### Changed
- **Design pass.** Every text colour reaches 4.5:1 contrast in both themes (light amber is now `#a35a00`); nothing is smaller than 11 px; a cyan focus ring on everything you can Tab to; task rows take focus, Enter or Space pins their card and Esc closes it; reduced motion also stops the WAITING blink and the lamp pulse. Green, amber and red mean state only and cyan is the one accent: the clock, brand and the hover and selected states are neutral. The KPIs sit in four groups (progress, attention, crew, spend), zeros are dimmed, and the cost shows dollars large and tokens small. A mark sits on the row of the task its agent was running, not as a full-height line; dependency lines stay faint until their row is hovered or focused, and the critical path is an underline. Project and branch sit under the mission name. The legend lists only what is on screen. Below 1050 px the KPIs take one scrolling row and the header two. The theme button is an icon with a label, and the DEMO banner moved into the footer.

## [1.5.2] - 2026-12-11

### Fixed
- A session whose turn stopped without a Stop (Claude Code quit or crashed) reads IDLE after 30 silent minutes on its own page and in ALL SESSIONS alike, instead of ACTIVE on one and idle on the other after a restart. Its clock stops and the page stops redrawing every second (#35).
- The server starts listening before it loads saved history, so the event that starts it is no longer dropped when there's a lot of history. A session that gets an event before its history has loaded is loaded first, so nothing is lost or out of order. A session file that can't be read is now noted in `server.log` instead of being skipped silently (#36).
- A session that ends while Claude is waiting on a prompt no longer keeps the WAITING ON YOU banner and tab title (#37).

## [1.5.1] - 2026-12-11

### Changed
- Leaner code, same features: the hook and the CLI share one client, the server takes budget crossings and event kinds from `core.js`, and the page rewrites a panel only when it changes, so hovering the mission tabs or the crew is no longer reset every frame.
- A busy session is saved at least once a second instead of only once it goes quiet.
- `cli.js summary` uses your loop and budget settings instead of the defaults.
- The session list isn't rebuilt on every event when no ALL SESSIONS page is open, and a hidden session page stops polling it.

## [1.5.0] - 2026-12-10

### Added
- **Loop detection.** An agent going in circles gets an amber **LOOPING** badge on its crew card and its task row, an amber dot on the time axis, and a line in Comms saying why: the same file edited 6 times in 10 minutes without a successful shell command in between, the same shell command failing 3 times in a row, or the same call with the same result 4 times in a row. It clears once the pattern breaks or the agent finishes its turn. The thresholds can be changed under `loop` in `config.json`. To match repeats, the hook now adds a short hash of each shell command, taken after secrets are masked, to the event (#13).
- **Budgets per mission.** Press ✎ in the new **Budget** box to give the mission in view a budget in dollars, tokens or both, or set a default for every new mission with `COCKPIT_BUDGET_COST` / `COCKPIT_BUDGET_TOKENS` (or `budget` in `config.json`). The meter turns amber at 80% (`budget.warnAt`) and red when over. Crossing either line marks the time axis, logs it, adds "⚠ Budget" to the tab title while the mission is in flight, and shows a one-line note in Claude Code when the turn ends. Budgets warn; they never stop Claude (#16).
- The page sets budgets through a new endpoint, `POST /api/s/<id>/budget`, which takes requests only from the cockpit's own page (same origin, JSON, small body) and checks every value.

## [1.4.3] - 2026-12-10

### Fixed
- **PR summaries no longer show local paths.** Under "Files edited", a file outside the project (a scratch note in a temp folder, say) was listed by its full path, home folder included. Such files are now counted ("plus 3 files outside the project"), and files edited in a worktree are listed relative to the repository instead of under `.claude/worktrees/<name>/`. Older sessions' summaries are fixed too (#31).
- The footer's GitHub link is readable in dark mode: the footer text was 2.5:1 against the background and the link a dim grey. The text is now 5.6:1 and the link cyan (11.3:1); both pass WCAG AA in the light theme too.

## [1.4.2] - 2026-12-10

### Added
- **Mission tabs show where you are.** A finished mission's tab gets a green ✓, and the mission in flight gets a 🚀 and a cyan border, so M1, M2 and M3 read as done at a glance.

### Fixed
- An ended session no longer counts sub-agents as active. Ending a session now closes any agent that never reported back, such as one that was interrupted or relaunched to continue (#28).
- A session that starts in, or is compacted inside, a worktree (`<repo>/.claude/worktrees/<name>`, including a sub-agent's) is listed under the repository's name, not the worktree's. Saved sessions are rebuilt from their events, so older ones pick up the right name too (#29).

## [1.4.1] - 2026-12-10

### Changed
- **One cockpit window, not a pile of them.** When a new session starts its first feature while a cockpit page is open, that page is reused instead of a new window opening. A page whose session has ended moves to the new session; a page on a session that's still going shows a **FOLLOW IT →** link (✕ to dismiss), and so does the ALL SESSIONS page. If the page meant to move doesn't connect within 5 seconds (a frozen background tab, say), a window opens after all. Manual opens (`cli.js open`, `/cockpit`) are unchanged (#24).
- When a session ends, its page says so: "SESSION ENDED · This window switches to your next session" (or "You can close this window" with `COCKPIT_OPEN=never`).

## [1.4.0] - 2026-12-10

### Added
- **PR summaries.** A **COPY SUMMARY** button in the session header and a `cli.js summary [sessionId] [--mission N]` command. Both give the mission as Markdown ready to paste into a pull request: status and duration, a task table, the agents with tokens and cost, the files edited, and counts of errors and context compactions. The command reads saved sessions, so it works without the server. Set `COCKPIT_SUMMARY_FOOTER=0` (or `"summaryFooter": false`) to drop the "Tracked with Mission Cockpit" line. The skill tells Claude to use it when it opens a PR (#18).

### Changed
- Leaner repo, same behaviour: tests grouped by subject (core, hook, server, cli), duplicated and dead code removed, merged planning docs and unused images dropped. The server no longer writes `~/.claude/cockpit/server.pid`, which nothing read.

### Fixed
- File paths stay relative to the project after Claude `cd`s into a subfolder. Before, the same file could show up as `core.js`, `web/core.js` and an absolute path, and count three times in FILES CHANGED.
- Agents launched in parallel stay on their own row. A background launch used to close its row the moment it started, and the agent then showed up as an extra row with no name; agents of the same type could also swap rows.
- In the light theme, hex codes in task names, agent descriptions and the log (say `#fff`) show as typed instead of being recoloured.
- `cli.js summary --mission` without a number says it needs one, instead of printing "No mission NaN".

## [1.3.2] - 2026-12-10

### Added
- A footer with a link to the project on GitHub (#21).

## [1.3.1] - 2026-12-09

### Fixed
- `cli.js open <id>` for a session that does not exist now says "No session <id>" instead of "No active work". `POST /api/open` also reports `known`.
- The idle hint is a command you can paste: the full path to `cli.js`, and no double space when no id is given.

## [1.3.0] - 2026-12-08

### Changed
- **The page only opens while there is active work.** "Active" means a sub-agent is running or the current mission has a pending or in-progress task, and something happened in the last 10 minutes. Before, `/cockpit` and the skill opened the page for any session, even right after the skill loaded with nothing going on.
- `cli.js open` (and `/cockpit`) prints the URL and a reason instead of opening the browser when there is no active work. `--force` opens it anyway. `POST /api/open` takes `?force=1` and reports `idle`.
- The skill no longer tells Claude to open the page just because it loaded.
- The automatic open on a new mission also needs active work, so a to-do list filed already complete no longer opens the page.
- Upgrading takes effect at once: the hook and `cli.js` replace a running cockpit server from an older version (a newer one is left alone). The version comes from `plugin.json` only.

### Added
- A favicon: the plugin icon's Gantt bars and NOW line, as an inline SVG.
- **Launch board.** A pre-flight checklist (UPLINK, TELEMETRY, FLIGHT PLAN, CREW, COMMS → ALL SYSTEMS GO) plays once per tab and powers the panels on. Each live mission start shows a T-3 · T-2 · T-1 · LIFTOFF banner with an ignition sweep. Click or any key skips it, and it is off under `prefers-reduced-motion`.

### Fixed
- `/api/health` and `cli.js status` reported version 1.0.2.
- A session that starts again after it ended (for example a resume with the same id) is active again instead of staying "ended".

## [1.2.1] - 2026-12-08

### Fixed
- Header cells overlapped when the window was narrower than the header (the 1.2.0 ETA cell made that common): the ETA dash sat on the mission clock and the session picker covered STATUS. Now only the mission title, project, branch and session picker shrink (truncating); the clock, ETA and status keep their width.

## [1.2.0] - 2026-12-08

### Added
- **Critical path and ETA.** The chain of unfinished tasks that decides when the mission ends is outlined in cyan, arrows included. A header cell shows the estimated finish time ("≈ 14:32 (in 12m)", or DONE). It is an estimate: unstarted tasks are forecast at the median duration of finished ones.
- **Tokens and cost per agent.** Each sub-agent transcript is totalled on its own (matched by agent id, or by description when the id never arrived), and the Crew cards show tokens and cost. The MAIN card shows the rest.
- **Files per task.** Click a task to pin its panel with a FILES list: edited files first (✎ count), then files read, newest first. Files are credited to the tasks their owner has in progress at the time; when main runs two tasks at once, both get them. Esc or a click elsewhere closes it.
- **Light theme.** Follows `prefers-color-scheme`; the ☀/☾ header button overrides it and is remembered.

### Changed
- The forecast (`Core.forecast`) moved from the page into `core.js`, so it is tested.
- Read events carry the file as `path`; `file` stays edits-only, so "Files changed" means the same as before.

## [1.1.0] - 2026-12-08

### Added
- **Waiting on you.** Permission prompts and questions (Claude Code's `Notification` hook, blocking types only) show an amber banner with a timer, a blinking status and "⚠ Waiting" in the tab title. The hangar shows it too.
- **Stalled tasks.** An in-progress task with no activity from its owner for 5 minutes, while Claude is working, gets a red outline, a "STALLED" label and a KPI tile. Waiting on you or a stopped session doesn't count. A call still running (an async `PreToolUse` hook records its start) keeps the task busy, so a long build isn't flagged; after 30 minutes it's treated as hung.
- **Failures.** Failed tool calls (`PostToolUseFailure`) get a red marker on the Gantt and a red line in Comms; a sub-agent that errors shows FAILED. Interrupts (Esc) don't count, and failed edits don't count as changed files.
- **Context compaction** (`PreCompact`) leaves a violet marker on the Gantt.
- **Tokens and cost** per mission. On each Stop the hook adds up usage from the session transcript and its sub-agents' transcripts, counting each message once, and prices it at API list prices.
- **Replay.** A REPLAY button (or `?replay`) plays a recorded session back with quiet gaps squeezed.
- The demo shows all of the above.

### Changed
- CI tests ubuntu and Windows on Node 18, 20 and 22. macOS runs one best-effort job: GitHub's macOS runners were often out of capacity, and the cancelled jobs failed whole runs.

## [1.0.2] - 2026-12-08

### Security
- Each server run writes a random token to `~/.claude/cockpit/token`, readable only by your user, and POSTs must carry it. This replaces the fixed `x-cockpit: 1` header.
- Before sending, the hook and CLI challenge the server with a fresh nonce and check the reply is `HMAC(token, nonce)`. A program holding the port without the token gets no prompts or commands, even if it claims to be Mission Cockpit.
- On port 80, `Host` headers without a port are accepted, because browsers and Node drop `:80`.

### Changed
- A running 1.0.0 or 1.0.1 server is asked to shut down on the first hook or CLI call, and 1.0.2 takes its place. One event is dropped during the switch.
- `cli.js stop` leaves the port alone if the program holding it isn't this cockpit.

## [1.0.1] - 2026-12-08

### Security
- The server refuses requests whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` on the cockpit port, so a DNS-rebinding page can't read sessions or post events.
- The server accepts only the event kinds the plugin sends and drops nested fields, so the stored log every page replays holds only known shapes.
- Before sending, the hook checks `/api/health` says the port is Mission Cockpit, so prompts and commands never go to another program on that port. The server now logs a port clash to `server.log` instead of exiting without a word.

## [1.0.0] - 2026-12-08

### Added
- Flight plan: a live Gantt chart of tasks with dependency arrows, a NOW line, forecast bars and blocked-task outlines; hover a task to highlight its chain.
- Crew panel: the main agent and every sub-agent, with their tasks, run time and last action.
- Comms: a live activity feed of prompts, task changes, agent launches and tool calls.
- Missions: each new feature in a session gets its own tab; the hangar page lists all sessions.
- Opens the browser automatically on the first task or agent of a feature, once per feature.
- `cockpit` skill: planning rules that make the chart rich, and `/cockpit` open, status, demo and stop.
- Demo mode: the page plays a simulated session when it isn't served by the local server.
- Local-only server, secret masking, 14-day history and automatic shutdown after 8 quiet hours.
