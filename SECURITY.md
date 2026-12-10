# Security policy

Mission Cockpit runs only on your machine: the server binds to `127.0.0.1`, accepts events only with a per-run token from a file only your user can read and a local `Host` (the one exception is a budget change from the cockpit page, which is checked by origin and can only set or clear a budget), proves it holds that token before the hook sends anything, and masks common secrets in shell commands before storing them.

## Reporting a vulnerability

Please don't open a public issue for a security problem. Instead, use GitHub's [private vulnerability reporting](https://github.com/fbrinadze-gti/mission-cockpit/security/advisories/new) for this repository.

Include what you found, the steps to reproduce it and the impact. You'll get a reply within 7 days. Once a fix ships, you'll be credited in the changelog unless you'd rather not be.

## Supported versions

Only the latest release gets security fixes.
