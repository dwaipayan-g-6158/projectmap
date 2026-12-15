---
description: Build the ProjectMap index for the current project (first-time setup)
disable-model-invocation: true
allowed-tools: Bash(projectmap *)
model: haiku
---

Run `projectmap init` in the current project with the Bash tool. It can take a few minutes on a large project, so give the command a timeout of 600000 ms.

When it finishes, report the counts it printed (files, nodes, edges) and any warning, in a few lines. If it says an index already exists, say so and suggest `/projectmap:sync`.
