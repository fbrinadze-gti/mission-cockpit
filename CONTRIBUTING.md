# Contributing to Mission Cockpit

Thanks for helping! Good first contributions are listed on the [Roadmap](README.md#roadmap) and in issues labeled `good first issue`.

## Set up

You need Node 18 or later. There are no dependencies and no build step.

```bash
git clone https://github.com/fbrinadze-gti/mission-cockpit
cd mission-cockpit
npm test            # unit + end-to-end tests
npm run demo        # plays a scripted session in your browser
npm run demo -- --team   # same, plus a local team board with two simulated members
claude --plugin-dir ./mission-cockpit   # try your changes in a real Claude Code session
```

Run `npm run stop` to stop the local server after you change server code, so the next event starts the new version.

## Where things live

See [How it works](README.md#how-it-works) for how the parts talk. Under `mission-cockpit/`:

| Path | What it is |
|---|---|
| `hooks/hooks.json`, `hooks/codex-hooks.json` | What Claude Code and Codex run, and when |
| `scripts/hook.js`, `scripts/codex.js` | Turns hook payloads into events and masks secrets |
| `scripts/ask.js` | Waits beside a question or plan prompt, and hands over notes |
| `scripts/server.js`, `scripts/config.js` | Local HTTP, keys and routing; settings |
| `scripts/sessions.js` | Session state, saving and retention |
| `scripts/replies.js` | Pairing, open cards and notes, in memory only |
| `scripts/push.js` | Phone alerts: encryption, devices and when one goes out |
| `scripts/plans.js`, `scripts/changes.js` | Saved plan versions; the read-only git diff |
| `scripts/cli.js`, `scripts/doctor.js`, `scripts/mcp.js`, `scripts/history.js` | Commands, install checks, MCP server, duration history |
| `scripts/gitremote.js`, `scripts/team.js`, `scripts/board.js` | Project id; opt-in publisher; board server |
| `web/core.js` | The reducer and story, shared by server and page |
| `web/index.html`, `web/page.js` | The cockpit page (vanilla JS and SVG) |
| `web/motion.js` | Page changes, gliding rows, the sheet and the phone swipes |
| `web/gantt.js` | The timeline chart, shared with the board |
| `web/reply.js`, `web/reply.css` | Pairing, answer cards, plan review and notes |
| `web/sessions.js` | The session list (groups, search, Later and keys) and the shared clock on All sessions |
| `web/plan.js` | Plan display, diff and matching |
| `web/qr.js` | The QR code of the phone link |
| `web/review.js`, `web/review.css` | Changes by task and the recap picture |
| `web/sw.js`, `web/manifest.webmanifest`, `web/icon-180.png` | The worker that shows phone alerts; the Home Screen app |
| `web/alerts.js` | The Alerts panel: desktop notifications, phone alerts, the phone link |
| `web/share.js` | The finish moment and the picture to share |
| `web/board.html`, `web/board.css`, `web/board-page.js` | The team board page |

A new file in `web/` also needs adding to the server's static list and to `.github/workflows/pages.yml` (all but `sw.js`: the live demo has no alerts). `scripts/spike-dialog.md` is the live check for answering.

`tests/` holds `node:test` suites named by subject. **Each new test file must be added to the explicit list in the `test` script of `package.json`**, or CI won't run it. See [docs/team-board.md](docs/team-board.md) for how a board is set up.

## Ground rules

- **Never block Claude.** Hooks never delay Claude or the terminal, and every failure exits 0 with no output, even on bad input or a dead server. One hook may stay open beside a prompt that is already waiting for the user: `scripts/ask.js`, on `PermissionRequest`. Its notes waiter runs in the background (`asyncRewake`). Anything else that waits is a bug. After changing either, repeat the live check in [scripts/spike-dialog.md](scripts/spike-dialog.md).
- **No runtime dependencies.** The plugin has to work right after install.
- **Nothing leaves the machine unless you turn on a feature that says it will.** Only three do, all off by default: the team board, phone access (`remoteHost`) and phone alerts. Don't add anything else that sends data off the machine, and don't widen what the team board sends: its payload is an allowlist built in `web/core.js` and every new field needs a test that shows what it carries. A phone alert carries the project's name and question or plan, never their text (`scripts/push.js`); don't widen that either. Team settings are read only from the user-level `config.json`, and nothing may turn certificate checks off.
- **State logic goes in `core.js`** so the server and the page stay in sync. Add a test for every new event kind.
- **Check the page by eye.** Run `npm run demo` and look at it before opening a PR that changes the UI. Include a screenshot.

## Pull requests

1. Fork the repo and create a branch: `feat/critical-path`, `fix/windows-open`.
2. Keep each PR focused on one change. Update `CHANGELOG.md` under the `[Unreleased]` heading, and the docs the change touches (README, `mission-cockpit/README.md`, `docs/team-board.md`).
3. Make sure `npm test` passes. CI runs it on Node 18, 20 and 22 on Linux and Windows (macOS on demand).

## Reporting bugs

Use the bug report template. Attach the newest file from `~/.claude/cockpit/sessions/` if you can; it's the exact event log the page was drawing. Check it for anything private first.
