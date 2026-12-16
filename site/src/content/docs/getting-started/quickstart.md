---
title: Get Started
description: Get up and running with ProjectMap in seconds.
---

Get up and running with ProjectMap in seconds.

## 1. Install the CLI

No Node.js required — one command grabs the right build for your OS:

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/dwaipayan-g-6158/projectmap/master/install.sh | sh

# Windows (PowerShell)
irm https://raw.githubusercontent.com/dwaipayan-g-6158/projectmap/master/install.ps1 | iex
```

Already have Node? `npm i -g @dwaipayan-g-6158/projectmap` works on any version. ProjectMap bundles its own runtime — nothing to compile, no native build, works the same everywhere. The installer puts `projectmap` on your `PATH` but doesn't change your current shell — open a new terminal before the next step.

## 2. Wire up your agent(s)

```bash
projectmap install
```

Auto-detects and configures Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity IDE, Kiro, GitHub Copilot (VS Code, Copilot CLI, JetBrains IDEs), IBM Bob, Factory Droid, Windsurf, Qwen Code, DeepSeek Harness, Grok Build, Kimi Code, Qoder CLI, and Pi — wiring the ProjectMap MCP server into each. This step connects your agents only; it does **not** index any code. (Shortcut: `npx @dwaipayan-g-6158/projectmap` downloads and runs the installer in one go.)

## 3. Initialize each project

```bash
cd your-project
projectmap init
```

`projectmap init` creates the local `.projectmap/` directory and builds the full graph in the same step — one command, done. Your agent will use ProjectMap tools automatically when a `.projectmap/` directory exists.

Next: build [Your First Graph](/projectmap/getting-started/your-first-graph/), or see the full [Installation](/projectmap/getting-started/installation/) options.
