---
description: Preview what ProjectMap's optional AI summaries would cost (dry run: free, nothing is sent)
disable-model-invocation: true
allowed-tools: Bash(PROJECTMAP_SUMMARIES=1 projectmap summarize --dry-run)
model: haiku
---

Show the output below exactly as it is, in a code block. Then add this note, word for word:

> This was a dry run: ProjectMap itself sent nothing to any model and spent nothing on summaries (showing you this output used one short Haiku turn, like every slash command). The estimate above is what a real run would use. A real run sends file text to Claude Haiku and spends API money, or plan tokens with `--via claude-code`, so run it yourself in a terminal: `projectmap summarize`. It needs `PROJECTMAP_SUMMARIES=1` set first: in PowerShell `$env:PROJECTMAP_SUMMARIES=1`, in bash `export PROJECTMAP_SUMMARIES=1`.

!`PROJECTMAP_SUMMARIES=1 projectmap summarize --dry-run`
