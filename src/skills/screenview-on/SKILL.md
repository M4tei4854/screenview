---
name: screenview-on
description: "Opens a small panel where Claude sees the user's screen, answers questions about it and points out mistakes. Ends with /screenview-off."
argument-hint: "[what you are working on]"
disable-model-invocation: true
context: fork
agent: screenview
allowed-tools: mcp__screenview__next, mcp__screenview__zoom
---

If you have no tool called `next`, do nothing else and answer only this: "ScreenView was installed or updated after this session started. Open a new Claude Code session and type /screenview-on there."

Otherwise, start the session now: call `next()`, and keep calling it until it says the session is over. Then finish with one short sentence saying that ScreenView is closed.

What the user said they are working on (may be empty): $ARGUMENTS
