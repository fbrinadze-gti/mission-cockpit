# Changelog

This project follows [Semantic Versioning](https://semver.org/). Changes are listed newest first.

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
