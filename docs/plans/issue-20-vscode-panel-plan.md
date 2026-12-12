# VS Code Panel (#20) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A small VS Code extension (`vscode/`) that shows the live cockpit for the workspace's own session in an editor panel, with a status bar item, and stops the server from also opening a browser tab.

**Architecture:** The extension connects to the existing hangar stream (`GET /api/stream`) with the page key and tells the server which workspace folders it watches (`&cwd=`). The server treats such a connection as an *editor watcher*: when a session in one of those folders would open a browser, it sends the watcher a `reveal` event instead. The panel is a Webview holding one iframe on the cockpit page, through `asExternalUri`, so it also works in WSL and Remote-SSH. The extension runs on the workspace side (`extensionKind: ["workspace"]`), next to the server and its token file.

**Tech Stack:** Node ≥18 stdlib, VS Code extension API (`^1.75`), `node --test`.

**Spec:** GitHub issue #20 (fbrinadze-gti/mission-cockpit), plus the architecture review below.

## Architecture review (phase 3)

What the issue assumes, checked against `server.js`, `sessions.js`, `config.js` and `core.js`:

| Issue says | Finding | Change |
|---|---|---|
| Requests must still carry an allowed `Host` | `ALLOWED_HOSTS` pins the port: `localhost:47777`. A Remote-SSH/WSL forward arrives as `localhost:<forwarded port>`, which can differ, and gets **421**. The DNS-rebinding guard needs only a loopback *hostname*; the port adds nothing. | T1: accept `127.0.0.1`, `localhost`, `[::1]` on any port. |
| `/api/sessions` lacks the path; add `cwd` to `sessionInfo()` | Core already keeps `st.meta.cwd` (from `SessionStart`). `info()` drops it. | T1: add `cwd`. |
| Status bar shows ETA | `info()` has `agentsActive` but no ETA. `Core.forecast(st, m, now).eta` exists and is exported. | T1: add `eta`. |
| Add `open: "vscode"` or detect `TERM_PROGRAM=vscode` in the hook | Both suppress the browser even when the extension isn't installed or isn't running, so nobody sees the cockpit. The server already skips the browser when a hangar page is watching (`maybeOpen`), but that would also hide other projects' sessions behind an unrelated VS Code window. | T2: editor watchers register their folders. Only a session inside one of those folders is diverted to the editor; every other session opens as today. No new config value, no hook change. |
| Extension polls `/api/sessions` | The hangar SSE stream already pushes the session list on every event. One connection gives both status-bar data and `reveal`. | Use `/api/stream`. |
| Auth | Read routes take the page key `HMAC(token, 'page')`. The extension runs where the token file lives, so it derives the key and never sends the token. It checks `/api/health` proof first, as `cli.js` does. | T3. |
| Webview CSP: scripts only from the local server | The webview document needs no script, only an iframe. The iframe's page needs `enableScripts: true`, or the sandbox blocks it. | T4: CSP `default-src 'none'; frame-src <cockpit origin>; style-src 'unsafe-inline'`. |
| Plugin stays zero-dependency | The extension is its own package with no runtime deps either. | `vscode/` is excluded from the plugin. |

Nothing else needs re-architecting: the page already uses relative URLs and takes its key from `#k=`, so it runs unchanged inside an iframe on a forwarded origin.

## Global Constraints

- The plugin (`mission-cockpit/`) keeps zero runtime dependencies. The extension has none either: only `vscode` and the Node stdlib.
- Node ≥18. The VS Code engine is `^1.75.0`.
- The token never leaves the machine or goes in a URL. The extension sends only the page key (`?k=`).
- Host check: only the hostnames `127.0.0.1`, `localhost` and `[::1]`, on any port or none.
- Never use `§` in docs or comments.

## Review Focus

1. **Claude started in a subfolder or worktree of the workspace** (`<ws>/.claude/worktrees/x`): it still counts as the workspace's session. Tested by `inFolders` (T3) and by the server match (T2).
2. **Windows path case** (`C:\Proj` vs `c:\proj`): it matches. `samePath`/`inside` lowercase on win32 (T2, T3).
3. **No server yet, or the server restarts with a new token:** the extension retries every 5 s and reads the token again on each attempt. It never shows an error toast (T4, covered by `connect` rejecting cleanly in T3).
4. **Two VS Code windows on different projects:** each gets `reveal` only for its own sessions, and a session in neither still opens the browser (T2 test).
5. **A session with tasks but no running subagent:** the status bar must not read "0 running" as if idle. Show tasks running when no agent is (T3 `statusText` test).

---

### Task 1: Server: loopback Host on any port; `cwd` and `eta` in session info

**Files:**
- Modify: `mission-cockpit/scripts/config.js` (`allowedHosts` → `isLoopbackHost`; move `samePath` here from `cli.js`, add `inside`)
- Modify: `mission-cockpit/scripts/server.js:176,185`
- Modify: `mission-cockpit/scripts/sessions.js` `info()`
- Modify: `mission-cockpit/scripts/cli.js` (import `samePath` from config)
- Test: `tests/server.test.js`

**Interfaces:**
- Produces: `cfg.isLoopbackHost(host: string) -> boolean`; `cfg.samePath(a, b) -> boolean`; `cfg.inside(child, parent) -> boolean` (equal, or `child` is under `parent`); session info gains `cwd: string|null` and `eta: number|null` (epoch ms).

- [ ] **Step 1: Write the failing tests.** Replace `port 80 accepts a Host without a port` with:
  - `isLoopbackHost`: true for `127.0.0.1`, `localhost:80`, `localhost:51234`, `[::1]:47777`, `LOCALHOST:1`; false for `evil.example`, `evil.example:47777`, `127.0.0.1.evil.test`, `localhost.evil:1`, `''`.
  - `inside`: `inside('/a/b/.claude/worktrees/x', '/a/b')` true; `inside('/a/bc', '/a/b')` false; `inside('/a/b', '/a/b')` true.
  - Server: `GET /api/health` with `host: 'localhost:' + (PORT + 1)` → 200.
  - `/api/sessions` after a hook `SessionStart` with `cwd: '/tmp/proj'` returns that session with `cwd: '/tmp/proj'` and an `eta` key (`null` with no tasks; a number after a `task_create` + `task_update in_progress`).
- [ ] **Step 2: Run** `node --test tests/server.test.js`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `isLoopbackHost` strips an optional `:digits` suffix (bracket-aware for `[::1]`) and checks the name set. `inside` uses `path.relative` on `samePath`'s normalised paths: inside when the relative path is `''` or doesn't start with `..` and isn't absolute. `info()` adds `cwd: st.meta.cwd, eta: Core.forecast(st, st.mission, now).eta`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(server): accept loopback Host on any port; cwd and eta in session info (#20)`

### Task 2: Server: editor watchers

**Files:**
- Modify: `mission-cockpit/scripts/server.js` (`/api/stream`, `maybeOpen`, `broadcastHangar`)
- Modify: `mission-cockpit/scripts/hook.js:290` (message for `reused: 'editor'`)
- Test: `tests/server.test.js`

**Interfaces:**
- Consumes: `cfg.inside` (T1).
- Produces: `GET /api/stream?k=<pageKey>&cwd=<folder>[&cwd=<folder>…]` registers an editor watcher. It receives `sessions` like the hangar, plus `event: reveal` with `data: {id, label, project}`. `handleEvent` returns `reused: 'editor'` when it diverted the open.

- [ ] **Step 1: Write the failing tests.** (Let `watch()` join `?k=` with `&` when the path already has a query.)
  - `an editor watching the session's folder gets reveal and no window opens`: `ed = watch('/api/stream?cwd=' + encodeURIComponent('/tmp/edproj'))`. Hook `SessionStart` with `cwd: '/tmp/edproj/sub'`, then `UserPromptSubmit`, then `TaskCreate`. Expect the hook output to match `/editor/`, `ed.until('reveal')` → `[{id: sid, …}]`, and `ed.events('next')` to be empty.
  - `an editor on another folder does not stop the browser`: `ed = watch('/api/stream?cwd=/tmp/other')`. A session in `/tmp/elsewhere` creates a task. Its POST result has `reused` undefined (it went to `openBrowser`, a no-op under `COCKPIT_NO_BROWSER`), and `ed` gets no `reveal` and no `next`.
- [ ] **Step 2: Run** `node --test tests/server.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep editor watchers in their own `Map(res -> string[] folders)`, separate from `hangarClients`, so they never count as "someone is watching" for other projects. At the top of `maybeOpen`, after the existing guard: `const eds = [...editors].filter(([, fs]) => fs.some(f => cfg.inside(s.state.meta.cwd || '', f)))`. If any match, send `reveal` to each and return `{ reused: 'editor' }`. `broadcastHangar` also sends `sessions` to editor watchers. In `hook.js`, `reused === 'editor'` → `'Cockpit: shown in the editor panel'`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass, including the existing #24 tests.
- [ ] **Step 5: Commit** `feat(server): editor watchers get reveal instead of a browser window (#20)`

### Task 3: Extension: pure library

**Files:**
- Create: `vscode/lib.js` (no `vscode` import)
- Test: `tests/vscode.test.js` (added to the root `npm test`)

**Interfaces:**
- Consumes: the T1/T2 HTTP contract.
- Produces:
  - `settings(env, home) -> {dir, port}`: `COCKPIT_DIR` or `~/.claude/cockpit`. Port from `COCKPIT_PORT`, else `config.json` `port`, else 47777.
  - `pageKey(token) -> string`: HMAC-SHA256(token, 'page') hex.
  - `inFolders(cwd, folders) -> boolean`: same rule as `cfg.inside` (copied, since the packages are separate).
  - `pick(sessions, folders) -> session|null`: the most recent (`last`) session whose `cwd` is in a folder, preferring a non-`ended` one.
  - `statusText(s, now) -> string`: `🛰 3 running · ETA 4m` (agents); `🛰 2 tasks running · ETA 4m` when no agent runs but tasks do; `🛰 idle` otherwise. ETA is omitted when `eta` is null or past. Minutes are rounded up, and `1h 5m` from 60 m.
  - `connect({port, dir, folders}, onEvent(type, data)) -> Promise<{close()}>`: reads the token, checks `/api/health?nonce=` proof (rejects on a mismatch or no server), then opens the stream and parses SSE frames into `onEvent`. It rejects on a non-200, and a `close` handler fires `onEvent('closed')`.
- [ ] **Step 1: Write the failing tests:** unit tests for each function above with the Review Focus cases (worktree subfolder, win32 case via a `platform` arg to `inFolders`, tasks-but-no-agents). Then one integration test: spawn `server.js` with a temp `COCKPIT_DIR`, `connect()` with `folders: ['/tmp/vsx']`, post a `session_start` (cwd `/tmp/vsx`) and a `task_create`, and expect `onEvent` to see `sessions` and then `reveal`. A `connect` against a port with nothing on it rejects.
- [ ] **Step 2: Run** `node --test tests/vscode.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `vscode/lib.js`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(vscode): connection and status logic for the editor panel (#20)`

### Task 4: Extension: panel, status bar, manifest, docs

**Files:**
- Create: `vscode/package.json`, `vscode/extension.js`, `vscode/README.md`, `vscode/LICENSE` (copy), `vscode/.vscodeignore`, `vscode/icon.png` (copy of the plugin icon)
- Modify: `README.md` (a short "In VS Code" section), `CHANGELOG.md` (Unreleased)

**Interfaces:**
- Consumes: everything in `lib.js` (T3).
- Produces: command `missionCockpit.open` ("Mission Cockpit: Open Panel").

- [ ] **Step 1: Manifest.** `name: mission-cockpit`, `displayName: Mission Cockpit`, `publisher: fbrinadze-gti` (confirm before publishing), `engines.vscode: ^1.75.0`, `main: ./extension.js`, `extensionKind: ["workspace"]`, `activationEvents: ["onStartupFinished"]`, one command, no `dependencies`. Scripts: `package: npx @vscode/vsce package`, `publish:ovsx: npx ovsx publish`.
- [ ] **Step 2: `extension.js`.** `activate`: create a status bar item (left; command `missionCockpit.open`, hidden until a session matches). Loop: `connect()` with the workspace folders' `fsPath`. On failure or `closed`, retry in 5 s (dispose on deactivate). On `sessions`, `current = pick(...)` and update the status bar. On `reveal`, call `show(id, true)`. `show(id, preserveFocus)` builds `base = await vscode.env.asExternalUri(Uri.parse('http://127.0.0.1:' + port + '/'))`, then creates or reuses one `WebviewPanel` (`ViewColumn.Beside`, `enableScripts: true`, `retainContextWhenHidden: true`) whose HTML is one full-size iframe on `base + 's/' + encodeURIComponent(id) + '#k=' + key`, with CSP `default-src 'none'; frame-src ${base.origin}; style-src 'unsafe-inline'`. It only reloads the HTML when the id changes. The command opens `current`, or the hangar (`base + '#k=' + key`) when there's none.
- [ ] **Step 3: Docs.** `vscode/README.md` covers what it does, that it needs the Claude Code plugin, Remote-SSH/WSL notes, and that it never sends the token. Root README gets a short section. CHANGELOG gets an Unreleased entry.
- [ ] **Step 4: Verify.** In `vscode/`, run `npx --yes @vscode/vsce package --no-dependencies`. Expected: a `.vsix` with no warnings except the publisher. Then `node -e "require('./vscode/lib.js')"`, and `npm test`, all passing.
- [ ] **Step 5: Commit** `feat(vscode): editor panel and status bar extension (#20)`

### Out of scope (needs the user)

- Publishing to the VS Code Marketplace and Open VSX needs the publisher accounts and their PATs.
- Hands-on checks in WSL and Remote-SSH: a manual checklist goes in the PR.
