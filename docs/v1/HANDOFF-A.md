> **History.** This describes version 1 (July 2026). Version 2 replaced the scripts, the files in `session\` and the way Claude waits. See the [README](../../README.md).

# HANDOFF-A — Electron sidebar app (Worker A, Phase 1)

**Scope built:** everything in BLUEPRINT §6 (component spec A) + §9 (visual design), in `src\app\`.
**Verified on:** the real target machine (Windows 11 Home, 2560×1440 @100% DPI, Node v24.15.0, npm 11.12.1), 2026-07-12.

## Files delivered

```
src\app\
├── package.json          electron 43.1.0 (pinned), marked 18.0.6 (pinned); scripts: start, demo
├── main.js               window mgmt, capture engine, file IPC, demo feed, lifecycle
├── preload.js            contextIsolation bridge (window.screenview) + marked config
└── renderer\
    ├── index.html        header / paused banner / message list / typing row / new-chip / composer / pill
    ├── style.css         §9 palette, radii, type, spacing, animations
    └── renderer.js       message rendering, DOM-walk sanitizer, composer, collapse, badges
```

`npm install` was run in `src\app` (node_modules present). No bundler, no framework, plain JS per §3.

## Runtime paths & QA env vars (read this, Worker C)

- Session dir defaults to `%USERPROFILE%\.claude\screenview\session\` — resolved from the **user profile** (`os.homedir()`), never relative to the app dir. The app creates `session\` and `session\frames\` on startup.
- **`SCREENVIEW_ROOT`** env var overrides the root (default `%USERPROFILE%\.claude\screenview`). All my testing used a scratch root; the default path has never been written to on this machine.
- **`SCREENVIEW_ALLOW_CAPTURE=1`** (QA only): skips `setContentProtection(true)` so the sidebar is visible in screenshots. Needed because content protection hides the window from *all* captures — including the QA screenshots §12 tells workers to take. Never set it in production; the ON skill must not set it.
- `--remote-debugging-port=NNNN` works for CDP-driving the renderer in QA (that is how most interaction tests below were done).

## §6.7 acceptance criteria — results

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | `npm start` opens sidebar bottom-right, frameless, always-on-top, above taskbar | **PASS** | Window at exactly (2164, 816) 380×560 = work-area bottom-right with 16px margins (verified via CDP `window.screenX/Y`). Screenshot shows it floating over a maximized foreground window with the taskbar visible below. Note: another *topmost* window shown later can cover it — Windows has no z-band above HWND_TOPMOST — but browsers are normal windows, so the criterion as written passes. |
| 2 | `npm run demo` renders all four message types per §9; wrap, scroll, auto-stick, "↓ new" chip | **PASS** | Screenshots verified: chat bubble, suggestion card (2px terracotta left border, `rgba(217,119,87,0.08)` fill, 💡), centered gray system line, right-aligned user bubble. Long markdown message with list + code block wraps correctly. Chip appears when scrolled up and a message arrives, list does NOT yank; clicking chip scrolls to bottom and hides it. Demo captures **zero** frames (frames dir empty). |
| 3 | Capture pipeline: latest.png long edge 1568, seq behavior, sidebar absent in frame | **PASS** | meta.json: `width:1568, height:882`. Static screen 78s (verified with a static cover window) → exactly 2 saves, both 30s heartbeats with `changedPct:0` (wait.ps1 can suppress them per §7.3). Screen changes advance seq immediately. The sidebar is fully **absent** (not black) from its own frames on this machine — frame shows the content behind it; §6.7-3 wording allows either. |
| 4 | Composer send → well-formed `user_message` with fresh frameSeq | **PASS** | `{"type":"user_message","text":"...","frameSeq":6,"ts":"..."}` appended; meta.json seq bumped 5→6 with a timestamp identical to the message ts (force-capture at send time). Enter sends, Shift+Enter doesn't, send button works, composer clears. |
| 5 | Pause stops meta updates; resume restarts; state.json reflects; end exits | **PASS** | Pause: banner "Paused — Claude can't see your screen", amber dot, `state.json paused:true`, meta frozen for 10s+ while screen changed. Resume: captures restart, `paused:false`. Control lines `pause`/`resume`/`end` appended in exact §5.2 format. End button: `active:false` written, fade-out, process fully gone in <3s. |
| 6 | Task-Manager kill → stale state recoverable; relaunch works | **PASS** | `Stop-Process -Force` left `state.json` `active:true` with dead pid (stale-pid rule applies for scripts). Relaunch succeeded cleanly (single-instance lock released on kill). Second instance while one runs: exits code 0 immediately, original untouched. |
| 7 | Hostile markdown renders inert | **PASS** | `<script>alert(1)</script>` → escaped literal text, 0 script elements in DOM. `[x](javascript:alert(1))` → `<a>` with **no href** (dead link). `<img onerror>` → escaped text, 0 img elements. `https://` links keep href + get `target=_blank rel=noopener noreferrer` and open via `shell.openExternal` (main process re-validates the https prefix). User messages rendered via `textContent` only — `<b>test</b>` displayed literally. |
| 8 | Idle CPU ≤ ~2%, no unbounded memory growth | **PASS** | 1.28-1.33% machine-wide average (28 logical cores) with capture running every 2s. 11-minute continuous run: working set 374 → 387 → 379 MB (flat, no growth), captures still ticking at the end. |

## Deviations from the blueprint (with reasons)

1. **No capture on send while paused.** §5.2 says force-capture before appending a `user_message`; §6.2 says "While paused: no captures at all"; §6.4 says paused messages deliver but "Claude just has no fresh frames". The rules conflict when the user sends while paused. I followed §6.2/§6.4 (privacy wins — the user paused precisely because something sensitive is on screen): no capture, the message carries the seq of the last frame saved before the pause.
2. **Own-window masking in change detection** (addition). The content-protected sidebar rectangle is excluded from captures, and DWM's reconstruction of "what's behind it" flickers between black and real content every time the sidebar repaints (the pulsing status dot repaints constantly). Measured: ~6.8% "change" nearly every 2s tick, which defeats the §6.2 gating entirely and would burn tokens via spurious `screen_changed` wakes. Fix: the grid cells covered by the window's own bounds (+1 cell pad) are copied from the previous frame before diffing, so the sidebar's rectangle never counts as screen change. The saved PNG still shows the excluded rect as-is.
3. **Debounced + self-healing positioning** (addition to §6.1's "recompute on display-metrics-changed"). Observed on this machine: when any app goes fullscreen, the taskbar hide/show emits `display-metrics-changed` with **transiently bogus workArea values** (e.g. 2538×1080 on a 2560×1440 display), and Windows itself sometimes shoves always-on-top windows during the transition. Naive recompute-on-event stranded the window mid-screen. Now: the event is debounced 750ms, and a 5s timer re-anchors if the window is off-target. A genuine user header-drag (detected by the cursor riding in the header band during the move) disables the self-heal permanently for the session; a display-metrics change re-enables re-anchoring (per §6.1 the recompute wins).
4. **Collapse anchor after a user drag**: if the user dragged the panel somewhere, collapsing anchors the pill to the panel's current bottom-right corner rather than snapping back to the screen corner (§6.4's "same bottom-right anchor" holds in the default undragged case). Reason: silently teleporting a deliberately-moved window reads as a bug.
5. **`marked` v18 has no `sanitize` option** (removed upstream). "HTML disabled" (§6.5) is implemented as a custom renderer that escapes every raw-HTML token to text, plus the required DOM-walk allowlist in the renderer as the second layer. Headings h1–h6 (spec says h1–h4) are all unwrapped to `<strong>`.
6. **`SCREENVIEW_ALLOW_CAPTURE` QA escape hatch** (addition) — see env vars above. Without it the mandated visual self-check is impossible (content protection blinds the QA screenshots too).
7. **"Capture failed" notice is edge-triggered** — posted once per failure streak instead of §6.2's implied every-tick behavior, so a locked screen doesn't spam a system line every 2 s. Every failure is still logged to `app.log`.
8. **`frameSeq` continues from an existing `meta.json`** on startup (instead of restarting at 1), so a crash + relaunch without `start.ps1`'s cursor reset can never emit seq numbers below a reader's cursor.
9. **`window.screenview.renderMarkdown`** is exposed on the preload bridge alongside `on`/`send` — §3 requires `marked` renderer-side, and with `contextIsolation:true`/no bundler the preload bridge is the only place it can live. It is a pure text→HTML function; the DOM-walk sanitizer still runs on its output.

## Known weak spots

- **Positioning during fullscreen transitions:** for up to ~5s after another app enters/leaves fullscreen the sidebar can sit displaced before self-heal re-anchors it. Rare; benign.
- **Real-input coverage:** most interaction tests were CDP-synthesized (DOM clicks/events). Real mouse was used for: header drag, wheel scrolling, pause-button click, hover timestamps. Real *keyboard* typing into the composer was not exercised — worth 30s of Worker C's time.
- **Endurance horizon:** memory checked flat over an 11-min continuous run. The 10-min §6.7-8 bar is met; multi-hour behavior unverified.
- **No off-screen clamping** if the user drags the window mostly off-screen (recoverable by relaunch or a display-metrics event).
- **`ended` UI state** (composer disabled + "Session ended" placeholder) is only observable for ~600ms before the process exits; verified by code review + the demo's system-line rendering, not by screenshot.
- **DPI:** this machine runs 100% scaling; §14's "crisp at 150%" is untested here (inline SVG glyphs should scale cleanly).
- **app.log capping** is crude: when >1MB the file is halved (may cut mid-line). Bounded, though.
- Two rapid sends can interleave force-captures (the in-flight guard is bypassed for forced grabs); writes are atomic so worst case is an extra seq bump.

## What Worker C should look at first

1. **The §13-4 money test** — a real conversational round-trip through `wait.ps1`/`say.ps1` (my tests hand-fed the JSONL files; the scripts never touched this app).
2. **Real keyboard input** in the composer (typing, Enter, Shift+Enter, 2000-char cap with the counter past 1800 — counter verified via synthetic input).
3. **`state.json` handshake with `start.ps1`/`stop.ps1`** — startup writes `active:true` immediately after window creation; check start.ps1's 15s poll sees it (it appears in <6s here).
4. **Heartbeat suppression end-to-end**: heartbeat frames carry `changedPct` < 3 in meta.json (recorded 0 when static) — confirm wait.ps1 actually suppresses them so timeout iterations stay token-free.
5. **Frame privacy check on the real session dir** (`%USERPROFILE%\.claude\screenview\session\frames\`) — all my runs used SCREENVIEW_ROOT pointing at a scratch dir; the production path is untouched/clean.
6. If the sidebar must survive *other topmost* windows (OBS overlays etc.), that's a Windows z-order limitation to document in the README, not code.

## How this was tested (for reproducibility)

- Launch: `npm start` / `npm run demo` (or `node_modules\.bin\electron.cmd . [--demo] [--remote-debugging-port=9223]`) with `SCREENVIEW_ROOT` pointing at a scratch dir.
- Visual checks: PowerShell `System.Drawing`/`CopyFromScreen` full-screen PNGs (with `SCREENVIEW_ALLOW_CAPTURE=1`), cropped and inspected; §9 colors pixel-sampled from screenshots (`#1F1E1D` panel, `#2B2A28` bubbles, `#191817` code bg, terracotta dot/accents — exact matches).
- Interaction: CDP `Runtime.evaluate` against the renderer, plus real mouse events via `user32` for drag/scroll/click. To drive the UI the same way: launch with `--remote-debugging-port=9223`, then from Node (v24 has fetch + WebSocket built in):

  ```js
  const page = (await (await fetch('http://127.0.0.1:9223/json')).json()).find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
    params: { expression: "document.getElementById('btn-pause').click()", returnByValue: true } }));
  ws.onmessage = e => console.log(e.data);
  ```
- Static-screen tests used a plain static cover window sized to the work area. (A truly fullscreen borderless cover triggers Windows fullscreen optimization, which makes desktopCapturer alternate real/black frames — that's an artifact of the synthetic test, not normal desktop usage.)
