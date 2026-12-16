---
title: Get Started
description: Get up and running with ProjectMap in seconds.
---

Get up and running with ProjectMap in seconds.

## 1. Install the CLI

ProjectMap is not on npm and has no installer downloads yet, so you install it from the repository. You need **Git** and **Node 22.12 or newer**:

```bash
git clone https://github.com/dwaipayan-g-6158/projectmap.git
cd projectmap
npm ci
npm run build
npm link        # puts `projectmap` on your PATH
```

Open a **new terminal** before the next step so the `projectmap` command resolves. The repository is private, so Git uses your own sign-in: if the clone is refused, run `gh auth login` and then `gh auth setup-git` once. To update later, run `git pull`, `npm ci` and `npm run build` again.

## 2. Wire up your agent(s)

```bash
projectmap install
```

Auto-detects and configures Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity IDE, Kiro, GitHub Copilot (VS Code, Copilot CLI, JetBrains IDEs), IBM Bob, Factory Droid, Windsurf, Qwen Code, DeepSeek Harness, Grok Build, Kimi Code, Qoder CLI, and Pi — wiring the ProjectMap MCP server into each. This step connects your agents only; it does **not** index any code.

## 3. Initialize each project

```bash
cd your-project
projectmap init
```

`projectmap init` creates the local `.projectmap/` directory and builds the full graph in the same step — one command, done. Your agent will use ProjectMap tools automatically when a `.projectmap/` directory exists.

Next: build [Your First Graph](/projectmap/getting-started/your-first-graph/), or see the full [Installation](/projectmap/getting-started/installation/) options.
