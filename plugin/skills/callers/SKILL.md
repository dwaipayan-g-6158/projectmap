---
description: List what calls a function, method or class, according to the ProjectMap index
argument-hint: <symbol>
disable-model-invocation: true
allowed-tools: Bash(projectmap *)
---

Present the ProjectMap output below as a short list grouped by file, keeping the file and line numbers. Do not search the code again. If the output is an error, show it as it is.

Symbol: $ARGUMENTS

!`projectmap callers $ARGUMENTS`
