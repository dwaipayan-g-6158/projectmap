---
description: Show what is affected if a symbol changes, according to the ProjectMap index
argument-hint: <symbol>
disable-model-invocation: true
allowed-tools: Bash(projectmap *)
---

Present the ProjectMap output below: what is directly and indirectly affected by changing the symbol, grouped by file, keeping file and line numbers, and say what is most worth checking. Do not search the code again. If the output is an error, show it as it is.

Symbol: $ARGUMENTS

!`projectmap impact $ARGUMENTS`
