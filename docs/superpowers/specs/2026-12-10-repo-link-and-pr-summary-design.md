# Repo link (#21) and mission summary for PRs (#18): design

Approved 2026-12-10. Two PRs, #21 first.

## Intent

- **#21:** anyone looking at a cockpit page can find the project. Put a link to the GitHub repo at the bottom of the page.
- **#18:** after Claude builds a feature, the PR description takes manual piecing together (tasks, files, agents, cost). The cockpit already knows all of it. Turn a mission into Markdown ready to paste into a PR.

## Goals

- #21: a one-line footer with the repo link, on the session page and on ALL SESSIONS, in both themes.
- #18: `Core.missionReport(st, m, opts)` in `web/core.js`; a **COPY SUMMARY** button; `node scripts/cli.js summary [session] [--mission N]`; a "Tracked with Mission Cockpit" footer line in the summary that can be turned off.

## Non-goals

- Exporting a replayable mission (that's #12).
- Posting the summary to GitHub automatically. The CLI prints to stdout, and `gh pr create --body "$(…)"` does the rest.
- Version text in the page footer.

## Constraints

- No runtime dependencies (CONTRIBUTING.md). Nothing leaves the machine; a link the user clicks doesn't count.
- `core.js` runs in Node and in the browser, so `missionReport()` uses only ES5-level code and no Node or DOM APIs.
- Tests run with `node --test` on Node 18, 20 and 22 on Linux and Windows. No snapshot API (that needs Node 22.3 or later), so the snapshot is a fixture file.
- Hooks must stay fast. Nothing here touches `hook.js`.

## Approaches considered

**#21 placement**
- **Chosen:** a `<footer>` strip under the panels. The issue asks for the bottom, and the body is a flex column, so the footer takes about 22px from `main` and also shows on ALL SESSIONS.
- Rejected: a GitHub button in the header. It's already crowded at narrow widths, and the issue says bottom.

**#18 CLI data source**
- **Chosen:** the CLI reads `~/.claude/cockpit/sessions/<id>.json` and replays its events through `Core`. The server writes that file within 1 s of each event, so this needs no server and no new route.
- Rejected: `GET /api/s/:id/summary` on the server. It's more code, and the server would have to be running.

## Decisions

- **Versions:** #21 ships as v1.3.2 and #18 as v1.4.0. Issue #10 was renamed to v1.5.0 to free up 1.4.0. Bump `plugin.json`, `package.json` and the CHANGELOG in each PR, because Claude Code only updates a plugin when its version changes.
- **Footer (#21):** left-aligned "MISSION COCKPIT · GitHub ↗" linking to `https://github.com/fbrinadze-gti/mission-cockpit`, opening in a new tab with `rel="noopener"`. Muted colour from the theme variables.
- **Report contents (#18):** title (mission label), start (UTC, `YYYY-MM-DD HH:MM UTC`), duration and status; a task table (# · task · status · agent · time); agents (type, description, tool calls, tokens, cost); files edited (tasks' `touched` entries with edits, already relative to the project); counts of errors and context compactions; total tokens and cost, noting that cost is at API list prices; and the optional footer. Pipes in table cells are escaped.
- **Footer setting:** `summaryFooter` in config.json, or `COCKPIT_SUMMARY_FOOTER=0`. On by default. The CLI reads it from `config.js`, and the server adds it to the page's `init` payload.
- **Button:** next to REPLAY in the header. It copies the mission in the selected tab, or the live mission when following. It uses `navigator.clipboard` and falls back to a selected textarea.
- **CLI:** `summary [sessionId] [--mission N]`. The default session is the newest one whose `session_start` cwd matches the current folder, or the newest overall. When there's no mission, it prints a clear message and exits 1.
- **Skill:** one line in `skills/cockpit/SKILL.md` saying Claude can run `cli.js summary` when asked to open a PR.

## Left to the builder

- Which agents count toward a mission (by launch time, by linked task, or both).
- Exact duration format and column widths.
