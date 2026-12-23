---
name: device-testing
description: Check a change in the running app before calling it done, and keep screenshots and recordings as evidence – which tool drives which target (web pages and Electron apps, iOS/Android simulators and devices, native macOS apps, your person's signed-in browser), and how a screenshot or recording is made, checked and named. Use when a task changes UI or behaviour you can see, when asked to verify, reproduce a bug, or attach screenshots or a recording.
---

# Testing in the running app

Gooko runs on the host Mac. Each kind of target has one tool: it drives the target, takes its screenshots and records
it. Prefer it to building another way around it. None of them comes with Gooko: your person installs `agent-browser`,
`agent-device`, Xcode (for `xcrun simctl` and iOS simulators), the Android SDK (`adb`, emulators) and cua-driver (for
`computer_call` and `browser_call`). When the one a check needs is missing (`command -v`, `xcrun simctl list`), say so
in your summary, with what you could not check, and do not install it yourself.

| Target | Tool | Notes |
|---|---|---|
| A web page under test, an Electron app (over CDP) | `agent-browser` (CLI) | its own headless Chrome per session; read the `agent-browser` core skill first; Electron: its electron skill |
| iOS simulator, iPhone over USB, Android emulator or device | `agent-device` (CLI) | accessibility snapshots with refs; `agent-device help workflow` |
| A native macOS app | `computer_call` | the `host-automation` skill: the Mac is shared and calls wait their turn |
| A site that needs your person's logins | `browser_call` | the `host-automation` skill; never for a page under test |

- The project comes first: when its instructions say how to verify (a script, its own Playwright suite, a fixed set of
  screenshots), do that. Running the project's tests does not replace looking at what you changed.
- Otherwise prefer the table's tool: each runs in a session of its own and writes the screenshots and `.mp4`
  recordings the Evidence section below expects. Use another browser driver (Playwright, Puppeteer) only when the
  project already has one, and keep its evidence the same way. Not `screencapture`, `osascript` or other GUI
  scripting: the Mac is shared, and `computer_call` is what makes desktop actions wait their turn.
- `xcrun simctl` creates, boots and shuts down the simulator, and does what agent-device has no command for (`openurl`,
  `push`). Taps, screenshots and recordings go through agent-device.

## Rules

- Verify what you changed, on every platform it affects, before your summary says it works. If you could not verify
  (no device, the app does not start, missing test data), say so and why; do not guess.
- Use **Gooko's own simulator**, never one your person is using: `Gooko iPhone`. Create it once if missing, from a
  recent iPhone in `xcrun simctl list devicetypes`: `xcrun simctl create "Gooko iPhone" <device type>` (the newest
  installed iOS runtime is used). When you have finished checking, shut down the simulator you booted
  (`xcrun simctl shutdown "Gooko iPhone"`) and an Android emulator you started (`adb -s <serial> emu kill`): nothing
  else does, and each holds gigabytes of memory.
- Physical devices (an iPhone on USB) only when the task asks for one; never erase, sign out of or reset a device or
  an app's data. Test accounts and wallets come from the project's own instructions, never from you.
- Browser: use a fresh agent-browser session per task (`--session <task>`); do not drive your person's own Chrome profile
  unless asked. Close sessions you opened (`agent-browser --session <name> close`).
- Ports: use your own, `$GOOKO_PORT` to `$GOOKO_PORT+9` (every session, Gooko and assistant has its own block); only
  without `$GOOKO_PORT` pick free ones (check with `lsof -iTCP:<port> -sTCP:LISTEN`).
- Stop what you started (dev servers, Metro, Electron, simulators, recordings) before you finish: a process left
  running in a worktree keeps its folder from being cleaned up.
- Light and dark, and every interface language the change touches, are separate checks when the change is visual.

## Evidence

Everything goes in `$GOOKO_EVIDENCE_DIR` (one folder per conversation), named after what it shows
(`settings-dark-zh.png`, `theme-switch-after.mp4`). List the files in your summary and show the ones that matter in
your reply.

- **A screenshot** when a state shows the change; a pair with the same viewport, theme and data for before and after.
- **A recording** only when motion is the point: an animation or transition, a flow of several steps, a bug that shows
  only while something moves. Always `.mp4`: every tool here writes it and the contact sheet below reads it.
- Look at what you captured and judge it against what the task asked for: a saved file is not a check. Open every
  screenshot with your read tool, unless the tool that took it already returned the image (`computer_call` and
  `browser_call` do). A recording you cannot watch: read its contact sheet (the frames where the screen
  changed, with their times) the same way: the starting state, each step and the result are there; no black frames,
  no wrong window, nothing private (another account, a token, someone else's window). Say what you saw.

Recording, per tool:

| Target | Start | Stop | Contact sheet |
|---|---|---|---|
| agent-browser | `record start <file>.mp4 --cursor --contact-sheet` | `record stop` | written beside it: `<file>.contact-sheet.png` |
| agent-device | `record start <file>.mp4` (taps are drawn in) | `record stop` | `agent-device record contact-sheet <file>.mp4 --out <sheet>.png` |
| native macOS app | see the `host-automation` skill | | the agent-device command above reads any `.mp4` |

Get the app to the starting state before `record start`: setup is not part of the film. Then hold the starting state a
moment, do the steps at the pace a person would, and leave the result on screen for two seconds before `record stop`.
Keep the viewport or device the same throughout, and for before and after do the same steps on both. Delete a take
that went wrong, unless the failure is what you are showing.

## agent-device in short

Name the session on **every** command (without it a command looks for a default session and fails):

```bash
S=$GOOKO_CONVERSATION
agent-device doctor                         # once, if something does not work
agent-device open com.apple.Preferences --platform ios --device "Gooko iPhone" --session $S
agent-device snapshot -i --session $S       # interactive elements with @refs
agent-device press @e3 --settle --session $S
agent-device screenshot "$GOOKO_EVIDENCE_DIR/settings.png" --session $S
agent-device record start "$GOOKO_EVIDENCE_DIR/open-settings.mp4" --session $S   # ... the steps ...
agent-device record stop --session $S
agent-device close --session $S
xcrun simctl shutdown "Gooko iPhone"
```

Refs are valid only in the latest output. Prefer accessibility snapshots for deciding; screenshots are evidence.

## agent-browser in short

```bash
agent-browser --session t1 open http://localhost:5173
agent-browser --session t1 snapshot -i
agent-browser --session t1 click @e2
agent-browser --session t1 screenshot "$GOOKO_EVIDENCE_DIR/home.png"
agent-browser --session t1 record start "$GOOKO_EVIDENCE_DIR/theme-switch.mp4" --cursor --contact-sheet   # ... the steps ...
agent-browser --session t1 record stop
agent-browser --session t1 close
# An Electron app started with --remote-debugging-port=9333:
agent-browser --session t1 connect 9333
```
