# ScreenView

Type `/screenview-on` in Claude Code and a small panel opens in the bottom-right
corner of the screen. Claude sees your screen, answers questions about it in the
panel, and points out mistakes it notices. `/screenview-off` or ✕ closes it.

Claude only looks and talks. It cannot click, type or open anything.

## Install or update

You need Windows 11, [Node.js](https://nodejs.org) 20 or newer, and Claude Code.

1. On GitHub, click **Code**, then **Download ZIP**, and extract it.
2. Double-click **Install ScreenView.cmd**. The first time it downloads about
   150 MB. Windows may warn you, because the file is not signed.
3. Open a **new** Claude Code session and type `/screenview-on`.

The installer closes an open panel by itself. If the download fails, the version
you had keeps working.

## Use

| | |
|---|---|
| `/screenview-on` | Opens the panel. You can add what you are working on: `/screenview-on a poster for Saturday` |
| Write in the panel, or press *Check text*, *Improve this* or *Explain* | Claude answers from a fresh picture of your screen |
| Light bulb | Turns off comments you didn't ask for. Remembered for next time |
| Pause | Claude stops seeing the screen. You can still write |
| ─ | Shrinks the panel to a small pill |
| ✕ or `/screenview-off` | Ends the session |

## Privacy

- **Pause before passwords, banking or private messages.** Every picture Claude
  looks at is sent to Anthropic, like a picture you paste in the chat.
- ScreenView itself keeps pictures only in memory. **Claude Code does save the
  pictures Claude looked at**, with the conversation, under
  `%USERPROFILE%\.claude\projects`.
- The panel does not appear in screenshots or screen sharing.

## How it works

```
Claude Code                                         the panel (Electron)
  helper "screenview"  <-- MCP -->  bridge.js  <-- named pipe -->  main.js
```

`/screenview-on` starts a helper that has exactly two tools: `next` (say
something, then wait for the next event) and `zoom` (look closer at the last
picture). `bridge.js` offers those tools and opens the panel. There is no
network port, no API key and nothing written to disk except settings and a log
without message text.

| | |
|---|---|
| `src/agent/screenview.md` | How Claude behaves, and which model it uses |
| `src/skills/` | The two commands |
| `src/app/bridge.js` | The tools, and `--stop` |
| `src/app/main.js` | Window, screenshots, connection |
| `src/app/session.js` | Who is waiting for what, and when Claude may interrupt |
| `src/app/change-detector.js` | Notices changes, ignores videos |
| `src/app/renderer/`, `preload.js` | What you see |

## Tests

```powershell
npm install --prefix src/app
node src/app/node_modules/electron/install.js
node --test "tests/*.test.js"
```

This opens the real panel for a few seconds, with a drawn picture instead of
your screen. `tests/wiring` checks the command inside a real Claude Code without
using your plan. `tests/live` plays a session against the real Claude. Each file
starts with how to run it.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

## Limits

Main screen only. One session at a time. Windows only.

`BLUEPRINT.md`, `DELIVERY.md` and the `HANDOFF` files describe version 1, which
worked differently.
