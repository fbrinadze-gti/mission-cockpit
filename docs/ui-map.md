# UI map

Where every screen and component lives. Find the component here, open the files it names, change it, then **update this file in the same commit**.

Names, not line numbers: search for the id, class or function. All files are in `mission-cockpit/web/`, except the [website](#website)'s, in `site/public/`. `tests/suite.test.js` fails when an id in the HTML is missing here, or when this file names an id or function that no longer exists.

## Screens

| Screen | Address | Markup | Drawn by | Styles |
|---|---|---|---|---|
| [Session list](#session-list) | beside every page from 1050 px; `/` below that | `#sessions` | `sessions.js` `renderList()` | `index.html` |
| [Open session](#open-session) | `/s/<id>` | `#page`, `#cockpit` | `page.js` `renderAll()` | `index.html` |
| [All sessions](#all-sessions) | `/` (body has class `hangar`) | `#shared-clock` | `page.js` `renderHangar()`, `sessions.js` `renderClock()` | `index.html`, "shared clock" block |
| [Demo and replay](#demo-and-replay) | `?demo`, or the Replay button | same as Open session | `page.js` `startDemo()`, `startReplay()` | same |
| [Team board](#team-board) | the board server, `board.html` | `#app`, `#panel` | `board-page.js` | `board.css` |

The cockpit is one page, `index.html`. `openSession()` and `showHangar()` in `page.js` switch between its screens without a reload.

```
from 1050 px
+-----------+--------------------------------------------+
| #sessions | #mission   title, facts, status     #top   |
|           | #waiting   "Needs you" banner              |
| Needs you | #reply-slot  question or plan card         |
| Later     | #missions  mission tabs                    |
| Working   | #since     "Since you left"                |
| Earlier   | #tools     range, Tasks/Agents, feed       |
|           | #kpis      More numbers (closed at first)  |
|           | #gantt-panel  timeline, lanes or turns     |
|           |   or #changes-panel                        |
|           | #crew      agents line and cards           |
|           | #log-panel    Details only                 |
|           | #foot                                      |
+-----------+--------------------------------------------+
            ^ #list-edge (drag, double-click or B)
```

## Shared look

| What | Where |
|---|---|
| Colours, radii, fonts, control height | `:root` and `[data-theme=light]` at the top of `index.html`. Change both themes |
| Team board colours | `:root` in `board.css`. A separate set: a change in `index.html` does not reach it |
| Chart colours on the team board | `gantt.js` `th()` swaps them for the light theme |
| State colours | Amber means "needs you", red means "stuck", nothing else. `--need --work --stuck --good --quiet` are for dots and bars; `--amber --red --cyan --green` are for text |
| State words | `STATE` and `TONES` in `page.js`, `WORD` and `GROUPS` in `sessions.js`. Keep them the same |
| Buttons | `.btn` (plain), `.seg` (segmented) in `index.html`; `.rp-btn`, `.rp-main` in `reply.css`; `.rv-btn`, `.rv-go` in `review.css`; `.share-go` in `index.html` |
| Motion | `motion.js`; everything respects Reduce Motion through `calm()` |
| Theme switch | `#theme-btn`, `setTheme()` in `page.js`; the board has its own `setTheme()` in `board-page.js` |

Widths where the layout changes:

| Width | Change |
|---|---|
| 1050 px and up | List and session side by side |
| 1050 to 1219 px | Tighter `#tools`, to stay on one line |
| up to 1049 px | One page at a time: larger text, `#tabs`, `#bar` with Back, questions in a sheet |
| up to 720 px | Phone: `#top` folds behind `#menu-btn`; `placeTools()` moves `#feed-seg` and `#nums-btn` into `#menu-tools`; bars sit under their text; no legend |
| up to 600 px / 430 px | `review.css` padding / `board.css` single column |

1050 is also in `motion.js` `wide()`, `page.js` `narrow` and `sessions.js` `onPhone()`; 720 is also in `page.js` `phone` and `renderLanes()`. Change them together.

## Session list

`#sessions`, inside `#desk`. Built once by `build()` in `sessions.js`; `renderList()` updates it.

| Component | Selector | Code |
|---|---|---|
| All sessions link | `#side`, `#hangar-btn` | `index.html` |
| Search | `.ses-find`; `.ses-look` when narrow | `build()`, `match()`, `search()` |
| Groups: Needs you, Later, Working, Earlier | `#session-list`, `.ses-group` | `GROUPS`, `group()` |
| Session row: dot, name, line, age | `.ses`, `.ses-face`, `.ses-name`, `.ses-line`, `.ses-time`; state as `.is-<state>` | `newRow()`, `drawRow()` |
| Later button, also by swipe | `.ses-later` | `setLater()`; `motion.js` `swipes()` |
| Answer / Review button (below 1050 px) | `.ses-ask` | `newRow()`; `page.js` `askInSheet()` |
| Show all; empty text | `.ses-more`; `.ses-none` | `renderList()` |
| Narrow list with short names, 112 px | `body.narrow-list` | `setNarrow()`; hover card `showCard()` |
| Draggable edge | `#list-edge` | `initEdge()`, `drawSize()`, `listWidth()` |
| Keyboard button and shortcuts | `#keys-btn` | `onKey()`, `showKeys()` |

The 112, 320 and 700 px widths are in both `index.html` and the top of `sessions.js`.

## Open session

### Header

| Component | Selector | Code (`page.js`) |
|---|---|---|
| Title | `#mission`, `#mission-name` | `renderTop()` |
| Project and branch | `#project`, `#branch-at`, `#branch` | `renderTop()` |
| State word and why it is stuck | `#status`, `#status-why` | `stateNow()`, `renderTop()` |
| Tasks done, finish time, cost | `#done-of`, `#eta-lbl`, `#eta`, `#cost` | `renderTop()`, `renderEta()` |
| Tools on the right | `#top`, `#picker-cell` | |
| Replay, Copy summary | `#replay-btn`, `#copy-btn` | `startReplay()`, `copyText()` |
| Save recap, Share | `#recap-btn`, `#share-btn` | shown by `renderTop()`; see [Overlays](#overlays) |
| Notifications, theme | `#notify-btn`, `#theme-btn` | `renderNotify()`, `setTheme()` |

### Waiting for you

| Component | Selector | Code |
|---|---|---|
| Banner | `#waiting`, `#waiting-text`, `#waiting-age`, `#waiting-go` | `page.js` `renderTop()`, `bannerAsk()` |
| Where cards appear | `#slot-home`, `#reply-slot` | `page.js` `replySlot()`; `reply.js` `draw()` |
| Question card | `.rp-card`, `.rp-q`, `.rp-opt`, `.rp-own` | `reply.js` `questionCard()` |
| Plan review card | `.rp-plancard`, `.rp-scroll`, `.rp-diff`, `.rp-comment` | `reply.js` `planCard()`; Markdown in `plan.js` `render()` |
| Card buttons and Later | `.rp-actions`, `.rp-main` | `reply.js` `card()`, `later()`, `inTerminal()` |
| Previous / Next between cards | `.rp-nav`, `.rp-where` | `reply.js` `init()`, `step()` |
| Turn on answering (pairing) | `.rp-pair`, `.rp-code`, `.rp-steps` | `reply.js` `buildPair()`, `pairing()` |
| Note to Claude | `.rp-note`, `.rp-noteform`, `.rp-notes` | `reply.js` `noteButton()` |

All `.rp-` styles are in `reply.css`.

### Missions and tools

| Component | Selector | Code (`page.js`) |
|---|---|---|
| Mission tabs and finished list | `#missions`, `.tab`, `.shelf` | `renderTop()` |
| "Since you left" | `#since`, `#since-text`, `#since-x` | `showSince()`, `hideSince()` |
| Now / Whole mission | `#tools`, `#range-seg` | `showRange()` |
| Tasks / Agents | `[data-view]` | `setView()` |
| Story / Details / Changes | `#feed-seg` | `setFeed()`, `showFeed()` |
| More numbers | `#nums-btn`, `#kpis`: `#k-total`, `#k-done`, `#k-run`, `#k-queued`, `#k-blocked`, `#k-stalled`, `#k-agents`, `#k-tools`, `#k-files`, `#k-usage-cell`, `#k-usage`, `#clock` | `renderTop()`, `renderClock()` |

### Main panel

`#gantt-panel` shows one of the first three; Changes takes its place.

| View | Selector | Code |
|---|---|---|
| Tasks: a row of text per task | `#gantt-wrap`, `#rows`, `.task`, `.txt`, `.tb` | `page.js` `renderRows()`, `drawRow()`; order and folding in `arrange()` |
| What an agent says about its task, on a second line | `.say` | `page.js` `sayHtml()`, drawn by `drawRow()`; kept in `core.js` `takeReport()` |
| Tasks: the bars behind the rows | `#gantt` | `gantt.js` `tasks()`, `desk()`; placed by `page.js` `rowLayout()` |
| Agents: a lane each | `#gantt` | `page.js` `renderLanes()`; `gantt.js` `lanes()`, `deskLanes()` |
| No tasks: what happened, turn by turn | `#turns`, `#turns-note`, `#turns-list` | `page.js` `renderTurns()`, `drawTurns()` |
| Story lines in an open row | `.story` | `page.js` `storyHtml()`, `lineOf()`; sentences in `core.js` `storyText()` |
| Legend | `#legend` | `LEGEND`, `renderLegend()` in `page.js` |
| Empty text | `.empty` | `page.js` `renderGantt()`, `renderLanes()` |
| Changes by task, with diffs | `#changes-panel`, `#changes-bar`, `#changes-say`, `#changes-go`, `#changes` | `page.js` `renderChanges()`; `review.js` `render()`, `fileView()`, `fileBody()`, `drawNote()`; `review.css` |

### Below the panel

| Component | Selector | Code (`page.js`) |
|---|---|---|
| Agents line | `#crew`, `#crew-btn` | `renderCrew()` |
| Agent cards | `#agents`, `.agent`, `.chip`, `.loopbadge` | `renderAgents()` |
| Activity log (Details) | `#log-panel`, `#log`, `.l` | `renderLog()`, `logLine()` |
| Footer: connection light, version, team sharing | `#foot`, `#link`, `#ver`, `#team` | `setLink()`, `showTeam()` |

## All sessions

Every session of the last 6 hours on one time axis, the rest under Earlier. `showHangar()` hides `#cockpit` and shows `#shared-clock`; `#status` then counts the sessions that need you, work or are stuck.

| Component | Selector | Code (`sessions.js`) |
|---|---|---|
| Axis | `.clk-axis` | `buildClock()`, `renderClock()` |
| Lane: name, line, bar, forecast, now mark | `.clk`, `.clk-text`, `.clk-track` | `newLane()`, `drawLane()` |
| Which sessions, and the time range | | `clock()` |
| Earlier and Show all | `.clk-old`, `.clk-rows` | `buildClock()` |
| Empty text | `.clk-none` | `renderClock()` |

Its styles sit between the `shared clock:start` and `shared clock:end` comments in `index.html`.

## Below 1050 px

| Component | Selector | Code |
|---|---|---|
| Bar with Back, title and Menu | `#bar`, `#back-btn`, `#bar-name`, `#menu-btn` | `page.js` `goBack()`, `placePages()` |
| Sessions / Clock tabs | `#tabs` | `page.js` `showTab()` |
| Question in a sheet over the list | `.sheet`, `.sheet-scrim`, `.sheet-grab` | `page.js` `askInSheet()`; `motion.js` `sheet()` |
| Swipe back, swipe for Later | `[data-back]`, `[data-swipe]` | `motion.js` `swipes()` |
| Tools behind Menu (up to 720 px) | `#menu-tools` | `page.js` `placeTools()` |

## Overlays

| Component | Selector | Code |
|---|---|---|
| Task and agent card, on hover or pinned by a click | `#tip` | `page.js` `taskTip()`, `laneTip()`, `showTip()`, `unpin()` |
| Notice, bottom right: new session, unsent text, no connection, no key | `#notice` | `page.js` `renderNotice()` |
| Short message at the top | `#toast` | `page.js` `toast()` |
| Keyboard dialog | `#keys`, `#keys-title` | markup in `index.html`; `sessions.js` `showKeys()` |
| Mission finished card | `.share-moment` | `share.js` `finish()` |
| Share dialog and its picture | `dialog.share`, `.share-pic` | `share.js` `open()`, `svg()` |
| Save recap dialog and its picture | `.rv-dialog` | `review.js` `recapDialog()`, `draw()` |
| Screen reader announcements | `#live` | `page.js` `renderRows()`, `endSheet()` |
| Tab icon and title | `#favicon` | `page.js` `setFavicon()`, `renderTop()` |

A new shortcut goes in both `onKey()` and the `#keys` dialog.

## Demo and replay

Same screen, fed by a script. The demo hides `#picker-cell` and shows `#demo` with `#replay` in the footer.

| Component | Code |
|---|---|
| Sample question, plan, diffs and other sessions | `demo.js` `question()`, `plan()`, `changes()`, `sessions()` |
| Running it, and its card | `page.js` `runDemo()`, `demoAsk()`, `demoSay()` |
| Replaying a real session | `page.js` `replayScript()`, `startReplay()` |

## Team board

`board.html` with `board.css`. No inline styles: the page's security policy blocks them.

| Component | Selector | Code (`board-page.js`) |
|---|---|---|
| Header: state and theme | `#top`, `#status`, `#theme-btn` | `start()` |
| Project cards | `#app`, `.cards`, `.card` | `renderBoard()` |
| Member row: state, progress, ETA, chips | `.member`, `.mh`, `.pr`, `.chips` | `rowHtml()` |
| "Same branch" and "people on this project" | `.callout` | `calloutHtml()` |
| One member's timeline | `#panel`, `.gwrap` | `renderMember()`; chart by `gantt.js` `tasks()` and `lanes()` without `opts.layout` |
| Paste your share link | `#paste`, `#tok`, `#rem` | `pasteHtml()` |
| Sample data (`#demo` in the address) | | `demoData()` |

`gantt.js` is shared: check both pages after changing it.

## After a UI change

1. Update the rows above for anything added, moved, renamed or removed, and the layout sketch if the order changed.
2. `npm run demo`, and `npm run demo -- --team` for the board. Look at light and dark, at 1280, 900 and 400 px.
3. `npm test`. `tests/fixtures/gantt/` holds the expected chart drawings.
4. Replace the pictures in `docs/media/` that show the changed part.

## Website

The public site, separate from the app. All files are in `site/public/`. Colours, sizes and spacing come from `tokens.css`; every other style is in `site.css`. `site.js` runs the rack and Copy; the rest is plain HTML.

| Screen | Address | File |
|---|---|---|
| Front page | `/` | `index.html` |
| Privacy | `/privacy` | `privacy.html` |
| Page not found | any other | `404.html` |

| Component | Selector | Notes |
|---|---|---|
| Header, footer | `.top`, `.foot` | Repeated in all three pages: change them together |
| Opening | `.opening`, `.button` | The headline count is `[data-need]`, set by `site.js` |
| Rack of sample sessions | `.rack`, `.strip[data-state]` | States: `asks`, `answered`, `stuck`, `runs`, `done` |
| Answer buttons, handwritten answer | `.act button`, `.act .pen` | `site.js` |
| Line under the rack, Put them back | `.rack-note`, `[data-reset]` | `site.js` |
| Install band, Copy | `#install`, `#command`, `[data-copy]` | The command must equal the README's |
| Labelled strip | `.boxes` | Rows up to 820 px |
| Screenshots | `.shot-right`, `.shot-left` | Pictures in `assets/img/` |
| Why not just use `claude agents` | `#claude-agents` | Plain text. The README has the same comparison: change both |
| What it sends, What it can't do | `.pair`, `#limits` | |
| Text of Privacy and 404 | `.plain`, `#main` | |

The layout changes at 1080 px and 820 px.
