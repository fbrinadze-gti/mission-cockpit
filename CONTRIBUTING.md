# Contributing to Mission Cockpit

Thanks for helping! Good first contributions are listed on the [Roadmap](README.md#roadmap) and in issues labeled `good first issue`.

## Set up

You need Node 18 or later. There are no dependencies and no build step.

```bash
git clone https://github.com/fbrinadze-gti/mission-cockpit
cd mission-cockpit
npm test            # unit + end-to-end tests
npm run demo        # plays a scripted session in your browser
claude --plugin-dir ./mission-cockpit   # try your changes in a real Claude Code session
```

Run `npm run stop` to stop the local server after you change server code, so the next event starts the new version.

## Where things live

| Path | What it is |
|---|---|
| `mission-cockpit/hooks/hooks.json` | Which Claude Code events are captured |
| `mission-cockpit/scripts/hook.js` | Hook payload → cockpit event |
| `mission-cockpit/scripts/server.js` | Local server, storage, browser opening |
| `mission-cockpit/web/core.js` | Event → state reducer, shared by server and page; also the demo script |
| `mission-cockpit/web/index.html` | The cockpit page (vanilla JS + SVG) |
| `mission-cockpit/skills/cockpit/SKILL.md` | Instructions Claude reads |
| `tests/` | `node:test` suites |

## Ground rules

- **Never block Claude.** Hooks must exit 0 fast, even on bad input or a dead server.
- **No runtime dependencies.** The plugin has to work right after install.
- **Local only.** Don't add anything that sends data off the machine.
- **State logic goes in `core.js`** so the server and the page stay in sync. Add a test for every new event kind.
- **Check the page by eye.** Run `npm run demo` and look at it before opening a PR that changes the UI. Include a screenshot.

## Pull requests

1. Fork the repo and create a branch: `feat/critical-path`, `fix/windows-open`.
2. Keep each PR focused on one change. Update `CHANGELOG.md` under an `Unreleased` heading.
3. Make sure `npm test` passes. CI runs it on Linux and Windows (macOS on demand).

## Reporting bugs

Use the bug report template. Attach the newest file from `~/.claude/cockpit/sessions/` if you can; it's the exact event log the page was drawing. Check it for anything private first.
