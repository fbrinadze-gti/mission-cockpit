# Repo link (#21) and PR mission summary (#18) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a repo link in the page footer (v1.3.2, PR 1), then a Markdown mission summary for PRs from a COPY SUMMARY button and `cli.js summary` (v1.4.0, PR 2).

**Architecture:** One pure function, `Core.missionReport()` in `web/core.js`, used by both the page and the CLI. The CLI replays the saved session file (`<cfg.dir>/sessions/<id>.json`) through `Core`, so it needs no server. The one setting (`summaryFooter`) reaches the page as a field in the SSE `init` payload.

**Tech Stack:** Node ≥18, no dependencies, `node --test`, plain ES5 in `core.js` and `index.html`.

**Spec:** `docs/superpowers/specs/2026-12-10-repo-link-and-pr-summary-design.md`

## Global Constraints

- No runtime dependencies. Nothing sent off the machine.
- `core.js` must run in Node and in the browser: `var`/`function`, no Node or DOM APIs.
- Tests: `npm test` on Node 18, 20 and 22, Linux and Windows. No `t.assert.snapshot`.
- Repo URL, exactly: `https://github.com/fbrinadze-gti/mission-cockpit`
- Versions: PR 1 → `1.3.2`; PR 2 → `1.4.0`. Bump `package.json` and `mission-cockpit/.claude-plugin/plugin.json`, and add a CHANGELOG entry dated 2026-12-10.
- Never push to `main`; never merge a PR.

## Review Focus

1. A task subject or mission label containing `|` or a newline must not break the Markdown table. Pipes become `\|`, and whitespace collapses (Task 3).
2. A mission that's still running: tasks not yet started show `—`, running ones are timed to `opts.now`, and the status reads `in progress (d/t tasks)` (Task 3).
3. Unknown models (`cost: null`) or no `usage` event yet must print `—`, never `$NaN` or `null` (Task 3).
4. On Windows, picking the default session by folder must ignore case and slash direction (Task 4, `samePath`).
5. A `summary` call with no saved sessions, an unknown id or a missing `--mission N` must exit 1 with a one-line message, never a stack trace (Task 4).

---

## PR 1: #21 on branch `feat/21-repo-link` (this worktree)

### Task 1: Footer with the repo link

**Files:**
- Modify: `mission-cockpit/web/index.html` (CSS block near `#demo`, about line 154; markup after `<section id="hangar"></section>`)
- Modify: `tests/server.test.js` (test `health and page are served`)
- Modify: `package.json`, `mission-cockpit/.claude-plugin/plugin.json`, `CHANGELOG.md`

- [ ] **Step 1: Add the failing assertion** to `health and page are served`:
  ```js
  const page = (await req('GET', '/s/abc')).body;
  assert.match(page, /<footer id="foot">[\s\S]*href="https:\/\/github\.com\/fbrinadze-gti\/mission-cockpit" target="_blank" rel="noopener"/);
  ```
- [ ] **Step 2: Run** `npm test`. Expected: FAIL in `health and page are served`.
- [ ] **Step 3: Add the footer.** Markup, exactly: `<footer id="foot">MISSION COCKPIT · <a href="https://github.com/fbrinadze-gti/mission-cockpit" target="_blank" rel="noopener">GitHub ↗</a></footer>`. CSS: one line high, left-aligned, `color:var(--faint)`, `border-top:1px solid var(--line)`, `flex-shrink:0`, small letter-spaced text like `.panel h2`. The link uses `var(--dim)` and turns amber on hover like `.btn`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Look at it.** Run `npm run demo` and check the footer in dark and light themes and on ALL SESSIONS. The `#demo` badge (fixed, bottom-right) must not cover the link.
- [ ] **Step 6: Bump to 1.3.2** and add a CHANGELOG entry: `## [1.3.2] - 2026-12-10` / `### Added` / `- A footer with a link to the project on GitHub (#21).`
- [ ] **Step 7: Commit** with the message `feat: repo link in the page footer (v1.3.2, #21)`.

### Task 2: Open PR 1

- [ ] Run `npm test`, push `feat/21-repo-link`, and run `gh pr create` with a body that has `Closes #21`, the spec and plan paths (both committed on this branch), and a test note. Stop there; don't merge.

---

## PR 2: #18 on branch `feat/18-pr-summary`, a new branch off `origin/main`

When PR 1 merges first, rebase onto `main`. The only conflicts will be the version numbers and the CHANGELOG; keep both entries and use 1.4.0.

### Task 3: `Core.missionReport()`

**Files:**
- Modify: `mission-cockpit/web/core.js` (helpers and the function before `demoScript`; add `missionReport` to the returned object)
- Create: `tests/v140.test.js`, `tests/fixtures/demo-summary.md`
- Modify: `package.json` (`test` script: append `tests/v140.test.js`)

**Interfaces:**
- Produces: `Core.missionReport(st, m, opts) -> string | null`. `m` defaults to `st.mission`. `opts.footer` defaults to `true`, and `opts.now` defaults to `Date.now()`, used only for unfinished work. Returns `null` when mission `m` doesn't exist.

**Output format (exact):**
```
## Mission <n>: <label, trunc 100>

**Started** <YYYY-MM-DD HH:MM> UTC · **Duration** <dur> · **Status** <complete|in progress> (<done>/<total> tasks)

### Tasks

| # | Task | Status | Agent | Time |
|---|---|---|---|---|
| <id> | <subject, trunc 80> | <done|in progress|blocked|pending> | <agent type | owner | main | —> | <dur or —> |

### Agents

| Agent | Description | Tool calls | Tokens | Cost |
|---|---|---|---|---|
| <type> | <desc, trunc 60> | <tools> | <tokens or —> | <$x.xx or —> |

### Files edited

- `<path>`

**Errors** <n> · **Context compactions** <n> · **Tokens** <tokens or —> · **Cost** <$x.xx or —> (API list prices)

<sub>Tracked with [Mission Cockpit](https://github.com/fbrinadze-gti/mission-cockpit)</sub>
```
- Leave out the Agents section when there are no agents, and the Files section when there are no edited files. The `<sub>` line appears only when `opts.footer !== false`. Sections are separated by one blank line, and the output ends with a single `\n`.
- `dur(ms)`: `45s`, `4m 12s`, `1h 05m`. `tokens(n)`: `950`, `61k`, `653.5k`, `1.2M` (one decimal, with a trailing `.0` dropped).
- Task time: `done - started`, or `now - started` while in progress, or `—` if not started. Mission duration: from `started` to the latest `done` when complete, otherwise to `now`.
- A pending task shows `blocked` when `isBlocked(st, tk)`. The agent column shows `st.agents[tk.agentKey].type`, else `tk.owner`, else `—` if pending, else `main`.
- Files: the union of `touched` keys with `edits > 0` across the mission's tasks, sorted.
- Errors and compactions: `st.marks` of kind `err` and `compact` with `t` from the mission's start up to the next mission's start.
- Tokens and cost: `missionUsage(st, m)`.
- **Which agents count:** `missionAgents(st, m) -> agent[]` is written by the user in this session (Learning mode). Contract: an agent linked to one of this mission's tasks is included, and an agent from another mission is not.

- [ ] **Step 1: Write the failing tests** in `tests/v140.test.js`. Use a `run(events)` helper like the one in `core.test.js`, and a `demoState()` that applies `Core.demoScript()` with `t` starting at `Date.UTC(2026, 11, 10, 14, 0, 0)` and adding each delay.
  - `demo summary matches the fixture`: `Core.missionReport(demoState(), 1)` equals `tests/fixtures/demo-summary.md`, with CRLF normalised to LF. When `UPDATE_FIXTURES=1`, write the fixture instead.
  - `no mission gives null`: a state with only a `prompt` event gives `null`, and so does mission 5 of the demo.
  - `pipes and newlines cannot break the table`: a task with subject `'a | b\nc'` gives a row containing `| a \| b c |`.
  - `a running mission is timed to now`: tasks 1 (completed) and 2 (in_progress, started at T) with `opts.now = T + 65000`. The output matches `/\*\*Status\*\* in progress \(1\/2 tasks\)/` and the row for task 2 ends `| 1m 05s |`. An unstarted task 3 ends `| — |`.
  - `missing usage and unknown cost show a dash`: with no `usage` event the output matches `/\*\*Tokens\*\* — · \*\*Cost\*\* —/`. After a usage event with `cost: null` it matches `/\*\*Cost\*\* — /`.
  - `footer can be turned off`: `{ footer: false }` doesn't match `/Tracked with/`.
  - `agents belong to their own mission`: two missions, each with an agent linked to a task. Mission 1's report has the first agent's description and not the second's.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests fail (`missionReport is not a function`).
- [ ] **Step 3: Implement** `missionReport` and its private helpers (`mdCell`, `fmtDur`, `fmtTokens`, `fmtCost`, `utcMinute`). Put a `TODO(human)` stub in `missionAgents` and have the user fill it in.
- [ ] **Step 4: Generate the fixture** with `UPDATE_FIXTURES=1 node --test tests/v140.test.js`, then read `tests/fixtures/demo-summary.md` and check it by eye against the format above.
- [ ] **Step 5: Run** `npm test`. Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat: Core.missionReport for PR summaries (#18)`.

### Task 4: `summaryFooter` setting and `cli.js summary`

**Files:**
- Modify: `mission-cockpit/scripts/config.js` (exports)
- Modify: `mission-cockpit/scripts/cli.js` (arg parsing, a `summary` branch before `ensureServer()`, usage line)
- Test: `tests/v140.test.js`

**Interfaces:**
- Consumes: `Core.missionReport(st, m, { footer })`
- Produces: `cfg.summaryFooter: boolean`, which is `process.env.COCKPIT_SUMMARY_FOOTER !== '0' && file.summaryFooter !== false`

- [ ] **Step 1: Write the failing tests.** Use a temporary `COCKPIT_DIR` containing `sessions/<id>.json` files written directly as `{ id, events }`. Spawn `cli.js` with that env, and use `cwd` where needed.
  - `cli summary prints the mission for a session id`: exit 0, and stdout starts with `## Mission 1:`.
  - `cli summary --mission picks that mission`: a two-mission session with `--mission 2` prints `## Mission 2:`.
  - `cli summary defaults to the newest session in this folder`: session A has `session_start.cwd` set to a temp project dir, and the newer session B has another cwd. Run from the project dir and A's label is printed. On Windows, write A's cwd in upper case to exercise `samePath`.
  - `cli summary explains what is missing`: an unknown id exits 1 and matches `/No session nope/`. A session with no mission exits 1 and matches `/No mission/`. `--mission 9` exits 1 and matches `/No mission 9/`. With no sessions dir it exits 1 and matches `/No saved sessions/`. None of these outputs contain `    at ` (a stack trace).
  - `COCKPIT_SUMMARY_FOOTER=0 drops the footer`: stdout doesn't match `/Tracked with/`.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests fail.
- [ ] **Step 3: Implement.** Parse `--mission N` by removing it and its value from `args` before the existing destructuring. Add `if (cmd === 'summary') return summary(arg, mission);` above `const h = await ensureServer();`. `summary()` reads `path.join(cfg.dir, 'sessions')`. An explicit id maps to `id.replace(/[^\w.-]/g, '_') + '.json'`, the same rule as `server.js` `save()`. With no id, sort files by modified time, newest first, and take the first whose `session_start` event's `cwd` satisfies `samePath(cwd, process.cwd())`, or the newest overall. `samePath` compares `path.resolve` results, ignoring case on `win32`. Replay that file through `Core`, print the report, and set `process.exitCode = 1` with the message for each failure case. Add `summary [sessionId] [--mission N]` to the usage line.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** with the message `feat: cli.js summary prints a mission as Markdown (#18)`.

### Task 5: COPY SUMMARY button

**Files:**
- Modify: `mission-cockpit/scripts/server.js` (the `init` send in the `/api/s/:id/stream` route)
- Modify: `mission-cockpit/web/index.html` (button after `#replay-btn`, a `summaryFooter` var, the `init` handler, the click handler)

**Interfaces:**
- Consumes: `Core.missionReport`, `cfg.summaryFooter`, the page's `curMission()` and `st`
- Produces: the `init` payload gains `summaryFooter: boolean`

- [ ] **Step 1: Server.** `send(res, 'init', { id: s.id, events: s.events, summaryFooter: cfg.summaryFooter })`.
- [ ] **Step 2: Page.** Add `<button class="btn" id="copy-btn" title="Copy this mission as Markdown for a pull request">COPY SUMMARY</button>` right after `#replay-btn`. Add `var summaryFooter = true;`, and in `init` set `summaryFooter = d.summaryFooter !== false;`. On click, call `Core.missionReport(st, curMission(), { footer: summaryFooter })`. Do nothing when the result is `null`. Use `navigator.clipboard.writeText` when it exists, otherwise a temporary off-screen `<textarea>` with `select()` and `document.execCommand('copy')`. Change the button text to `COPIED ✓` for 1.5 s. ES5 only.
- [ ] **Step 3: Run** `npm test`. Expected: all pass.
- [ ] **Step 4: Check it in the browser.** Run `npm run demo`, click COPY SUMMARY, and paste into a GitHub comment preview or the PR body draft. Confirm the tables render, and that the button is hidden on ALL SESSIONS (`#picker-cell` is hidden there).
- [ ] **Step 5: Commit** with the message `feat: COPY SUMMARY button (#18)`.

### Task 6: Docs, version and PR 2

**Files:** `mission-cockpit/skills/cockpit/SKILL.md`, `README.md` (Settings and Commands), `mission-cockpit/README.md` if it has the same sections, `CHANGELOG.md`, `package.json`, `plugin.json`

- [ ] **Step 1:** In SKILL.md, add a commands-table row: "a PR summary", "summarize the mission" → `node <base>/../../scripts/cli.js summary`. Add a sentence: "When you open a pull request for work tracked in the cockpit, run `cli.js summary` and use its output in the PR body."
- [ ] **Step 2:** In the README, add `summaryFooter` / `COCKPIT_SUMMARY_FOOTER` to Settings, and `summary [sessionId] [--mission N]` plus the COPY SUMMARY button to Commands.
- [ ] **Step 3:** Bump to 1.4.0 and add a CHANGELOG entry under `### Added` describing the button, the command and the setting, ending with `(#18)`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass. Commit with the message `docs: PR summary command, button and setting (v1.4.0, #18)`.
- [ ] **Step 5:** Push `feat/18-pr-summary` and open a PR with `Closes #18`. Paste the output of `cli.js summary` for this very mission into its body. Stop there; don't merge.
