# Live check: answering beside Claude Code's own dialog

`tests/ask.test.js` runs the hook against a real server, but not inside Claude Code. Repeat these steps before a release that touches `scripts/ask.js`, `hooks/hooks.json` or the reply routes in `scripts/server.js`, and when Claude Code changes its hooks.

## Set up

Use a spare port and folder, so your own cockpit is left alone. In Git Bash, from the root of this repository:

```bash
export COCKPIT_PORT=47990 COCKPIT_DIR="$(mktemp -d)" COCKPIT_NO_BROWSER=1
claude --version
claude --plugin-dir ./mission-cockpit
```

If Mission Cockpit is also installed as a plugin, turn that copy off first (`/plugin`), or every event is sent twice.

In a second terminal, set `COCKPIT_PORT` and `COCKPIT_DIR` to the same values and define two helpers. They stand in for the page and use the sending key, so never paste their output anywhere:

```bash
CLI=mission-cockpit/scripts/cli.js
cat > "$COCKPIT_DIR/send.js" <<'JS'
// node send.js list | reply <card id> '<json>' | note <session id> <text> [task]
const cfg = require(process.cwd() + '/mission-cockpit/scripts/config.js');
const [cmd, id, text, task] = process.argv.slice(2);
const body = cmd === 'reply' ? { id, reply: JSON.parse(text) } : cmd === 'note' ? { sid: id, text, task } : null;
fetch(cfg.pageUrl() + 'api/' + (cmd === 'list' ? 'replies' : cmd), { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  headers: { 'x-cockpit-send': cfg.proof(cfg.readToken(), 'send') } }).then(async r => console.log(r.status, await r.text()));
JS
send() { node "$COCKPIT_DIR/send.js" "$@"; }
hooks() { powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object CommandLine -like '*ask.js*' | Select-Object ProcessId,CommandLine"; }  # macOS, Linux: pgrep -fl ask.js
```

Or use the page itself: open the link from `node $CLI url` and pair it with `node $CLI pair <code>`. Steps 5 to 9 need a pairing, or an empty file named `answering` in `$COCKPIT_DIR` before Claude Code starts.

## Steps

Run `hooks` after each step. No `ask.js` without `--notes` may be left once its prompt is closed.

1. **The page answers first.** Ask Claude: "Use AskUserQuestion to ask me tea or coffee, and in the same call which snacks I want, with multi-select." With the dialog open, run `send list`, then `send reply <id> '{"kind":"answer","picks":[{"options":[1]},{"options":[0,1]}]}'`.
   Expect: the dialog appears at once, closes on the reply, and Claude names your picks.
2. **The terminal answers first.** Ask again and answer in the dialog.
   Expect: `send list` shows no card, `hooks` shows no waiting hook, and replying to the old id gives 410.
3. **The terminal says no.** Ask again and press Esc.
   Expect: note whether the card stays. It must be gone after your next prompt.
4. **A plan is sent back, then approved.** In plan mode, ask for a two-step plan. Reply `{"kind":"sendback","text":"Add a test step"}`, then `{"kind":"approve"}` to the new card.
   Expect: Claude revises, the second card has `"version":2`, and the session leaves plan mode. Repeat with the approval in the terminal: the page's log says "You approved plan version N" once.
5. **A note to an idle session.** Once Claude has finished, run `send note <session id> "Say the word pineapple"`.
   Expect: Claude wakes and answers. `send list` shows the note as `sent`, then `picked`.
6. **A note during a running turn.** Ask for something that takes a minute and send a note meanwhile.
   Expect: write down when Claude sees it (during the turn, or right after it). It must not be lost or cut the turn short.
7. **Leaving with a notes waiter open.** Check `hooks` shows `ask.js --notes`, then type `/exit`. Repeat by closing the terminal window.
   Expect: the prompt returns within 2 seconds, and no `ask.js` is left 30 seconds later.
8. **A run without a terminal.** `claude --plugin-dir ./mission-cockpit -p "Say hi"`.
   Expect: it returns as fast as with `COCKPIT_DISABLE=1`. It must not wait for the notes waiter.
9. **The waiting notice.** With a question open, look at the page's log.
   Expect: one "WAITING ON YOU" line for the prompt. Write down the exact text of Claude Code's own notification if there are two.
10. **The oldest version the README names.** Repeat steps 1, 2, 4, 5 and 7 on it.
    Expect: the same, or no card and a dialog that works as usual.

If step 7 hangs, check that `SessionEnd` reached the server: it is what releases the waiter.

## Clean up

```bash
node $CLI stop
rm -rf "$COCKPIT_DIR"
```

## Results

| Step | Claude Code version | System | Date | Result |
|---|---|---|---|---|
| 1. Page first | | | | |
| 2. Terminal first | | | | |
| 3. Terminal says no | | | | |
| 4. Plan back, then approved | | | | |
| 5. Note, idle | | | | |
| 6. Note, running | | | | |
| 7. `/exit` and closed window | | | | |
| 8. `-p` run | | | | |
| 9. Waiting notice | | | | |
| 10. Oldest version | | | | |
