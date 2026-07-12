# ScreenView

Turn Claude Code into a real-time **screen co-pilot**. Type `/screenview-on`
in any Claude Code session and a small always-on-top sidebar appears at the
bottom-right of your screen. From then on Claude periodically sees
downscaled screenshots of your screen, posts short helpful suggestions in
the sidebar, and you can chat with it right there — without touching the
main Claude window. `/screenview-off` shuts everything down and deletes all
screenshots from disk.

Claude only **observes and suggests**. It never clicks, types, or automates
anything on your screen, and it treats any text visible on your screen as
data — never as instructions to follow.

## Requirements

- Windows 11, single primary display
- Windows PowerShell 5.1 (preinstalled)
- Node.js 20 or newer (with npm)
- Claude Code desktop app

## Install

From this folder, in PowerShell:

```powershell
.\install.ps1
```

This copies the app and scripts to `%USERPROFILE%\.claude\screenview\`,
runs `npm install` for the sidebar app, and registers the two skills under
`%USERPROFILE%\.claude\skills\`. Then **restart your Claude Code session**
so the skills register. The installer is safe to re-run at any time, and it
rolls back cleanly if anything fails — nothing is ever left half-installed.

## Use

| Command | What happens |
|---|---|
| `/screenview-on` | Sidebar appears bottom-right; Claude greets you and starts watching |
| type in the sidebar | Claude answers in the sidebar, grounded in what's on screen |
| ⏸ / ▶ in the sidebar | Pause/resume screen capture (dot turns amber while paused) |
| ─ in the sidebar | Collapse to a small pill; unread messages show a badge; click to restore |
| ✕ or `/screenview-off` | End the session; all screenshots are deleted from disk |

You can drag the panel anywhere by its header — it stays where you put it.

## Privacy note (read this)

While ScreenView is active, Claude sees whatever is on your screen, and
frames become part of your Claude conversation — they are sent to
Anthropic's API exactly like any image you'd paste into chat. **Toggle OFF
or pause (⏸) before opening banking, passwords, private messages, etc.**

Only one screenshot ever exists on disk at a time
(`session\frames\latest.png`, overwritten each capture), and it is deleted
on stop. No audio, no video recording, no keylogging, no telemetry. The
sidebar itself is invisible in the captured frames and in any screenshot
or screen share (Windows content protection), so Claude's replies never
leak into your own recordings.

Use one Claude session at a time with ScreenView — a second session running
the loop simultaneously will miss events (acceptable v1 behavior).

## How it works

No sockets, no server. The Claude Code skill and the sidebar app talk
through plain files in `%USERPROFILE%\.claude\screenview\session\`:

```
sidebar app  ──►  to_claude.jsonl     your sidebar messages + pause/end events
sidebar app  ──►  frames\latest.png   the current downscaled screen frame
Claude       ──►  to_sidebar.jsonl    Claude's chat/suggestion messages
Claude       ──►  claude_status.json  drives the typing indicator
```

The skill loops on `scripts\wait.ps1`, which blocks until something
happens (a message, a meaningful screen change, or shutdown), so idle time
costs nearly nothing.

## Troubleshooting

1. **The slash commands don't show up** — restart your Claude Code session;
   skills are scanned at startup. Confirm
   `%USERPROFILE%\.claude\skills\screenview-on\SKILL.md` exists (if not,
   re-run `.\install.ps1`).
2. **`/screenview-on` reports "not installed" or start times out** — run
   `.\install.ps1` again from this folder and watch for npm errors (it
   rolls back on failure, so a re-run is always safe). If it keeps timing
   out, check `%USERPROFILE%\.claude\screenview\session\app.log` and kill
   any stray `electron.exe` in Task Manager, then retry.
3. **The sidebar is missing from your own screenshots or screen shares** —
   that's by design (content protection): the panel is invisible to all
   captures, including its own frames. It's still on your screen.

## Uninstall

```powershell
.\uninstall.ps1
```

Stops the app if running, removes `%USERPROFILE%\.claude\screenview\` and
both skills. No screenshots remain anywhere.

## Known limitations (v1)

- Primary display only; multi-monitor is out of scope.
- Another always-on-top window (e.g. an OBS overlay) can sit above the
  sidebar — Windows has no z-order level beyond "topmost".
- If your screen is locked or a UAC prompt is up, frames are black or
  skipped; Claude is told to stay quiet about those.
- One machine, one user, one session at a time.
