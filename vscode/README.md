# Mission Cockpit for VS Code

The live [Mission Cockpit](https://github.com/fbrinadze-gti/mission-cockpit) for Claude Code, in an editor panel beside your code, so you don't have to switch to a browser tab.

- **Panel:** the full cockpit (Flight Plan, agents, activity feed) for the session running in this workspace.
- **Status bar:** `🛰 3 running · ETA 4m`. Click it to open the panel.
- **Opens itself:** when Claude starts building in this workspace, the panel opens beside the editor without taking the focus. No browser tab opens for it.

## Requirements

The **mission-cockpit Claude Code plugin** does the recording. Install it first:

```
/plugin marketplace add fbrinadze-gti/mission-cockpit
/plugin install mission-cockpit@mission-cockpit-local
```

This extension only shows what the plugin's local server already serves. It has no settings: it reads the same `COCKPIT_DIR`, `COCKPIT_PORT` and `~/.claude/cockpit/config.json` as the plugin.

## Which session it follows

The session whose working folder is the open workspace, or a folder or git worktree inside it. With several running, the most recent live one wins. Sessions in other folders are left alone and open in the browser as usual. The command **Mission Cockpit: Open Panel** shows the current one, or the list of all sessions when there's none.

## WSL and Remote-SSH

The extension runs on the same side as Claude Code (the WSL distro or the SSH host), where the cockpit server runs. The panel reaches the server through VS Code's port forwarding, so nothing has to be opened by hand.

## Privacy

Everything stays on your machine. The extension reads the cockpit token file, checks the server proves it holds the same token, and then uses only the read-only page key, the same one a cockpit link carries. The token itself is never sent anywhere or put in a URL. The panel has no script of its own: it holds one frame on the local cockpit page.

## Build

```bash
cd vscode
npm run package        # mission-cockpit-<version>.vsix
code --install-extension mission-cockpit-*.vsix
```
