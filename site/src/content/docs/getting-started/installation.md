---
title: Installation
description: Install ProjectMap and configure your AI coding agents.
---

## Install the CLI

ProjectMap is not on npm and has no installer downloads yet, so you install it from the repository. You need **Git** and **Node 22.12 or newer**:

```bash
git clone https://github.com/dwaipayan-g-6158/projectmap.git
cd projectmap
npm ci
npm run build
npm link        # puts `projectmap` on your PATH
```

Open a **new terminal** and check it with `projectmap --version`. The repository is private, so Git uses your own sign-in: if the clone is refused, run `gh auth login` and then `gh auth setup-git` once. To update later, run `git pull`, `npm ci` and `npm run build` again.

## 1. Run the installer

```bash
projectmap install
```

The installer will:

- Ask which agent(s) to configure — auto-detecting installed ones from **Claude Code**, **Cursor**, **Codex CLI**, **opencode**, **Hermes Agent**, **Gemini CLI**, **Antigravity IDE**, **Kiro**, **GitHub Copilot** (VS Code, Copilot CLI, JetBrains IDEs), **IBM Bob**, **Factory Droid**, **Windsurf**, **Qwen Code**, **DeepSeek Harness**, **Grok Build**, **Kimi Code**, **Qoder CLI**, and **Pi**.
- Prompt to install `projectmap` on your `PATH` (so agents can launch the MCP server).
- Ask whether configs apply to all your projects or just this one.
- Write each chosen agent's MCP server config ([Integrations](/projectmap/reference/integrations/) lists the file for each agent). Claude Code, Codex CLI, Gemini CLI, opencode, Factory Droid, Qwen Code, DeepSeek Harness, Grok Build, Kimi Code and Pi also get a small marker-fenced ProjectMap section in their instructions file (`CLAUDE.md` / `AGENTS.md` / `GEMINI.md` / `QWEN.md`, or `rules/projectmap.md` for Grok Build); the others get the MCP config only. Removed cleanly by `projectmap uninstall`.
- Set up auto-allow permissions when Claude Code or Qwen Code is one of the targets.

The installer **wires up your agents only — it does not index your code.** After it finishes, build each project's graph yourself with `projectmap init` (step 3 below).

## Non-interactive (scripting / CI)

```bash
projectmap install --yes                              # auto-detect agents, install global
projectmap install --target=cursor,claude --yes       # explicit target list
projectmap install --target=auto --location=local     # detected agents, project-local
projectmap install --print-config codex               # print snippet, no file writes
```

| Flag | Values | Default |
|---|---|---|
| `--target` | `auto`, `all`, `none`, or csv (`claude,cursor,…`) | prompt |
| `--location` | `global`, `local` | prompt |
| `--yes` | (boolean) | prompt every step |
| `--no-permissions` | (boolean) skip the auto-allow list (Claude Code, Qwen Code) | permissions on |
| `--print-config <id>` | dump snippet for one agent and exit | — |
| `--init` | (boolean) after wiring agents, also run `projectmap init` in the current folder | off |
| `--refresh` | (boolean) rewrite what earlier installs configured, for agents already set up; `projectmap upgrade` runs it for you | off |

## 2. Restart your agent

Restart your agent (Claude Code / Cursor / Codex CLI / opencode / Hermes Agent / Gemini CLI / Antigravity IDE / Kiro / VS Code, the Copilot CLI, or your JetBrains IDE for GitHub Copilot / IBM Bob / Factory Droid / Windsurf / Qwen Code / DeepSeek Harness / Grok Build / Kimi Code / Qoder CLI / Pi) for the MCP server to load.

## 3. Initialize projects

```bash
cd your-project
projectmap init
```

`projectmap init` creates the local `.projectmap/` directory and builds the full graph in the same step — one command. A single global `projectmap install` covers every project; you run `projectmap init` once per project.

## Supported platforms

ProjectMap runs on Windows, macOS and Linux. For now you install it from source (see [Install the CLI](#install-the-cli)); there are no prebuilt bundles yet.

## Uninstall

Changed your mind? One command removes ProjectMap from every agent it configured **and** the CLI itself: every install it finds (standalone bundle, npm global package, launcher link), shown to you before anything is deleted. Pass `--keep-cli` to remove only the agent configurations:

```bash
projectmap uninstall
```

This reverses the installer — stripping ProjectMap's MCP server config, instructions, and permissions from each configured agent. Your project indexes (`.projectmap/`) are left untouched; remove those per-project with `projectmap uninit`. Use `--target` to remove from specific agents, or `--yes` to run non-interactively.
