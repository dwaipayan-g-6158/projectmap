---
description: Ask ProjectMap about this project's code: source, call paths and what depends on it
argument-hint: <question or symbol names>
disable-model-invocation: true
allowed-tools: Bash(projectmap *)
---

Answer the question using only the ProjectMap output below. Quote the relevant source with its file and line numbers, and say so if the output does not cover the question. Do not read the files again. If the output is an error, show it as it is.

Question: $ARGUMENTS

!`projectmap explore $ARGUMENTS`
