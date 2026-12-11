---
title: Your First Graph
description: Build an index and run your first queries against it.
---

Once ProjectMap is installed, building and exploring a graph takes a few commands.

## Index a project

```bash
cd your-project
projectmap init
```

`projectmap init` creates the `.projectmap/` directory and builds the full graph in the same step — one command, done. From there a native file watcher keeps the index in sync on every change, so you rarely need to rebuild by hand. When you do want to:

```bash
projectmap index          # full re-index
projectmap sync           # incremental update of changed files
```

## Check it worked

```bash
projectmap status
```

This reports the node/edge/file counts, the active SQLite backend, and the journal mode — a quick health check that the index is ready.

## Run a query

Reach for `projectmap explore` first — a natural-language question or a bag of symbol names returns the relevant source plus the call paths between those symbols in a single shot (the same output the `projectmap_explore` tool gives your agent):

```bash
projectmap explore "how does login work"
projectmap explore "who calls handleRequest?"
```

A question about one symbol, like the second, gets that symbol's source and every line that uses it, each with the function it sits in.

For narrower, scriptable lookups there are focused commands:

```bash
projectmap query UserService          # find symbols by name
projectmap callers handleRequest      # what calls a function
projectmap callees handleRequest      # what a function calls
projectmap impact AuthMiddleware      # what a change would affect
```

These four each accept `--json` for machine-readable output. See the full [CLI reference](/projectmap/reference/cli/).

## Hand it to your agent

With a `.projectmap/` directory present and an agent configured (see [Installation](/projectmap/getting-started/installation/)), your agent uses the [MCP tools](/projectmap/reference/mcp-server/) automatically — no extra step.
