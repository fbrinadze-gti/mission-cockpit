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

See [How it works](README.md#how-it-works) for the hooks, scripts, reducer and skill. Under `mission-cockpit/`:

- `web/index.html` is the cockpit page (vanilla JS + SVG), with its script in `web/page.js`. `web/gantt.js` is the Flight Plan renderer (TASKS and AGENTS views), shared by the cockpit page and the board page.
- `web/board.html`, `web/board.css` and `web/board-page.js` are the team board page.
- `scripts/sessions.js` holds session state, saving and retention. `scripts/server.js` is the local HTTP, auth and routing.
- `scripts/gitremote.js` reads the git remote for the project id. `scripts/team.js` is the opt-in publisher. `scripts/board.js` is the board server.

`tests/` holds `node:test` suites named by subject. **Each new test file must be added to the explicit list in the `test` script of `package.json`**, or CI won't run it. See [docs/team-board.md](docs/team-board.md) for how a board is set up.

## Ground rules

- **Never block Claude.** Hooks never delay Claude or the terminal, and every failure exits 0 with no output, even on bad input or a dead server. One hook may stay open beside a prompt that is already waiting for the user: `scripts/ask.js`, on `PermissionRequest`. Its notes waiter runs in the background (`asyncRewake`). Anything else that waits is a bug. After changing either, repeat the live check in [scripts/spike-dialog.md](scripts/spike-dialog.md).
- **No runtime dependencies.** The plugin has to work right after install.
- **Nothing leaves the machine unless you turn on a feature that says it will.** Only two do, both off by default: the team board and phone access (`remoteHost`). Don't add anything else that sends data off the machine, and don't widen what the team board sends: its payload is an allowlist built in `web/core.js` and every new field needs a test that shows what it carries. Team settings are read only from the user-level `config.json`, and nothing may turn certificate checks off.
- **State logic goes in `core.js`** so the server and the page stay in sync. Add a test for every new event kind.
- **Check the page by eye.** Run `npm run demo` and look at it before opening a PR that changes the UI. Include a screenshot.

## Pull requests

1. Fork the repo and create a branch: `feat/critical-path`, `fix/windows-open`.
2. Keep each PR focused on one change. Update `CHANGELOG.md` under the `[Unreleased]` heading, and the docs the change touches (README, `mission-cockpit/README.md`, `docs/team-board.md`).
3. Make sure `npm test` passes. CI runs it on Node 18, 20 and 22 on Linux and Windows (macOS on demand).

## Reporting bugs

Use the bug report template. Attach the newest file from `~/.claude/cockpit/sessions/` if you can; it's the exact event log the page was drawing. Check it for anything private first.
