# Reading the cockpit from scripts, CI and Claude

Mission Cockpit has a small read-only API, JSON output on two commands, a `wait` command and an optional MCP server. All of them return the same session state, described in [api-v1.schema.json](api-v1.schema.json). Apart from `findings`, which adds review notes, nothing here can change a session.

## The HTTP API

The local server listens on `127.0.0.1:47777` (or `COCKPIT_PORT`). Every request needs a key in the `x-cockpit` header:

- the **page key**, the 64 hex characters after `#k=` in the link the cockpit prints (`node mission-cockpit/scripts/cli.js url`), or
- the **token** in `~/.claude/cockpit/token`, which only your user can read.

The page key can also go in a `?k=` query parameter; the token never goes in a URL. Requests without a valid key get `403 {"ok":false}`, and requests addressed to any host other than `127.0.0.1` or `localhost` get `421`.

| Route | Returns |
|---|---|
| `GET /api/v1/sessions` | `{ "api": 1, "sessions": [...] }`: every session, newest activity first, with its id, project, branch, label, status, lane, mission, task counts and `view` (below) |
| `GET /api/v1/s/<id>/state` | The session's state (below) for its current mission |
| `GET /api/v1/s/<id>/state?mission=N` | The same for mission N; `404` if the session or mission doesn't exist |

```bash
KEY=$(node mission-cockpit/scripts/cli.js url | sed 's/.*#k=//')
curl -s -H "x-cockpit: $KEY" http://127.0.0.1:47777/api/v1/sessions
```

### `view` in the session list

Each session in the list has one state, one line and one forecast:

| Field | Type | Meaning |
|---|---|---|
| `state` | `question`, `plan`, `permission`, `stuck`, `working`, `turn`, `done` | `question`, `plan`: Claude cannot go on without you. `permission`: Claude asked to run something (it may already be approved). `stuck`: an agent is going in circles; silence alone is never `stuck`. `turn`: Claude finished its turn, or has gone silent; it never needs you, and does not by itself mean Claude finished. After 5 minutes with nothing happening, no call open and no agent running, a session reads `turn` with the line "Nothing has happened for 5 minutes", or `done` when its mission is finished. A wait of 2 hours with no open question or plan card reads `turn`. `done`: the session ended, or the mission is finished and nothing is active |
| `line` | string | At most 140 characters: the task's subject or a fixed sentence. Never a prompt, question, path or command |
| `since` | epoch ms | When this state began, as near as the events tell |
| `holds` | integer | How many unfinished tasks wait on the one asking |
| `start` | epoch ms | When the session started |
| `finish` | epoch ms or null | The forecast end; null with no open tasks or once the session ended |

The `sessions` event of the page's streams carries the same field.

### Session state

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Session id |
| `api` | `1` | API version |
| `project`, `branch` | string or null | The project folder's name and the git branch |
| `status` | `active`, `waiting`, `idle`, `ended` | Whether Claude is working, waiting on you, idle, or the session has ended. It is `idle` after an Esc that interrupts a call |
| `waiting` | `{text, since}` or null | Claude is waiting on a permission prompt or a question. It stays, with `status` `waiting`, after Claude's Stop when a background agent asked |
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

## Findings from CI and linters

```bash
node mission-cockpit/scripts/cli.js findings results.json [sessionId] [--source eslint]
my-linter --json | to-findings | node mission-cockpit/scripts/cli.js findings - --source my-linter
```

The input is a JSON array of at most 500 items:

```json
[{ "file": "src/auth.js", "line": 12, "severity": "error", "text": "token compared with ==" }]
```

`file` (at most 200 characters) is relative to the repository root, or an absolute path inside it. `line` is optional. `severity` is a short word such as `error` or `warning`. `text` is cut to 200 characters and obvious secrets are masked, as in commands. A refused input names the first bad item. With no session id the newest session started in the current folder gets them. A later post with the same `--source` (by default the file's name, or `stdin`) replaces the earlier one; an empty array clears it. In a review each finding sits with the task that last edited its file, or under "Not tied to a task".

## Changes by task (the page's route)

`GET /api/s/<id>/changes` carries diffs, so only the page's sending key (header `x-cockpit-send`) may call it; it is not part of API v1 and can change.

```json
{
  "files": [
    { "file": "src/auth.js", "status": "modified",
      "hunks": [{ "header": "@@ -1,3 +1,4 @@", "oldStart": 1, "newStart": 1, "lines": [" a", "-b", "+c"] }] }
  ],
  "groups": [
    { "task": { "key": "1:2", "id": "2", "mission": 1, "subject": "Build endpoints" },
      "files": [{ "file": "src/auth.js", "shared": false,
        "findings": [{ "source": "eslint", "line": 12, "severity": "error", "text": "..." }] }] },
    { "task": null, "files": [{ "file": "notes.md", "shared": false }] }
  ]
}
```

`status` is `added`, `modified`, `deleted` or `new` (untracked); a file may also carry `binary: true`, `truncated: true` or a `reason` sentence (a file stored as a Git LFS pointer, or one another git filter applies to), with no hunks. A filter name outside `A-Z a-z 0-9 . _ -` refuses the whole read. No git filter or hook is run and the repository is not written to. At most 500 new files are listed; a top-level `note` says when some were left out, and when git was told to ignore changes in some files (assume-unchanged or skip-worktree). Paths are relative to the repository root. The comparison is between the commit checked out when the session started and the working tree; submodules are left out. When it can't be made, the answer is `{ "files": [], "reason": "<sentence>", "groups": [...] }`.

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

`cli.js mcp --plan` adds a fourth, `cockpit_plan`, which takes the agent's list of `steps` (`step`, `status`). It stores nothing: the agent's hook reads the call and draws the timeline. `cli.js setup` registers it for Antigravity, Gemini CLI and Kiro.

The three in the table take an optional `sessionId`. Without one it reads the newest session started in the folder Claude Code launched the server in. It reads saved sessions from disk, so the cockpit server doesn't need to be running.
