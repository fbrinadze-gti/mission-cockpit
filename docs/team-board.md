# Team board: setup guide

![The team board: one card per project, with a red callout where two people work on the same branch](media/team-board.png)

[Try the board demo](https://fbrinadze-gti.github.io/mission-cockpit/board.html#demo), or run it locally with `npm run demo -- --team`.

The team board is an opt-in feature of Mission Cockpit. It shows, on one page, who on your team is working with Claude Code on which project right now, and warns you when two or more people are on the same project before their work collides.

This guide is for the person who hosts the board. Members only need the short settings block in [Members: what goes in config.json](#members-what-goes-in-configjson).

**Out of scope:** this page doesn't cover the local cockpit (see the [README](../README.md)). The board is read-only, keeps only the current state in memory, has no accounts and no history, and there is no hosted service: you run it.

Nothing leaves the machine unless you turn on a feature that says it will. The team board is that feature, and it is off until a member sets `team` in their `config.json`.

## What you are setting up

- **One board server** that you run, on something every member and viewer can reach.
- **Members** (developers). Each one's cockpit posts a short summary to the board, signed with their own key.
- **Viewers** (project managers, product owners, executives, QA). They open a share link in a browser, read-only, and install nothing. It works on a phone.

You need Node 18 or later on the host and nothing else. There are no npm packages to install.

## What is shared, and what is not

**Shared**
- Per session: the project id (the normalized git remote, or the folder name when there is no remote), the branch name (only when labels are shared) plus a branch hash used to spot the same branch, the status (active, waiting, idle or ended) and the last activity time.
- Per mission: the mission label (the first 80 characters of the prompt that started it, scrubbed), task subjects, statuses, start and finish times, dependencies, counts, the ETA, tokens and cost, and the agent types.

**Never shared:** agent descriptions, tool calls, shell commands, file paths, the working folder (`cwd`), session ids and the activity log.

**Controls**
- A member can set `shareLabels` to `false`. Labels and subjects then become "Mission N" and "Task #N", and the branch name is dropped. The same-branch callout still works, because it uses a branch hash.
- A scrubber drops any label, subject, branch or project name that looks like a path, URL, email address or secret, and cuts text at 80 characters.
- **Working hours are disclosed.** Anyone who has the view link can see when each member is active, waiting or idle. Tell your team this before you turn it on, and share the link only with people who should see it.

## Step 1: create the board's secrets

On the host:

```bash
node mission-cockpit/scripts/cli.js team-board init --url https://board.example.com
```

This writes `board.json` (by default in `~/.claude/cockpit/`) with a master secret and a view token, then prints what you need next. `--url` is the address members and viewers will use (from the recipe you picked, with `:port` if it isn't 443). Pass it to `init`, `add`, `show` and `rotate` so the links and settings they print use it; without it they print `http://127.0.0.1:47780`, which only works on the host.

Keep `board.json` private. On Linux and macOS it is written with mode 0600 and the board refuses to start if others can read it. On Windows the file relies on your user profile's permissions, so don't move it somewhere shared. `init`, `add` and `show` print tokens to your terminal on purpose; don't paste that output into a chat or a ticket.

## Step 2: host the board

Pick one. All three end with the board reachable at an `https://` address. A member's cockpit refuses to post to `http://` unless the address is `localhost` or another loopback address, and the board refuses to listen on a non-loopback address unless it has a certificate.

### Recipe A: a small VM with a TLS certificate

Use this when you have a cloud VM or an internal server with a DNS name.

1. Point a DNS name, such as `board.example.com`, at the VM and open the board's port in its firewall (the default is 47780).
2. Get a certificate for that name, for example with Let's Encrypt (see the [certbot documentation](https://certbot.eff.org/)), or use one from your own certificate authority.
3. Run the board with the certificate:

```bash
node mission-cockpit/scripts/cli.js team-board serve \
  --host 0.0.0.0 --cert /path/to/fullchain.pem --key /path/to/privkey.pem
```

The board is now at `https://board.example.com:47780`. Keep it running with your usual service manager (systemd, a Windows service, and so on). Renew the certificate before it expires and restart the board to pick up the new files.

### Recipe B: Cloudflare Tunnel

Use this to run the board on a laptop or server with no open ports. The board listens on loopback over plain HTTP, and the tunnel adds TLS.

1. Start the board on loopback (the default):

```bash
node mission-cockpit/scripts/cli.js team-board serve --trust-proxy 1
```

2. Install `cloudflared` and start a tunnel to `http://localhost:47780`. A quick tunnel is the shortest way to try it:

```bash
cloudflared tunnel --url http://localhost:47780
```

   It prints an `https://` address. For a stable name on your own domain, create a named tunnel instead; see Cloudflare's Tunnel documentation.

3. Use that `https://` address as the board's URL. If you want the board to accept only your public name, add `--public-host <name>` to the `serve` command.

`--trust-proxy 1` tells the board to read the client address from the proxy's `X-Forwarded-For` header, so its per-IP rate limits see the real client. Use it only when exactly one proxy sits in front of the board.

### Recipe C: Tailscale Funnel

Use this when your team already uses Tailscale and you want a public `https://` address on your tailnet's `ts.net` name.

1. Start the board on loopback:

```bash
node mission-cockpit/scripts/cli.js team-board serve --trust-proxy 1
```

2. Turn on Funnel for the board's port:

```bash
tailscale funnel 47780
```

   Funnel has to be allowed for your tailnet and your device first; see Tailscale's Funnel documentation. The command prints the public `https://` address.

3. Use that address as the board's URL, adding `--public-host <name>` to `serve` if you want it to accept only that name.

Whichever recipe you use, other `serve` options are `--port` (default 47780), `--host` (default 127.0.0.1) and `--file` (use a different `board.json`).

## Step 3: add the members

```bash
node mission-cockpit/scripts/cli.js team-board add alex --url https://board.example.com
```

This prints the settings block for that member, with their own `postToken`. Send it to them privately. Do it once per person. Each member has their own key, so nobody can post as someone else.

To take someone off the board, run `team-board remove alex`. Only that member is affected. A running board picks up the change within a couple of seconds, with no restart.

## Members: what goes in config.json

Each member adds this to `~/.claude/cockpit/config.json` on their own machine, then runs `cli.js stop` so the cockpit server restarts with it:

```json
{
  "team": {
    "url": "https://board.example.com",
    "name": "alex",
    "postToken": "<from team-board add>",
    "shareLabels": true,
    "caFile": "optional path to a PEM"
  }
}
```

- `url`, `name` and `postToken` are all required; nothing is sent until all three are set.
- `shareLabels` defaults to `true`. Set it to `false` to share "Mission N" and "Task #N" instead of labels and subjects, and no branch name.
- `caFile` is only for a board served with your company's own certificate authority. It must be one PEM file.
- These settings are read only from the user-level `config.json`. A project's `.claude/settings.json` and environment variables can't turn sharing on, so a repo can never start sharing for you.
- Environment variables can only tighten: `COCKPIT_TEAM=off` stops publishing, and `COCKPIT_TEAM_SHARE_LABELS=0` stops sharing labels.
- **Keep `config.json` private.** It holds your `postToken`, which is your key to the board.
- There is no setting that turns certificate checking off.

While sharing is on, the cockpit footer shows **Sharing with** the board's host name and the result of the last post.

## Step 4: share the view link

`team-board show --url https://board.example.com` prints the share link:

```
https://board.example.com/#k=<view token>
```

Send it to project managers, product owners, executives and QA. They open it in any browser, on any network, with nothing to install. The token is in the part of the link after `#`, which browsers never send to a server, so it doesn't appear in logs. The page sends it in a request header.

If a link gets out, or someone leaves, run `team-board rotate view`. Every old link stops working and shows a "paste your share link" screen; send the new link to the people who should keep access.

## Rotating and revoking

| Command | Effect |
|---|---|
| `team-board rotate view` | Makes a new view token. Every old share link stops working. Members are not affected. |
| `team-board rotate master` | Makes a new master secret. Every member's `postToken` stops working. Run `team-board add <name>` for each member again and send them the new settings. |
| `team-board remove <name>` | Revokes one member. |
| `team-board add <name>` | Adds a member, or prints their settings again. |
| `team-board show` | Prints the settings and the share link. |

A running board notices changes to `board.json` within about 2 seconds, so you don't need to restart it.

## Reading the board

The board shows projects first: one card per project, with who is on it, their missions with progress and ETA, and anything blocked, stalled or waiting. Click a person to see their mission's Flight Plan, read-only. A member who has not posted for 2 minutes is greyed out, and one who has not posted for 24 hours is removed. If the board restarts, members reappear within about a minute.

The callouts:

- **Amber, "2 people on this project":** two or more members have an active session on the same project.
- **Red, same branch:** they are on the same project and the same branch. The callout names the people and the branch (the name only when they share labels).
- **"Same folder name, no shared remote":** the project id came from a folder name because there was no git remote. This match is only a guess, so it is never red.

Projects are matched by the normalized git remote (`host/owner/repo`, lower case, no credentials, no `.git`), so the same repo matches across different folder names and machines. A repo with an unusual layout falls back to the folder name.

## Troubleshooting

The member's cockpit footer shows **Sharing with** the host name and the last result.

| Footer says | Meaning | What to do |
|---|---|---|
| sent | The last post was accepted. | Nothing. |
| retrying | The board is down, slow or unreachable. The cockpit retries with growing gaps of up to 5 minutes, and your local cockpit and Claude are not affected. | Check the board is running and the URL is right. |
| refused | The board answered 401: the `postToken` or `name` is wrong, or the member was removed. | Run `team-board add <name>` again and paste the settings. |
| clock | The member's clock is more than 2 minutes off the board's. | Sync the clock on the member's machine or the host. |
| tls | The board's certificate can't be verified (self-signed, expired, wrong host name). The cockpit retries like any failure. | Fix the certificate. For a private authority, set `caFile`. |

More checks:
- **Nothing appears in the footer.** Sharing is off. If `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in the cockpit's environment, it refuses to publish at all and says so once in `server.log`; unset it. Otherwise check that `url`, `name` and `postToken` are all set in `config.json`, that `COCKPIT_TEAM` isn't `off`, and that you ran `cli.js stop` after editing.
- **A member is missing from the board.** They post within a minute of any activity. Check their footer. A member with no active session in the last 24 hours isn't shown.
- **The share link shows "paste your share link".** The link is missing the part after `#`, or the view token was rotated. Send the current link from `team-board show`.
- **The board won't start on `0.0.0.0`.** A non-loopback address needs `--cert` and `--key`. Behind a tunnel, leave `--host` at its default.
- **The board won't start and mentions file permissions.** Others can read `board.json`. Tighten it (on Linux or macOS, `chmod 600`).
- **Errors from the publisher** are written to `~/.claude/cockpit/server.log`, once per change of state.

To see the whole thing working before you set up a host, run `npm run demo -- --team` from the repository: it starts a local board with two simulated members on the same project and branch and prints a share link. The live demo also has a static board preview at `board.html#demo`, with sample data.
