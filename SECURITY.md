# Security policy

Mission Cockpit's local cockpit runs on your machine: the server binds to `127.0.0.1`, accepts events only with a token from a file only your user can read and a local `Host` (or the one name you set for [phone access](#phone-access)), proves it holds that token before the hook sends anything, and masks common secrets in shell commands before storing them.

Reading the cockpit also needs a key (since 1.7.1, [#50](https://github.com/fbrinadze-gti/mission-cockpit/issues/50)). Since 1.13.0 the API is closed by default: every `/api/` read except `/api/health` answers 403 without a key, including `/api/sessions`, `/api/stream` and `/api/s/:id/stream`. The page gets a read-only page key (an HMAC derived from the token) in the `#k=` part of the link the cockpit opens or prints, keeps it in `localStorage`, and sends it with its requests. The page key can read and ask for a [pairing code](#answering-from-the-page), but cannot post events, answer Claude or pass the hooks' proof, and the master token is never put in a link. `/api/health` answers only hex nonces. The token is kept in `~/.claude/cockpit/token` and survives server restarts, so open tabs keep working.

Known limits of the page key: it appears in the command line of the browser-open command (other local users can see it with `ps` on Linux and macOS), in the Claude Code transcript (the hook's "Cockpit opened: <url>" message) and in browser history, and it does not expire. To rotate it, stop the cockpit first (`cli.js stop` or `/cockpit stop`), then delete `~/.claude/cockpit/token`; the next event starts a server with a new token, and open tabs need the new link from `/cockpit`. The local cockpit is still meant for one person per machine.

Nothing leaves the machine unless you turn on a feature that says it will. Three features do, and all are off by default: the team board, [phone access](#phone-access) and [phone alerts](#phone-alerts). With no `team` setting and no device turned on for alerts, the cockpit makes no outbound request.

## Answering from the page

A page can answer Claude's questions, approve a plan or send it back, and send notes (since 1.13.0, Claude Code only). That needs a second key, the sending key: `HMAC(token, 'send')`.

- **Pairing.** The page shows a six-digit code and you run `cli.js pair <code>` in a terminal, which needs the token. The server then gives the key once, to the page that asked. A code lasts 2 minutes and works once, and 5 wrong codes cancel every open one. Never type a code you didn't just ask a page for.
- **The key.** It is kept in the page's `localStorage` and travels only in the `x-cockpit-send` header, never in a URL, a log, printed output or the event log. The sending routes, and asking for a code, also refuse a foreign `Origin`. Every paired page holds the same key: to revoke it, rotate the token as described above and pair again.
- **What only this key can read.** Question text, plan text, diffs and notes. The page key gets none of them, because it appears in transcripts and browser history. It does read findings: the messages, files and lines you post with `cli.js findings`.
- **Known limit.** The coding agent runs as the same user as you and could read the token file, so the sending key guards against leaked links and other sites, not against the agent. That is why shell permissions stay in the terminal: no page or key can allow or deny one.
- **Other users of the same computer.** An open page sends its key to whatever answers on the cockpit's port. If another user takes that port while the cockpit is stopped, they could receive the sending key, which does not expire. On a shared computer, close cockpit pages before you stop it, and rotate the token if you are unsure.
- **What is stored.** Open questions, answers and notes are held in the server's memory only. Each version of a plan is saved in `~/.claude/cockpit/plans/<session>.d/`, with common secrets masked as in commands (best effort), readable only by your user, and deleted with the session (`retentionDays`, 14 days by default). Old ones are removed when the server starts or loads that session, so a server that keeps running keeps them longer. The event log records only a plan's version, the decision and the time. To tell which version you approved in the terminal, the hook sends the local server a SHA-256 hash of the plan, which is compared and dropped. An empty file, `~/.claude/cockpit/answering`, records that a page has been paired; without it the notes hook exits at once. One exception, off by default: with `COCKPIT_CAPTURE=1` the hooks write everything they receive, including question and plan text, to `~/.claude/cockpit/capture/`, masked in the same way and never deleted for you.
- **The hooks.** `ask.js` sends a question or plan only to a server that has proved it holds the token. It waits beside Claude Code's own dialog, and the first answer wins. The page sends option numbers or your own text, and the hook builds the reply from the input Claude Code gave it, so the server can't change the question. Notes reach only interactive terminal sessions: in `claude -p` and other runs without one, the hooks exit at once.

## Team board

When a member sets `team.url`, `team.name` and `team.postToken` in their own `~/.claude/cockpit/config.json`, their cockpit posts an allowlisted summary to a board the team hosts. The facts that matter for threat modelling:

- **Settings source.** Team settings are read only from the user-level `config.json`. A repo's `.claude/settings.json` and environment variables can't turn sharing on; environment variables can only tighten (`COCKPIT_TEAM=off`, `COCKPIT_TEAM_SHARE_LABELS=0`).
- **What is sent.** An allowlist: project id, branch (only when labels are shared) and a branch hash, status, last activity, the scrubbed mission label, task subjects, statuses, times, dependencies, counts, ETA, tokens and cost, and agent types. Never prompts beyond the label, agent descriptions, tool calls, commands, file paths, the working folder, session ids or the activity log. A scrubber drops any label that looks like a path, URL, email address or secret. The board shows working hours to whoever has the view link.
- **Signed posts, per-member keys.** Each member has their own key, issued by the host with `team-board add <name>`; `remove <name>` revokes one member. Posts are signed (HMAC-SHA256), checked in constant time, rejected when the timestamp is more than 120 seconds off, and replays are refused. The key itself is never sent. `config.json` holds the member's key, and `board.json` holds the board's secrets: keep both private. `board.json` is written with mode 0600 and the board refuses to start if others can read it (on POSIX); on Windows the user-profile ACL protects it.
- **TLS.** The cockpit refuses to publish to `http://` unless the host is a literal loopback address, verifies the board's certificate (a private CA is trusted only through `team.caFile`), refuses to start if `NODE_TLS_REJECT_UNAUTHORIZED=0` is set, and has no setting that turns verification off. It never follows redirects and never reads the board's response body. The board refuses to bind a non-loopback address without a certificate; a TLS tunnel or proxy in front of a loopback-bound board is the alternative.
- **Viewers.** The view token is in the share link's URL fragment, so servers, proxies and logs never see it. The page sends it in a request header, never in a query string. The view token can't post and a post key can't read. `team-board rotate view` revokes every old link.
- **The board page** is served with a strict Content-Security-Policy (`default-src 'none'`), `nosniff` and `no-referrer`, and no CORS headers. Every value from a snapshot is escaped before it is rendered, and the board rebuilds each snapshot from a schema rather than trusting it.
- **Limits.** Snapshot size caps, per-IP and per-member rate limits, server timeouts and a member cap protect the board.
- **Tokens in output.** `team-board init`, `add` and `show` print tokens to the host's terminal by design. Tokens are not written to logs or sent in URLs.

## Phone access

Off until you set `remoteHost` in your own `~/.claude/cockpit/config.json`; no environment variable sets it, though `COCKPIT_DIR` chooses which `config.json` is read. It must be a bare host name: `localhost`, an IP address, or a value with a port, path, wildcard or space is ignored, and `doctor` says so. The server still listens only on `127.0.0.1`. A forwarder you run, `tailscale serve`, takes HTTPS on your tailnet and passes it to that port; the cockpit changes no Tailscale setting.

- **Who can reach it.** Every device and user your tailnet's access rules allow to reach this computer, including people you have shared it with. Never use `tailscale funnel`: it would publish the cockpit to the internet.
- **Without a key** they get the page's own files and `/api/health` (version, process id, session count, the `open` setting, and the proof for a hex nonce).
- **With the page key** (in the link `cli.js phone` prints) they read what the page reads on this computer: every session's labels, tasks, file paths, masked commands and activity. The limits of the page key above apply. It also reads your `remoteHost` name (`/api/phone`).
- **The QR code is the key.** The code `cli.js phone` draws holds the same link, so a photo, a screenshot or a shared screen gives it away. When Claude runs `cli.js phone`, the link is also written to the session's transcript. To cut off a link, rotate the token as described above.
- **A paired phone** also holds the [sending key](#answering-from-the-page), through its own code that you confirm on this computer: it can answer questions and plans and send notes, and receives question, plan and diff text. It cannot allow or deny a shell permission, and posting events still needs the token.
- **Checks.** Only your `remoteHost` is added to the accepted `Host` names. `Origin` is checked where the sending key is used (the sending routes, and reads made with that key) and where it is handed out (pairing), not on other page-key reads or event posts; there, `remoteHost` is accepted only as `https://` with no port.
- **To turn it off:** `tailscale serve --https=443 off`, remove `remoteHost`, then `cli.js stop`. To cut off a link you already opened on the phone, rotate the token as described above.

## Phone alerts

Off until you turn them on for a device: press **Alerts** on a paired page. A device can be a phone or a computer's browser. An alert goes out when a question or a plan has waited 30 seconds (Claude Code only).

- **What is sent.** The words "Claude needs you", the project's folder name, whether it is a question or a plan, and the address of that session's page on the cockpit, which holds the session id. A test alert carries no project name. Never the question's or plan's text, a file name or a command.
- **To whom.** The push service of the browser's maker: Apple, Google, Mozilla or Microsoft. The cockpit refuses any other address, uses HTTPS, checks the certificate and follows no redirect.
- **Encryption.** The content is encrypted on your computer for that one browser (RFC 8291), and every message is padded to the same size.
- **What the service can still see.** That a message was sent and when, which device it is for, your computer's IP address, and a signed header with the cockpit's sender key and the project's GitHub address, so it can tell the sender is Mission Cockpit. It may hold a message for up to an hour for a device that is off.
- **Where keys are kept.** `~/.claude/cockpit/push.json` holds the cockpit's private sender key, each device's push address and keys, and the session ids and times of recent alerts. It is written readable only by your user (on Windows the user-profile ACL protects it). `doctor` never prints a key or an address from it. The browser keeps its own private key.
- **Who can turn them on.** Only a page with the [sending key](#answering-from-the-page), from an accepted `Origin`. At most 10 devices.
- **To turn them off.** **Remove this device** or **Remove all** in Alerts. `"push": false` in `config.json`, then `cli.js stop`, turns the feature off altogether. Rotating the token removes every device.
- **Limits.** The computer must be awake and the cockpit running. A push service can drop or delay a message.

## Reporting a vulnerability

Please don't open a public issue for a security problem. Instead, use GitHub's [private vulnerability reporting](https://github.com/fbrinadze-gti/mission-cockpit/security/advisories/new) for this repository.

Include what you found, the steps to reproduce it and the impact. You'll get a reply within 7 days. Once a fix ships, you'll be credited in the changelog unless you'd rather not be.

## Supported versions

Only the latest release gets security fixes.
