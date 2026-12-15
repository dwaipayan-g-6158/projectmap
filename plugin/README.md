# ProjectMap plugin

This plugin registers the ProjectMap MCP server with Claude Code (`projectmap serve --mcp`), so `projectmap_explore` and the other tools are available in every project.

It does not contain the engine. Install the `projectmap` command first (see the repository README, "Install from this repository"), then:

```
/plugin marketplace add dwaipayan-g-6158/projectmap
/plugin install projectmap@projectmap
```

Use this plugin or `projectmap install`, not both: each registers the same MCP server, and you would run two.
