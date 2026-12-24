> **History.** This describes version 1 (July 2026). Version 2 replaced the scripts, the files in `session\` and the way Claude waits. See the [README](../../README.md).

# HANDOFF-B — Worker B (bridge scripts, skills, installer, README skeleton)

Date: 2026-07-12 · All verification was done by **executing the real scripts**
(Windows PowerShell 5.1) against hand-crafted session directories in a scratch
area — no desk-checking, no dependency on Worker A's app existing.

## Files delivered

| File | Status |
|---|---|
| `src\scripts\start.ps1` | done, tested |
| `src\scripts\stop.ps1` | done, tested |
| `src\scripts\wait.ps1` | done, tested |
| `src\scripts\say.ps1` | done, tested |
| `src\scripts\status.ps1` | done, tested |
| `src\scripts\demo-feed.ps1` | done, tested |
| `src\skills\screenviewON\SKILL.md` | done (uppercase names KEPT — see below) |
| `src\skills\screenviewOFF\SKILL.md` | done |
| `install.ps1` | done, dry-run tested against a scratch root |
| `uninstall.ps1` | done, dry-run tested (incl. stop-running-app path) |
| `README.md` | skeleton for Worker C to finalize (§14 comments inline) |

All six scripts pass an AST parse check with zero errors, use only PS 5.1
syntax (no `&&`/`||`, no `?:`, `??`, `?.`), and write all JSON/JSONL as
**UTF-8 without BOM** via `[System.IO.File]::WriteAllText/AppendAllText`
with `UTF8Encoding($false)`. Every JSON state file is written atomically
(temp file + `Move-Item`). Every script prints exactly one JSON object as
its last stdout line and exits 0/1 per §7.

## §7.7 acceptance criteria — pass/fail evidence

### 7.7-1 `wait.ps1` five wake cases, cursor advancement, no replay — PASS

Hand-written session dirs (fake `state.json` pointing at a real live helper
process for "alive", pid 999999 for "stale"). Observed outputs (real runs):

- **stopped** (no state.json, 229 ms): `{"events":[],"ok":true,"paused":false,"framePath":"...\\frames\\latest.png","reason":"stopped","frameSeq":0}`
- **stopped** (stale pid, state says active:true, 224 ms) — same shape. Stale-pid rule works; detection well under the 3 s budget of §13.8.
- **timeout** (`-TimeoutSec 1`, 1282 ms): `{"events":[],"ok":true,...,"reason":"timeout","frameSeq":0}`
- **screen_changed** (meta seq 0→1, changedPct 7.3): `{"events":[],...,"reason":"screen_changed","frameSeq":1}`
- **heartbeat suppression** (seq 0→1, changedPct 1.2): does NOT wake; falls through to `timeout`, and the cursor's `frameSeq` silently advances to 1 so the heartbeat is never re-examined.
- **paused suppression** (paused:true, changedPct 50): does NOT wake → `timeout` with `"paused":true`.
- **user_message**: `{"events":[{"frameSeq":0,"ts":"...","type":"user_message","text":"hello there"}],...,"reason":"user_message"}`
- **control end**: `{"events":[{"ts":"...","type":"control","action":"end"}],...,"reason":"control"}`
- **cursor / no replay**: after consuming a user_message, `.cursor.json` = `{"frameSeq":5,"toClaudeBytes":84}`; an immediate second `wait.ps1` returns `timeout` with zero events.
- **multi-event batch**: two messages appended before the call → both returned in order in `events[]`.
- **partial-line robustness** (extra, beyond spec): a half-written trailing line (no `\n`) is NOT consumed — the cursor advances only past the last complete line (byte-exact, verified 69==69), and once the app finishes the line the next call reports it whole.

### 7.7-2 `say.ps1` hostile strings — PASS

Input file containing `"` , `\`, emoji (🎉🚀), a literal newline, a tab,
single quotes, and a Windows path produced exactly one JSONL line:

```json
{"ts":"2026-07-11T20:33:43.803Z","type":"chat","text":"Quote: \" backslash: \\ emoji: 🎉🚀 newline follows\nsecond line\ttab and 'single' quotes and a path C:\\Users\\test\\file.txt"}
```

`ConvertFrom-Json` round-trips it and the decoded text is **character-exact**
equal (`-ceq`) to the original. File has no BOM (first bytes `7B 22 74`).
`claude_status.json` was set to `idle` by the same call. Note: PS 5.1's
`ConvertTo-Json` escapes `'` as `'` — valid JSON, renders fine.

### 7.7-3 `-Root` redirection, no temp files, valid JSON success+failure — PASS

Every test above ran with `-Root` pointing at a scratch dir (also verified a
root containing spaces). Zero `*.tmp*` files remain after runs. Failure
outputs are single-line JSON with exit 1, e.g.
`{"error":"Invalid -Status 'bogus'. Must be one of: thinking, idle.","ok":false}`
and `{"error":"File not found: C:\\does\\not\\exist.txt","ok":false}`.

### 7.7-4 `start.ps1`/`stop.ps1` edge cases — PASS

- **already running** (live pid): `{"alreadyRunning":true,"ok":true,"pid":3528}`, exit 0, does not relaunch.
- **not installed**: `{"error":"ScreenView app is not installed (missing ...electron.exe). Run install.ps1 first.","ok":false}`, exit 1.
- **stale state.json** (dead pid): `start.ps1` treats it as not running and proceeds to a fresh launch; `stop.ps1` reports `{"ok":true,"wasRunning":false}` and still wipes frames.
- **stop with live process**: `{"ok":true,"wasRunning":true}` — appends the `"Session ended."` system line, waits 300 ms, `Stop-Process` (polite, then `-Force` after 200 ms if needed), frames dir emptied, both `.jsonl` transcripts kept.
- Note: `start.ps1`'s "launch succeeded" path (poll to 15 s for active state) could not be exercised end-to-end without the real Electron app — the timeout/kill failure path and the alreadyRunning path were exercised for real. Worker C covers the live path in §13.2.

## Installer / uninstaller

Dry-run tested by copying `install.ps1`/`uninstall.ps1` + real `src\scripts`
+ real `src\skills` + a **minimal fake `src\app`** (bare package.json) into a
scratch repo and running with `-Root`/`-SkillsDir` overrides (params exist
only for this; real installs use the defaults):

- Happy path: exact §4 layout produced (`app\`, `scripts\`, `VERSION.txt`, both skill dirs), **skills dir created when missing** (it does not exist on this machine), npm ran for real, exit 0, summary + restart reminder printed.
- Idempotent: second run exits 0, same layout.
- **Rollback**: corrupt package.json → npm fails → both copied dirs (`app`, `scripts`) removed, loud error with fix hint, exit 1. Nothing half-installed.
- `uninstall.ps1`: with a fake "running app" (live pid in state.json) it stops the process, removes the install root and both skill dirs; second run exits 0 with "nothing to remove".
- **CAVEAT for Worker C: a live install with the real Electron app has NOT been run.** `npm install` of real electron + marked, and `start.ps1`'s success path, are yours (§13.1–13.2). The dry-run used Node v24.15.0 / npm 11.12.1 on this machine.

## Skill naming (§8 fallback question)

**Uppercase directory names were KEPT**: `screenviewON` / `screenviewOFF`,
frontmatter `name:` matches each directory exactly. I could not verify
registration from inside this session — Worker C must confirm at §13.6 and,
if Claude Code rejects them, rename to `screenview-on`/`screenview-off`
(dirs + frontmatter + install/uninstall paths: the installer copies by
directory name, and `uninstall.ps1` removes `screenviewON`/`screenviewOFF`
literally — update both if you rename).

## Deviations & interpretation calls (contracts implemented as specified; these are gaps the spec left open)

1. **`wait.ps1` mixed-batch reason**: §7.3 says "control wins for `end`, otherwise report all events in order" — it doesn't say what `reason` to emit for a mixed batch with a non-end control. Implemented: if ANY control event is in the batch, `reason:"control"`; the `events[]` array always contains everything new, in order, so the skill loses nothing either way. The SKILL.md tells Claude to handle every event in `events[]` in order, so the reason label is informational.
2. **`stop.ps1` does not write `state.json`**: §5.1 says state.json is written ONLY by the app, and §7.2 relies on the app's `before-quit` hook to set `active:false`. If the app dies without writing it, the stale-pid rule still makes every reader treat it as stopped — verified in 1h/4d above.
3. **`say.ps1` strips exactly one trailing line-ending** from the message file (editors and Write tools usually add one); all interior newlines are preserved byte-for-byte. Flagging in case Worker C ever needs a message that genuinely ends with a blank line.
4. **Output field supersets**: success outputs include a few extra fields beyond the spec'd shape (`say.ps1` adds `kind`/`bytes`, `start.ps1` alreadyRunning adds `pid`, `wait.ps1` includes an empty `events:[]` for non-message reasons). Strict supersets; nothing spec'd was removed. Also note PS 5.1's `ConvertTo-Json` does not guarantee key order (`ok` is not always first) — parse, don't string-match.
5. **`wait.ps1` cursor precision (bugfix during self-review)**: the cursor's `toClaudeBytes` advances exactly past the last complete line consumed — never to "current file length" — so a message racing a `screen_changed` wakeup, or a half-written line, can never be skipped. Covered by the partial-line test above.
6. **`start.ps1` cleans `claude_status.json` too** on fresh start (§7.1 lists cursor/state/jsonl/frames; a stale `thinking` status would show a ghost typing indicator on the new session's first render).

## What Worker C should look at first

1. **Live install** (`install.ps1` with the real app), then `start.ps1`'s success path — the only §7 surface not executed for real here.
2. **Skill registration** under the uppercase names (see above).
3. The **money test** (§13.4) — the scripts' side of the round-trip is proven with fake files; the app's side and the pairing are untested by definition of the phase split.
4. `stop.ps1` assumes the app's `before-quit` writes `active:false` on `Stop-Process`. If Electron's polite close doesn't fire it, nothing breaks (stale-pid rule), but `state.json` will briefly lie — cosmetic only.
5. README troubleshooting section cites `session\app.log` — Worker A's spec (§6.2) logs there; confirm the filename matches their implementation.

## Test artifacts

Test harnesses (not part of the product, not in the repo):
`...\scratchpad\run-tests.ps1` (24 assertions) and `...\scratchpad\run-tests2.ps1`
(7 assertions) plus the partial-line regression — **32/32 passing** as of this
handoff, executed with real `powershell -NoProfile -File` child processes.
