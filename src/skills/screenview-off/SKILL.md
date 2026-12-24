---
name: screenview-off
description: "Closes the ScreenView panel. Use when the user asks to stop, close or turn off ScreenView."
allowed-tools: Bash(node "{{BRIDGE}}" --stop), PowerShell(node "{{BRIDGE}}" --stop)
---

Run this command and tell the user, in one short sentence, what it printed:

```
node "{{BRIDGE}}" --stop
```
