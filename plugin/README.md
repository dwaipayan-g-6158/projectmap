# ProjectMap plugin

This plugin registers the ProjectMap MCP server with Claude Code (`projectmap serve --mcp`), so `projectmap_explore` and the other tools are available in every project.

It does not contain the engine. Install the `projectmap` command first (see the repository README, "Install from this repository"), then:

```
/plugin marketplace add dwaipayan-g-6158/projectmap
/plugin install projectmap@projectmap
```

Every command and setting is on one page: [GET-STARTED.md](../GET-STARTED.md).

## Slash commands

They run the `projectmap` CLI in the folder Claude Code was started in, and only you can run them (Claude keeps using `projectmap_explore` for questions).

| Command | Runs |
| --- | --- |
| `/projectmap:init` | `projectmap init`: build the index for a new project |
| `/projectmap:status` | `projectmap status`: files, nodes and edges in the index |
| `/projectmap:sync` | `projectmap sync`: update the index with what changed |
| `/projectmap:index` | `projectmap index`: rebuild the index from scratch |
| `/projectmap:explore <question>` | `projectmap explore`: source, call paths and dependents |
| `/projectmap:callers <symbol>` | `projectmap callers` |
| `/projectmap:impact <symbol>` | `projectmap impact` |
| `/projectmap:summarize` | `projectmap summarize --dry-run`: the free preview of what the optional AI summaries would cost. It never runs the real summarize, which sends file text to a model |

Use this plugin or `projectmap install`, not both: each registers the same MCP server, and you would run two.
