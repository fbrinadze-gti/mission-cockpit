# Reading the cockpit from scripts, CI and Claude

Mission Cockpit has a small read-only API, JSON output on two commands, a `wait` command and an optional MCP server. All of them return the same session state, described in [api-v1.schema.json](api-v1.schema.json). Nothing here can change a session.

## The HTTP API

The local server listens on `127.0.0.1:47777` (or `COCKPIT_PORT`). Every request needs a key in the `x-cockpit` header:

- the **page key**, the 64 hex characters after `#k=` in the link the cockpit prints (`node mission-cockpit/scripts/cli.js url`), or
- the **token** in `~/.claude/cockpit/token`, which only your user can read.

The page key can also go in a `?k=` query parameter; the token never goes in a URL. Requests without a valid key get `403 {"ok":false}`, and requests addressed to any host other than `127.0.0.1` or `localhost` get `421`.

| Route | Returns |
|---|---|
| `GET /api/v1/sessions` | `{ "api": 1, "sessions": [...] }`: every session, newest activity first, with its id, project, branch, label, status, lane, mission and task counts |
| `GET /api/v1/s/<id>/state` | The session's state (below) for its current mission |
| `GET /api/v1/s/<id>/state?mission=N` | The same for mission N; `404` if the session or mission doesn't exist |

```bash
KEY=$(node mission-cockpit/scripts/cli.js url | sed 's/.*#k=//')
curl -s -H "x-cockpit: $KEY" http://127.0.0.1:47777/api/v1/sessions
```

### Session state

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Session id |
| `api` | `1` | API version |
| `project`, `branch` | string or null | The project folder's name and the git branch |
| `status` | `active`, `waiting`, `idle`, `ended` | Whether Claude is working, waiting on you, idle, or the session has ended |
| `waiting` | `{text, since}` or null | Claude is waiting on a permission prompt or a question |
| `mission` | integer or null | The mission the `tasks` belong to |
| `missions[]` | `{n, label, state, done, total}` | Every mission; `label` is the start of the prompt that began it; `state` is `done`, `live` (the current mission of a session that hasn't ended) or empty |
| `tasks[]` | object | The mission's tasks: `id`, `subject`, `status` (`pending`, `in_progress`, `completed`), `blocked`, `blockedBy` (task ids), `stalled`, `looping`, `agent` (sub-agent type, or null for the main agent), `started` and `done` (epoch ms or null) |

The state carries task subjects and mission labels (the start of the prompt that began each mission), as the page shows them. It never carries file paths, shell commands, tool calls, other prompt text or the working folder.

**Versioning.** Fields may be added within `api: 1`. Renaming or removing one would be `api: 2` at new routes. The page's own routes (`/api/sessions`, the streams) are not part of this API and can change.

## Commands

Run them with `node mission-cockpit/scripts/cli.js <command>`.

| Command | Prints |
|---|---|
| `status --json` | `{ "api": 1, "version", "url", "sessions": [...] }`, starting the server if needed |
| `summary [sessionId] --json [--mission N]` | The session state, read from disk, so no server is needed. With no id: the newest session started in the current folder |
| `wait [sessionId] [--mission N] --until done\|blocked\|waiting [--timeout 30m]` | One line when the condition holds |

`wait` checks every 2 seconds:

- `done`: every task of the mission is completed;
- `blocked`: a task is waiting on another that isn't done;
- `waiting`: Claude is waiting on you.

With no `--mission` it watches the current mission. Until Claude files the first task of a new mission, the current one is still the previous mission, which may already be done, so a script that starts with the prompt should pass `--mission N` (the next number after `mission` in `summary --json`). A mission that doesn't exist yet is waited for. If the cockpit server stops while `wait` runs, `wait` starts it again. `--timeout` takes `90s`, `30m` or `2h` (default `30m`).

| Exit code | Meaning |
|---|---|
| 0 | The condition holds |
| 124 | Timed out |
| 1 | Error, such as no such session |
| 2 | Bad arguments |

```bash
# In CI or a script: wait for mission 3 in this folder's newest session, at most an hour.
node mission-cockpit/scripts/cli.js wait --mission 3 --until done --timeout 1h && npm run deploy
```

## MCP server (opt-in)

`cli.js mcp` is a read-only [MCP](https://modelcontextprotocol.io) server on stdio, so Claude can check the plan before it reports back. It isn't registered by the plugin, because every MCP tool takes up context in every session. Register it yourself, with the path to the installed plugin:

```bash
claude mcp add cockpit -- node /path/to/mission-cockpit/scripts/cli.js mcp
```

| Tool | Returns |
|---|---|
| `cockpit_status` | The current mission: label, state, tasks done, and whether Claude is waiting |
| `cockpit_blocked_tasks` | The current mission's blocked, stalled or looping tasks, each with a recovery prompt; for a looping task that names the failing command or file, as the page's COPY RECOVERY PROMPT does |
| `cockpit_mission_summary` | A mission as Markdown, the same as **COPY SUMMARY**, changed files included (`mission` optional) |

Each tool takes an optional `sessionId`. Without one it reads the newest session started in the folder Claude Code launched the server in. It reads saved sessions from disk, so the cockpit server doesn't need to be running.
