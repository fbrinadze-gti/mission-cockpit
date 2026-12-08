# Changelog

This project follows [Semantic Versioning](https://semver.org/). Changes are listed newest first.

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
