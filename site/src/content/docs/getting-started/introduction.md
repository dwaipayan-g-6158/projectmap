---
title: Introduction
description: What ProjectMap is, and why it makes AI coding agents faster and more precise.
---

ProjectMap is a **local-first code-intelligence tool**. It parses your codebase with [tree-sitter](https://tree-sitter.github.io/), stores every symbol, edge, and file in a local SQLite database, and exposes the result as a queryable **knowledge graph** — over the [Model Context Protocol (MCP)](/projectmap/reference/mcp-server/), a CLI, and a TypeScript library.

It exists to make AI coding agents — Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity IDE, Kiro, GitHub Copilot, IBM Bob, Factory Droid, Windsurf, Qwen Code, DeepSeek Harness, Grok Build, Kimi Code, Qoder CLI, and Pi — **answer structural questions without scanning files**. Instead of fanning out across `grep`, `glob`, and `Read` to reconstruct how code fits together, an agent queries a pre-built index and gets the answer in a handful of calls.

## Why it matters

When an agent explores a codebase, it spends most of its budget on *discovery* — finding the right files before it can read them. ProjectMap removes that step: it hands the agent the exact code it needs in one call, so symbol relationships, call graphs, and structure don't have to be rebuilt file by file.

The universal win is **surgical context and speed** — fewer tool calls, faster answers, on every codebase.

Token and dollar savings are real too, but they're the **scale-dependent bonus** that shows up on large, tangled codebases run at volume — small and noisy on a modest repo, material only once the codebase (and the team) gets big.

## What's in the graph

- **Symbols** — functions, classes, methods, types, routes, components, and more.
- **Edges** — calls, imports, inheritance, references, and framework-specific relationships.
- **Files** — structure plus full-text search (FTS5).

Extraction is **deterministic** — derived from the AST, never LLM-summarized.

## Local-first

The graph is a SQLite database in `.projectmap/`. Indexing and queries send nothing anywhere and need no account or API key. The one command that sends file text to a model is the optional `projectmap summarize`: it is off until you set `PROJECTMAP_SUMMARIES=1`, and `projectmap summarize --dry-run` shows what would be sent first. The MCP server never uses a sensitive folder such as `~/.ssh` as a project, however the path reaches it ([Sensitive folders](/projectmap/reference/mcp-server/#sensitive-folders)).

Ready to try it? Head to the [Quickstart](/projectmap/getting-started/quickstart/).
