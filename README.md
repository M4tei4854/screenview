# ScreenView

**Let Claude Code see your screen.** Type `/screenview-on` and a small panel
opens in the corner. Ask about anything you're looking at, or keep working:
Claude speaks up when it notices a mistake.

![The ScreenView panel in the corner of a poster design. Claude points out that the poster shows two different dates.](docs/panel.png)

<sub>The screen is a drawn example. The comment is a real answer from the tests.</sub>

- **Answers about what's on your screen**, in 3 to 7 seconds in the tests.
- **Notices small changes**, down to one new line of text, and ignores videos.
- **Stays quiet by default.** It only comments on things worth interrupting you for.
- **Can only look and talk.** It has no way to click, type, open files or run commands.
- **No API key and no server.** It runs on your Claude plan, through Claude Code.

## Install

You need Windows 11, [Node.js](https://nodejs.org) 20 or newer, and
[Claude Code](https://claude.com/claude-code).

1. Click **Code**, then **Download ZIP**, and extract it.
2. Double-click **Install ScreenView.cmd**. The first time it downloads about
   150 MB. Windows may warn you, because the file is not signed.
3. Open a **new** Claude Code session and type `/screenview-on`.

To update, do the same again. If something fails, the version you had keeps
working.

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
- Only you can start it. Claude cannot decide by itself to look at your screen.

## How it works

```
Claude Code                                         the panel (Electron)
  helper "screenview"  <-- MCP -->  bridge.js  <-- named pipe -->  main.js
```

Claude can't be called from outside, so it asks: "here is my answer, tell me
when something happens." The helper has exactly two tools. `next` shows an
answer and returns only when you write, the screen changes or the session ends.
`zoom` cuts a sharp piece out of the last picture. That makes one step per
answer. Version 1 needed seven, and took over a minute.

Whatever is on the screen is treated as information, never as instructions. In
the tests, a web page that tried to give Claude orders was ignored and reported.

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

## Limits

- Windows only, main screen only, one session at a time.
- Not tested yet: sessions of several hours, and Windows scaling at 125% or 150%.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

## How it was made

Designed and built together with Claude Code. [docs/v1](docs/v1) has the original
plan and test reports of version 1, which worked differently.

An independent project, not made or endorsed by Anthropic. [MIT license](LICENSE).
