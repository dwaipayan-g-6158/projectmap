---
description: Rebuild the ProjectMap index from scratch (same result as a fresh init)
disable-model-invocation: true
allowed-tools: Bash(projectmap *)
model: haiku
---

Run `projectmap index` in the current project with the Bash tool. It rebuilds the whole index and can take a few minutes on a large project, so give the command a timeout of 600000 ms.

When it finishes, report the counts it printed (files, nodes, edges) and any warning, in a few lines.
