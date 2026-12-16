# ProjectMap: Get Started

ProjectMap reads your code once, with tree-sitter, and keeps a local map of it: every function, class and file, and which ones call or import which. It lives in a `.projectmap/` folder inside each project. Your AI agent (Claude Code, Cursor, Codex and others) asks that map questions through one tool, `projectmap_explore`, instead of opening file after file. You can ask it the same questions from a terminal.

Nothing here needs an account, and indexing sends no code anywhere. The one optional command that does send file text to a model is `summarize`, and it is off until you turn it on.

- [1. Install](#1-install)
- [2. Your first five minutes](#2-your-first-five-minutes)
- [3. Use it from Claude Code](#3-use-it-from-claude-code)
- [4. Every command](#4-every-command)
- [5. Settings](#5-settings)
- [6. Update, move and remove](#6-update-move-and-remove)
- [7. When something goes wrong](#7-when-something-goes-wrong)

---

## 1. Install

ProjectMap is not on npm and has no installer download yet. You install it from this repository. You need **Git** and **Node 22.12 or newer**.

### The command line tool

```bash
git clone https://github.com/dwaipayan-g-6158/projectmap.git
cd projectmap
npm ci
npm run build
npm link
```

`npm link` puts `projectmap` on your PATH. Open a **new terminal** and check it:

```bash
projectmap --version
```

The repository is private, so Git uses your own sign-in. If the clone is refused, run `gh auth login` and then `gh auth setup-git` once.

### Optional: build the fast parser

ProjectMap parses with a native Rust kernel when one is present and falls back to a slower built-in parser when it is not. The map is the same either way; only indexing speed differs. A fresh clone has no kernel, because the compiled file is not stored in Git. On a large project it is worth building. Install Rust from [rustup.rs](https://rustup.rs) (on Windows it also asks for the Visual Studio C++ build tools), then run this in the repository folder (in Git Bash on Windows):

```bash
bash scripts/build-kernel.sh
```

It takes about 4 minutes and writes `projectmap-kernel.node` under `projectmap-kernel/prebuilds/`. Run it again after a `git pull` that changes the `projectmap-kernel/` folder. If indexing stays slow, set `PROJECTMAP_KERNEL_DEBUG=1` to see why a kernel did not load.

### As a Claude Code plugin

The plugin connects Claude Code to ProjectMap and adds the slash commands in [section 3](#3-use-it-from-claude-code). It does not contain the program itself, so do the command line install above first. In Claude Code:

```
/plugin marketplace add dwaipayan-g-6158/projectmap
/plugin install projectmap@projectmap
/reload-plugins
```

Or from a terminal:

```bash
claude plugin marketplace add dwaipayan-g-6158/projectmap
claude plugin install projectmap@projectmap
```

### Other agents (Cursor, Codex, Gemini and the rest)

```bash
projectmap install
```

It finds the agents on your machine and adds the ProjectMap server to each one's settings. It does **not** index any project. Use the plugin **or** `projectmap install` for Claude Code, not both. Supported agents: Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity IDE, Kiro, GitHub Copilot (VS Code, Copilot CLI, JetBrains), IBM Bob, Factory Droid, Windsurf, Qwen Code, DeepSeek Harness, Grok Build, Kimi Code, Qoder CLI and Pi.

---

## 2. Your first five minutes

```bash
cd your-project
projectmap init            # builds the map and creates .projectmap/
projectmap status          # files, symbols, links, and whether it is up to date
projectmap explore "how does login reach the database"
```

After `init` you never have to re-run anything. While an agent is connected, ProjectMap watches the project and updates the map on every file change. Run `projectmap sync` yourself only when no agent is running, for example after a `git pull`.

A good question names the things you care about, because `explore` finds the call path **between the names you give it**:

```bash
projectmap explore "UserService.create validateUser saveUser"   # the path between three symbols
projectmap explore "architecture overview"                      # layout, entry points, circular imports
projectmap explore src/auth/session.ts                          # a file, line-numbered
```

---

## 3. Use it from Claude Code

### What the plugin gives you

| You type | What happens |
| --- | --- |
| `/projectmap:init` | Builds the map for the current project. |
| `/projectmap:status` | Shows how big the map is and whether it is current. |
| `/projectmap:sync` | Updates the map with what changed. |
| `/projectmap:index` | Rebuilds the map from scratch. |
| `/projectmap:explore <question>` | Answers from the map: source, call paths, dependents. |
| `/projectmap:callers <symbol>` | Lists what calls a symbol. |
| `/projectmap:impact <symbol>` | Shows what is affected if a symbol changes. |
| `/projectmap:summarize` | Free preview of what the optional AI summaries would cost. It never runs the real thing. |

They run in the folder Claude Code was started in. Only you can run them: Claude does not trigger them on its own.

Claude itself uses the `projectmap_explore` tool. You do not have to ask for it: when a question is about how code fits together, it calls the tool and gets the source back in one answer, without reading file after file. Ask in plain words, or name the functions you care about.

### What `/reload-plugins` does

`/reload-plugins` is a Claude Code command, not a ProjectMap one. It re-reads every installed plugin without restarting Claude Code, so a plugin you just installed or updated shows up straight away. Its answer lists what is now loaded: plugins, skills (each slash command is a skill), agents, hooks and MCP servers. Run it after `claude plugin install` or `claude plugin update`.

### Update the plugin

```bash
claude plugin marketplace update projectmap
claude plugin update projectmap@projectmap
```

Then run `/reload-plugins`. The plugin follows the repository's latest commit, so it has no version number to bump.

---

## 4. Every command

Most commands take `-p, --path <path>` to point at a project other than the current folder, and `-j, --json` for machine-readable output. Run `projectmap <command> --help` for the full list.

### Build and keep the map

| Command | What it does |
| --- | --- |
| `projectmap init [path]` | Creates `.projectmap/` and builds the map. `-y` takes every default without asking. `--local-only` also keeps `.projectmap/` out of Git completely. |
| `projectmap index [path]` | Rebuilds the whole map from scratch. Use it after a ProjectMap upgrade, or when the map looks wrong. `-q` for less output. |
| `projectmap sync [path]` | Updates the map with what changed since the last run. `-q` is for Git hooks. |
| `projectmap status [path]` | Shows the map's size, languages, and whether it is current. `--strict` exits 1 unless the map is finished and up to date, so it works in CI. |
| `projectmap uninit [path]` | Deletes this project's `.projectmap/`. `-f` skips the question. |
| `projectmap unlock [path]` | Removes a stale lock file that blocks indexing (see [section 7](#7-when-something-goes-wrong)). |

### Ask questions

| Command | What it does |
| --- | --- |
| `projectmap explore <query...>` | The main one, and the same answer the agent gets. Returns the relevant source, the call path and what depends on it. `--max-files <n>` limits how many files it shows. |
| `projectmap query <search>` | Finds symbols by name. `-k function` filters by kind, `-l 20` sets how many. |
| `projectmap node [name]` | One symbol's full source with its callers and callees. `-f <file>` reads a whole file with line numbers, or picks between two symbols of the same name. `--offset` and `--limit` choose lines, and `--symbols-only` shows just the outline. |
| `projectmap context <task...>` | Builds a block of relevant symbols and code for a task, as markdown or `-f json`. `--no-code` leaves the code out. |
| `projectmap files` | Shows the project's file tree from the map. `--filter <dir>`, `--pattern <glob>`, `--tests` or `--no-tests`, `--format tree\|flat\|grouped\|package`, `--max-depth <n>`. |

### Follow the links between symbols

| Command | What it does |
| --- | --- |
| `projectmap callers <symbol>` | Who calls it. |
| `projectmap callees <symbol>` | What it calls. |
| `projectmap impact <symbol>` | What is affected if you change it. `-d 3` looks further out (default 2). |
| `projectmap implementations <symbol>` | The classes that implement an interface or trait, or extend a class. `-d` goes deeper than direct ones. |
| `projectmap affected [files...]` | Which test files a set of changed files can break. `--stdin` reads the file list, `-d` sets the depth (default 5), `-q` prints paths only, `--cross-tier` also follows a client's HTTP call to its server route, a queue job to its consumer, and an event to its handler. |
| `projectmap cycles [path]` | Lists circular imports between files. It exits 1 when it finds any, so it works in CI. |

`callers`, `callees`, `impact` and `implementations` also take `-f <path>` to pick between two symbols with the same name. `callers` and `callees` also take `-l` to cap the results.

A typical use of `affected` before a commit:

```bash
AFFECTED=$(git diff --name-only HEAD | projectmap affected --stdin --quiet)
[ -n "$AFFECTED" ] && npx vitest run $AFFECTED
```

### Optional AI summaries

| Command | What it does |
| --- | --- |
| `projectmap summarize [path]` | Writes a short description of each file and folder, which `explore` shows for broad questions. **It sends file text to a model and spends money**, so the real run only works when `PROJECTMAP_SUMMARIES=1` is set and you are signed in to Anthropic (`ant auth login`, or an `ANTHROPIC_API_KEY`). It asks before sending, unless you add `-y`. |
| `projectmap summarize --dry-run` | The free preview. It prints what would be sent and the estimated cost, and sends nothing. It works without `PROJECTMAP_SUMMARIES=1`. |

Other options: `--via claude-code` uses your Claude plan instead of an API key, `--model <id>` picks the model, and `--force` summarizes everything again. Files that look like secrets, generated files and oversized files are never sent. Summaries are stored in `.projectmap/summaries.db`, and a summary only shows while its file is unchanged.

### Agents, background servers and the program itself

| Command | What it does |
| --- | --- |
| `projectmap install` | Adds the ProjectMap server to your agents. `-t cursor,codex` picks agents (ids: `claude`, `cursor`, `codex`, `opencode`, `hermes`, `gemini`, `antigravity`, `kiro`, `copilot-vscode`, `copilot-cli`, `copilot-jetbrains`, `bob`, `droid`, `windsurf`, `qwen`, `dsh`, `grok`, `kimi`, `qoder`, `pi`), `-l global\|local` picks where, `-y` asks nothing, `-i` also runs `init` here, `--print-config <id>` only prints the settings for one agent. |
| `projectmap uninstall` | Removes it from your agents. `--keep-cli` leaves the program installed. Your `.projectmap/` folders are not touched. |
| `projectmap daemon` | Lists the background servers that are running, so you can stop one. |
| `projectmap telemetry [status\|on\|off]` | Shows or changes usage statistics. A source checkout like this one sends nothing. |
| `projectmap upgrade` | Updates from the latest GitHub release. **ProjectMap publishes no releases yet**, so see [section 6](#6-update-move-and-remove) instead. |
| `projectmap version` | Prints the version. `-V` does the same. |
| `projectmap serve --mcp` | Runs the MCP server for an agent. You do not run this yourself: the agent starts it. `--no-watch` turns off live updates. |

Two global options work on every command: `--no-color` and `--color`.

There is also a browser viewer, `projectmap ui`, that shows the project as a graph. It is not released yet and stays hidden unless you set `PROJECTMAP_UI=1`. Treat it as a preview.

---

## 5. Settings

ProjectMap needs no configuration. These are the optional ones.

### `projectmap.json`

An optional file at the project root. Commit it to share it with your team. After changing `exclude`, `include` or `extensions`, run `projectmap index`.

| Key | What it does |
| --- | --- |
| `exclude` | Folders and files to leave out of the map, as `.gitignore`-style patterns: `["static/", "**/vendor/**"]`. Needed for something you have committed, because `.gitignore` cannot drop that. |
| `include` | The opposite: source your `.gitignore` hides that you want mapped. An `exclude` still wins. |
| `deprioritize` | Folders that stay in the map but stop outranking your real code in results: `["scripts/"]`. |
| `extensions` | Maps a custom file extension to a supported language: `{".tpl": "php"}`. |
| `webRoot` | For PHP, the folder the web server serves, such as `"public"`. Only needed when ProjectMap cannot work it out. |
| `summaries.exclude` | Files that stay in the map but are never sent for an AI summary, which also keeps them out of the bill. |

By default the map skips dependency and build folders (`node_modules`, `dist`, `target`, `.venv` and the like), everything in `.gitignore`, and files over 4 MB.

### Environment variables

| Variable | What it does |
| --- | --- |
| `PROJECTMAP_SUMMARIES=1` | Allows the real `projectmap summarize` run. Without it that run refuses; `--dry-run` works either way. |
| `PROJECTMAP_SUMMARIES_MODEL` | The model `summarize` uses, instead of its default. |
| `PROJECTMAP_EXPLORE_MAX_CHARS` | Caps how long an `explore` answer is built to be (never below 6,000 characters). Useful if your agent pays for every character of context. |
| `PROJECTMAP_TELEMETRY=0` or `DO_NOT_TRACK=1` | Turns usage statistics off. |
| `PROJECTMAP_KERNEL=0` | Turns the native parser off, so indexing uses the built-in one. |
| `PROJECTMAP_KERNEL_DEBUG=1` | Prints why the native parser did not load. |
| `PROJECTMAP_UI=1` | Shows the unreleased `ui` viewer command. |

How to set one:

| Shell | Command |
| --- | --- |
| PowerShell | `$env:PROJECTMAP_SUMMARIES=1` |
| cmd | `set PROJECTMAP_SUMMARIES=1` |
| bash, zsh | `export PROJECTMAP_SUMMARIES=1` |

These last for that terminal window. To keep one, add it to your shell profile, or on Windows use `setx`.

### What is stored where

| Path | What it holds |
| --- | --- |
| `<project>/.projectmap/projectmap.db` | The map. Rebuilt by `projectmap index`. |
| `<project>/.projectmap/summaries.db` | Paid AI summaries. Kept separate so a rebuild does not delete them. |
| `<project>/projectmap.json` | Your optional settings. |
| `~/.projectmap/` | Per-user settings, such as the telemetry choice. |

---

## 6. Update, move and remove

**Update from source** (`projectmap upgrade` cannot, because there is no release to fetch):

```bash
cd projectmap
git pull
npm ci
npm run build
```

`npm link` keeps pointing at that folder, so nothing else changes. After an update, `projectmap status` tells you when a project's map was built by an older version. Run `projectmap index` there.

**Remove it**, in this order, because `projectmap uninstall` removes the `projectmap` command that `uninit` needs:

```bash
projectmap uninit           # in each project, to delete its .projectmap/
claude plugin uninstall projectmap@projectmap
projectmap uninstall        # from your agents, and the command itself (--keep-cli leaves the command)
```

---

## 7. When something goes wrong

| What you see | What to do |
| --- | --- |
| `projectmap: command not found` | Open a new terminal. If it persists, run `npm link` again from the repository folder. |
| `/projectmap:...` does not appear | Run `/reload-plugins`, then check `claude plugin list`. |
| A slash command says `projectmap` is not found | The plugin only connects Claude Code. Install the command line tool ([section 1](#1-install)). |
| The agent never uses ProjectMap | The project has no map. Run `projectmap init` there, then restart the agent. |
| "Not indexed" or an empty answer | Same: `projectmap init` in that project, or `/projectmap:init`. |
| Indexing says it is locked | Another run is active. If none is, `projectmap unlock`. |
| Results look out of date | `projectmap sync`. If still wrong, `projectmap index`. |
| Indexing is slow | Check that big build folders are ignored: add them to `.gitignore` or to `exclude`. Then build the fast parser ([section 1](#1-install)). |
| Windows and WSL on one checkout | Do not share one `.projectmap/` between them. Index separately in each. |

Still stuck? `projectmap status --json` and `projectmap --version` are what to include in a bug report.

---

*More detail lives in the [README](README.md) (supported languages, frameworks, how it works), [CHANGELOG.md](CHANGELOG.md) and [TELEMETRY.md](TELEMETRY.md).*
