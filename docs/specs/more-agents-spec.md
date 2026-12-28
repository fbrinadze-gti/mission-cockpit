# Antigravity, Gemini CLI and Kiro support

Review copy: https://claude.ai/artifact/6jf12sNeZSvseGdS56V2AD

**Subject:** make Mission Cockpit follow sessions in Google Antigravity, Gemini CLI and Amazon Kiro, set up with one command, and say so in the README and GitHub topics. **Out of scope:** the website, Cursor, answering from the page and cost for these tools, Kiro CLI 2.x, a version bump, and any change for Claude Code or Codex users.

**Why:** the owner asked for it on 28 December 2026. The README's FAQ answers "Does it work with Cursor or Antigravity?" with "Not yet".

## What the user does

```
git clone https://github.com/fbrinadze-gti/mission-cockpit
node mission-cockpit/mission-cockpit/scripts/cli.js setup antigravity
```

`gemini` and `kiro` work the same way. Then they restart the tool. `setup <tool> --remove` undoes it. To update, they pull the repo; they run setup again only if the changelog says so.

## What works

| | Antigravity | Gemini CLI | Kiro IDE 1.0+ and CLI 3.0+ |
|---|---|---|---|
| Opens by itself, session on the page | Yes | Yes | Yes |
| Prompts, commands, file edits, story | Yes | Yes | Yes |
| Task timeline | Through `cockpit_plan` | Its own to-do list, or `cockpit_plan` | Through `cockpit_plan` |
| Sub-agents | Launch only | Launch and finish | Launch and finish |
| "Waiting on you" | No | Permission prompts | Permission prompts |
| Session end | No, only the end of each turn | Yes | CLI only |
| Answering, notes, cost, task arrows | No | No | No |

A command that repeats and fails is marked on the page, but these agents are not told about it.

All three are labelled **experimental**. None is installed on the owner's machine, so they are built from the published docs and tested with sample data, not in real sessions.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | A setup command writes each tool's own user-level config, pointing at the cloned repo. | One mechanism for all three, apps and command line. It edits the user's config files. |
| B | A native plugin for each tool. | Antigravity and Kiro both want a `hooks.json` in the plugin folder with different contents, so the code would be copied into separate packages. |
| C | README instructions to paste config by hand. | Least code, most mistakes. |

## How it works

**1. One translator file, `scripts/agents.js`.** Like `codex.js`, it turns each tool's hook data into the shape `hook.js` already reads. Secrets go through the same `redact()`. It accepts both spellings where the docs disagree, such as `tool_response` and `tool_result`.

**2. One hook per event.** These tools have no background hooks, so every recorded call waits for the hook, about 40 ms. The existing 4-second hard stop stays.

**3. The hook can never block the agent.**
- It always exits 0. Kiro's docs disagree on whether any failing hook blocks a prompt, so the command also catches its own loading errors. Moving or deleting the cloned folder then stops the cockpit, not the agent.
- It prints nothing for Kiro, which adds hook output to the agent's context, and `{}` for Antigravity and Gemini CLI.
- If Node itself is missing the command still fails. Setup runs on Node, so this only happens if Node is removed later.

**4. A task list for tools without one.** Antigravity and current Kiro document no to-do tool, and Gemini CLI switches its own off on Gemini 3. The MCP server gets a `cockpit_plan` tool that takes the full list of steps, each `pending`, `in_progress` or `completed`. The tool itself stores nothing. The hook sees the call, with its session, and draws the list. It is offered only when the server is started by this setup, so Claude Code and Codex see no new tool.

**5. The skill tells the agent to use it.** `SKILL.md` gets one line for these tools. The timeline depends on the agent following it; if it doesn't, the page shows what happened turn by turn.

**6. The page names the right agent.** Four places choose between "Codex" and "Claude". They will share one function that also knows Antigravity, Gemini and Kiro. No layout change.

## What setup writes

| Tool | Hooks | MCP server and skill |
|---|---|---|
| Antigravity | A `mission-cockpit` entry in `~/.gemini/config/hooks.json` | `~/.gemini/config/mcp_config.json` and `~/.gemini/config/skills/`. The app, IDE and command line share all three |
| Gemini CLI | Entries in `~/.gemini/settings.json` | The same file, and `~/.gemini/skills/` |
| Kiro | Its own files, `mission-cockpit.json` and `mission-cockpit-more.json` in `~/.kiro/hooks/`. The second holds the newer events, so a Kiro that doesn't know them still loads the first | `~/.kiro/settings/mcp.json` and `~/.kiro/skills/` |

- Every existing file is copied next to itself (`.before-mission-cockpit`) before the first change.
- Other entries are kept. Running setup twice changes nothing.
- A file that isn't plain JSON (for example, one with comments) is left alone, and setup says what to add by hand.
- `--remove` takes out only what setup added.

## README and GitHub topics

- The "works with" badge, intro, install steps, FAQ and Limits cover all five tools, with the three new ones marked experimental.
- The install section says Gemini CLI now needs an enterprise licence or a paid API key, and points everyone else to Antigravity.
- The plugin's own README, the changelog and the repo description match.
- New topics `antigravity`, `gemini-cli` and `kiro` are added only after the PR is merged.

## Checks

- Sample data for each tool and event goes through the translator, including broken input and secrets.
- Setup and remove run against a temporary home folder: new files, existing entries, a second run, unreadable files, and paths with spaces. Tests never touch the real `~/.gemini` or `~/.kiro`.
- The written hook command is really run, and must exit 0 when the cloned folder is gone.
- One end-to-end run per tool: sample hooks in, tasks on the server out.
- All existing tests pass, and the Claude Code and Codex hook files are unchanged.

## Risks

- **Undocumented fields.** Kiro doesn't publish argument names for most of its tools. An unknown one still shows as an activity line, with less detail. `COCKPIT_CAPTURE=1` records what a tool really sends, so a user's report can fix it.
- **These tools change fast.** The README names the versions and the date the docs were read.
