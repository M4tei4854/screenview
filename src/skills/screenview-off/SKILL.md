---
name: screenview-off
description: Stop the ScreenView co-pilot sidebar and clean up.
---

# ScreenView OFF — stop and clean up

Run `stop.ps1` from the installed scripts location:

```
& "$env:USERPROFILE\.claude\screenview\scripts\stop.ps1"
```

It always succeeds (`{"ok":true,"wasRunning":bool}`) and always leaves the
system in the state "nothing running, no frames on disk" — even if
ScreenView wasn't running to begin with. This script is **idempotent**:
running `/screenview-off` twice (or when nothing is active) is completely
safe and does nothing harmful the second time.

Report back to the user in the main chat:
- If `wasRunning` was `true`: confirm the session ended and screenshots
  were wiped from disk (e.g. "ScreenView stopped — the sidebar is closed
  and all captured frames were deleted.").
- If `wasRunning` was `false`: say ScreenView wasn't running, so there was
  nothing to stop.

If a `/screenview-on` loop is still conceptually active in this same
conversation, you don't need to do anything special to stop it here — its
next `wait.ps1` call will see the app is gone (`reason:"stopped"`) and it
will exit on its own, per its own failure/stop handling.
