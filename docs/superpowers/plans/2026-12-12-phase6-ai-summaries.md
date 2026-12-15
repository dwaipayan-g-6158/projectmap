# Phase 6: Optional AI-written summaries — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An opt-in `projectmap summarize` command has Claude Haiku write a one-paragraph "what this is for" summary of each file and directory. explore shows them, clearly labelled, in its Project structure and Docs blocks only.

**Architecture:** A new `src/summaries/` module. Summaries go in their own SQLite file, `.projectmap/summaries.db`, never in `projectmap.db`. A full `projectmap index` deletes and recreates `projectmap.db` (`src/db/index.ts:1057`), so summaries stored there would be paid for again on every rebuild. One fail-closed function decides what text may leave the machine. The model is called only from the `summarize` command, never from index, sync, the watcher, the daemon or MCP. explore reads the summaries file read-only. When the file is missing or empty, explore's answers are byte-identical to today's.

**Tech Stack:** TypeScript, `node:sqlite` through `src/db/sqlite-adapter.ts`, and `@anthropic-ai/sdk` (new dependency, imported lazily) with model `claude-haiku-5-5`. Tests use vitest with an injected fake client and make no network calls.

**Spec:** `docs/plans/2026-12-11-whole-project-understanding.md`, section "Phase 6".

## Decisions for the owner (approve or change before Task 1)

1. **Not sent: SQL, CSV, TSV and HTTP files (Phase 5's `other` kind).** Seed data and request files hold passwords and tokens (the `db/seed.sql` ruling). Showing them locally was accepted; uploading them is a different risk. They still feed their directory's summary by name only.
2. **Directory summaries are built from file summaries only.** No file text is sent for a directory. It costs one small call per directory.
3. **A model change does not redo summaries; `--force` does.** A summary is regenerated only when its source hash changes. The model that wrote each summary is stored.
4. **A file whose text looks like it holds a secret is skipped**, even when it is code: a private-key block, an `sk-ant-`/`ghp_`/`xox?-`/`AKIA` token, or `password|secret|token|api_key` assigned a quoted literal of 8+ characters. Skipped files are counted and listed by `--dry-run`.

## Global Constraints

- Model: `claude-haiku-5-5` exactly (no date suffix), overridable with `--model` or `PROJECTMAP_SUMMARIES_MODEL`.
- Off unless `PROJECTMAP_SUMMARIES=1`. Credentials resolve the SDK's way: `ANTHROPIC_API_KEY` or an `ant auth login` profile. Never print or store a key.
- The first paid run asks for confirmation on a TTY. A non-TTY run without `--yes` refuses, with a success exit and a message.
- `--dry-run` makes no network call. Its cost estimate is local, chars/4 labelled "est.". The SDK's `countTokens` is a network call that uploads content, so it is not used.
- Request: `max_tokens: 1024` (thinking counts toward it), `output_config: { effort: 'low' }`, no `thinking` field, no sampling parameters, no prefill.
  - Read text blocks by `type`. Store a summary only when `stop_reason === 'end_turn'` and the text is non-empty.
  - A `refusal` or `max_tokens` stop is counted and stored as nothing. Haiku 5.5 has no server-side fallback.
- A file over 200,000 bytes is skipped, not truncated, so every prompt stays under the 100K-token price tier.
- Summary text is untrusted model output: collapse it to one plain paragraph, strip backticks and markdown markers, and cap it at 400 characters.
- Label: `Summary (AI-generated, may be wrong):`.
- Summaries never appear in an anchored code query's answer, or in any block other than Project structure and Docs.
- `src/index.ts` stays light: nothing it loads imports `src/summaries/summarize.ts` or the SDK. `lazy-engine.test.ts` stays green.
- File reads go through `readContainedText` (#527). Config is never sent as text, only the stored key paths (#383).
- Repo rules: no `npm publish`, `git push` or `git tag`, and no version bump. Run the full suite on every explore change, and run `npm run gate` at the end. Responses stay success-shaped, with no `isError`.

## Review Focus

1. **A file under a secret-shaped name reaching the upload set** through the code path: code files never pass through `classifyDocFile`. Expect: `isSecretPath` is applied to every candidate. Test in Task 2.
2. **A stale summary shown after its file changed.** Expect: it is hidden until re-summarized. Tests in Tasks 1 and 6.
3. **The structure section cached across a summarize run.** Expect: the cache key includes the summaries file's version, so new summaries appear without a re-index. Test in Task 6.
4. **Model output carrying markdown or instructions that break explore's layout.** Expect: it is sanitized to one capped plain line. Test in Task 3.
5. **An interrupted run.** Expect: each summary is committed as it arrives, and a re-run makes calls only for what is missing. Test in Task 3.

---

### Task 1: Summary store

**Files:** Create `src/summaries/summary-store.ts`. Test `__tests__/summary-store.test.ts`.

**Interfaces — Produces:**
- `SUMMARIES_FILE = 'summaries.db'`, kept in `getProjectMapDir(root)`.
- `type SummaryKind = 'file' | 'dir'`.
- `interface SummaryRow { target: string; kind: SummaryKind; text: string; sourceHash: string; model: string; createdAt: number }`
- `class SummaryStore`:
  - `static open(root: string, opts: { readOnly: boolean }): SummaryStore | null`. Read-only returns null when the file is missing.
  - `get(target, kind): SummaryRow | null`
  - `put(row)`, one autocommitted upsert.
  - `all(kind?): SummaryRow[]`
  - `deleteExcept(kind, keep: Set<string>): number`
  - `version(): number`, the stat mtime or 0, for cache keys.
  - `close()`
- Table `summaries(target TEXT, kind TEXT, text TEXT, source_hash TEXT, model TEXT, created_at INTEGER, PRIMARY KEY(target, kind))`, created on open for write.

- [ ] Step 1: Write the tests.
  - `put` then `get` round-trips.
  - Read-only open of a missing file returns null and creates nothing.
  - `deleteExcept` removes only rows not kept.
  - **Survives a rebuild:** init a temp project with ProjectMap, put a row, run the full rebuild path (`ProjectMap` recreate, as `projectmap index` does), reopen the store, and the row is still there.
- [ ] Step 2: `npx vitest run __tests__/summary-store.test.ts`. Expected: FAIL (module not found).
- [ ] Step 3: Implement with `createDatabase` from `src/db/sqlite-adapter.ts`.
- [ ] Step 4: Run again. Expected: PASS.
- [ ] Step 5: Commit `feat(summaries): a summary store that outlives a full re-index`.

### Task 2: What may be sent (fail-closed selection)

**Files:** Create `src/summaries/select.ts`. Modify `src/docs/doc-files.ts` to export `isSecretPath(rel: string): boolean`, built from the existing `SECRET_NAME`, `SECRET_FILE` and `innerName` rules with no behaviour change. Test `__tests__/summary-select.test.ts`.

**Interfaces — Consumes:** `DocStore` (`listFiles`, `sectionsOf`, `mentionsOf`), the ProjectMap files list (`path`, `content_hash`, `language`, `generated`), and `readContainedText`.

**Interfaces — Produces:**
- `interface SummaryInput { path: string; sourceKind: 'code' | 'prose' | 'config'; sourceHash: string; text: string; estTokens: number }`
- `interface SkippedFile { path: string; reason: 'secret-name' | 'secret-content' | 'too-large' | 'not-sent-kind' | 'generated' | 'unreadable' }`
- `selectSummaryInputs(cg, docs: DocStore | null, root: string): { inputs: SummaryInput[]; skipped: SkippedFile[] }`
- `looksSecret(text: string): boolean`, with the patterns in Decision 4.

**Rules, in order:**
1. Any `isSecretPath` match → `secret-name`.
2. Code files are the indexed files whose language has a grammar. `yaml`, `twig`, `properties` and `xml` are left to the doc index. A generated file → `generated`.
3. Doc files of kind `markdown`, `rst`, `adoc` or `text` are `prose`. Kind `config` sends only its key paths, joined one per line from stored mentions, and the file is never opened. Kind `other` → `not-sent-kind`.
4. Over 200,000 bytes → `too-large`. A read returning null → `unreadable`. `looksSecret(text)` → `secret-content`.
5. `sourceHash` is the index's content hash. `estTokens` is `Math.ceil(text.length / 4)`.

- [ ] Step 1: Write the tests on a temp project. Each listed file appears in the expected list:
  - `.env`, `secrets.json` and `id_rsa` are skipped with `secret-name`.
  - `src/leak.ts` containing `const apiKey = "sk-ant-abcdefgh12345"` is skipped with `secret-content`.
  - `db/seed.sql` is skipped with `not-sent-kind`.
  - `config/app.json` is sent as keys only. Assert the input text contains no value from the file.
  - `README.md` and `src/a.ts` are sent.
  - A generated file and a 250 KB file are skipped with their reasons.
- [ ] Step 2: `npx vitest run __tests__/summary-select.test.ts __tests__/doc-files.test.ts`. Expected: the new test FAILs and the doc-files tests pass.
- [ ] Step 3: Implement. `isSecretPath` must make `classifyDocFile` behave exactly as before.
- [ ] Step 4: Run again. Expected: PASS.
- [ ] Step 5: Commit `feat(summaries): one fail-closed rule for what may be sent`.

### Task 3: The summarize run (no network)

**Files:** Create `src/summaries/summarize.ts`. Test `__tests__/summarize-run.test.ts`.

**Interfaces — Consumes:** Task 1's `SummaryStore` and Task 2's `SummaryInput`.

**Interfaces — Produces:**
- `interface SummaryClient { summarize(req: { system: string; user: string }): Promise<{ text: string | null; stopReason: string; inputTokens: number; outputTokens: number }> }`
- `interface SummarizeOptions { model: string; dryRun: boolean; force: boolean; concurrency: number }`. Concurrency defaults to 4.
- `interface SummarizeReport { planned: { files: number; dirs: number; estInputTokens: number; estOutputTokens: number }; written: number; unchanged: number; failed: Array<{ target: string; stopReason: string }>; inputTokens: number; outputTokens: number }`
- `runSummaries(inputs: SummaryInput[], skippedNames: string[], store: SummaryStore, client: SummaryClient | null, opts: SummarizeOptions): Promise<SummarizeReport>`
- `sanitizeSummary(text: string): string`
- `dirSourceHash(children: Array<{ name: string; hash: string }>): string`, a sha1 of the sorted `name:hash` lines.

**Behaviour:**
- A file is planned when it has no stored row, its `sourceHash` differs, or `force` is set. Unchanged files make no call.
- Directories are planned bottom-up, deepest first. Each directory's user text lists its child files' and child directories' summaries, plus the names of skipped files in it, with no file text. Its hash is `dirSourceHash` over the children.
- `dryRun`, or a null `client`, never calls the client. The output estimate is 150 tokens per planned item.
- On success the row is `put` immediately. Rows whose targets no longer exist are deleted with `deleteExcept`.
- The system prompt, fixed text written in the task, says to describe in at most three sentences what the file or directory is for and why it exists in the project, using only the given text, in plain prose, with no markdown.

- [ ] Step 1: Write the tests with a recording fake client.
  - A dry run makes 0 calls and reports estimates.
  - A first run calls once per file plus once per directory and stores the rows.
  - A second run on unchanged inputs makes 0 calls.
  - Changing one file's hash makes 1 file call, plus calls for the directories above it.
  - A `refusal` or `max_tokens` response stores nothing and is reported in `failed`.
  - `sanitizeSummary` turns `"# Title\n\n\`code\` **bold** ..."` plus 600 characters into one line of 400 characters or fewer, with no backticks, `#` or `*`.
  - A run where the client throws after 2 successes keeps those 2 rows, and a re-run calls only for the rest.
- [ ] Step 2: `npx vitest run __tests__/summarize-run.test.ts`. Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run again. Expected: PASS.
- [ ] Step 5: Commit `feat(summaries): summarize changed files and directories, once each`.

### Task 4: The Anthropic client

**Files:** Create `src/summaries/anthropic-client.ts`. Modify `package.json`, adding `@anthropic-ai/sdk` to `dependencies` (`npm install @anthropic-ai/sdk`; the lock file updates). Test `__tests__/summary-anthropic-client.test.ts`.

**Interfaces — Produces:** `createAnthropicSummaryClient(model: string, sdk?: { messages: { create(params: unknown): Promise<unknown> } }): Promise<SummaryClient>`. With no `sdk`, it does `const { default: Anthropic } = await import('@anthropic-ai/sdk')` and uses `new Anthropic()`.

**Request:**
- `client.messages.create({ model, max_tokens: 1024, output_config: { effort: 'low' }, system, messages: [{ role: 'user', content: user }] })`.
- `text` is the joined `text`-type blocks, or null unless `stop_reason === 'end_turn'`.
- Tokens come from `usage.input_tokens` and `usage.output_tokens`.
- SDK typed errors are caught by class: `Anthropic.AuthenticationError` first, then `RateLimitError`, then `APIError`. Each is rethrown as an `Error` whose message names the kind and never a key.

- [ ] Step 1: Write the tests with a stub `sdk`.
  - The request carries exactly the parameters above, with no `thinking`, `temperature` or prefill.
  - A response of `[thinking, text]` returns the text.
  - `stop_reason: 'refusal'` returns a null text with that reason.
- [ ] Step 2: Run it. Expected: FAIL.
- [ ] Step 3: Implement, and install the dependency.
- [ ] Step 4: Run it plus `npx vitest run __tests__/lazy-engine.test.ts`. Expected: PASS.
- [ ] Step 5: Commit `feat(summaries): call Claude Haiku through the official SDK`.

### Task 5: `projectmap summarize`

**Files:** Modify `src/bin/projectmap.ts`, registering `summarize [path]` with `--dry-run`, `--yes`, `--force` and `--model <id>`. Create `src/summaries/command.ts`, which holds the logic so the test needs no subprocess. Test `__tests__/summarize-command.test.ts`.

**Interfaces — Produces:** `summarizeCommand(root: string, opts: { dryRun?: boolean; yes?: boolean; force?: boolean; model?: string }, deps: { env: NodeJS.ProcessEnv; isTTY: boolean; confirm: (msg: string) => Promise<boolean>; makeClient: (model: string) => Promise<SummaryClient>; print: (line: string) => void }): Promise<SummarizeReport | null>`

**Behaviour, in order:**
1. A project that is not indexed prints guidance and returns null.
2. Without `PROJECTMAP_SUMMARIES=1`, it prints how to turn the feature on (the env var, then `ant auth login` or `ANTHROPIC_API_KEY`), notes that file text is sent to Anthropic, and returns null. `--dry-run` is allowed without the env var.
3. It prints the plan: counts, skipped counts by reason, est. tokens, and est. cost at Haiku 5.5 rates ($0.10 / $0.50 per MTok), labelled est.
4. `--dry-run` stops here.
5. On a TTY without `--yes`, it asks to confirm. On a non-TTY without `--yes`, it refuses with a message and returns null.
6. It runs, then prints written, unchanged and failed counts and the real tokens used.

- [ ] Step 1: Write the tests.
  - Env var unset → `makeClient` is never called.
  - `--dry-run` → `makeClient` is never called and the plan is printed.
  - Non-TTY without `--yes` → refused, no calls.
  - TTY with `confirm → false` → no calls.
  - `--yes` → runs with a fake client and returns a report.
- [ ] Step 2: Run it. Expected: FAIL.
- [ ] Step 3: Implement, wiring the CLI with the real `clack.confirm`, `process.stdout.isTTY` and `createAnthropicSummaryClient`. The CLI imports `command.ts` lazily inside the action.
- [ ] Step 4: Run it. Expected: PASS.
- [ ] Step 5: Commit `feat(cli): projectmap summarize, dry-run first and confirmed`.

### Task 6: Summaries in explore

**Files:**
- Modify `src/mcp/explore-structure.ts`: `buildStructureSection` takes an optional `summaries: SummaryStore | null`, and the cache key gains `summaries?.version() ?? 0`.
- Modify `src/mcp/explore-docs.ts`: `renderDocsBlock` takes an optional summary lookup.
- Modify `src/mcp/tools.ts`: open the store read-only, once per explore call, and pass it in only when the query is not anchored (`namedSymbolAnchors` gives fewer than two anchors).
- Test `__tests__/explore-summaries.test.ts`.

**Interfaces — Consumes:** `SummaryStore.get` and `version` from Task 1, and `dirSourceHash` from Task 3.

**Rendering:**
- Structure: under a module line, add `  Summary (AI-generated, may be wrong): <text>`, only when the directory's row is fresh. Fresh means the stored `sourceHash` equals `dirSourceHash` over the current child rows, recomputed from the store.
- Docs: under an entry's head line, add the same line when the file's row `sourceHash` equals the doc file's `contentHash`.
- Both stay inside the existing `STRUCTURE_MAX_CHARS` and `docsCap` budgets: a summary line is dropped before an excerpt line.
- No store, or no fresh row, leaves the output unchanged byte for byte.

- [ ] Step 1: Write the tests on a temp project with a hand-filled store.
  - A structure query shows the label and text under the right module.
  - A Docs entry shows its file summary.
  - After the file's content changes and re-syncs, that summary is gone.
  - An anchored query naming two symbols shows no "AI-generated" text anywhere.
  - Without a store, the output equals a snapshot taken before the change.
  - Adding a row after a first structure query shows it on the next query, with no re-index.
- [ ] Step 2: Run it. Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: `npx vitest run __tests__/explore-summaries.test.ts __tests__/explore-structure*.test.ts __tests__/explore-docs*.test.ts __tests__/config-secret-redaction.test.ts`. Expected: PASS. Then run the full suite: `npx vitest run`. Expected: no new failures.
- [ ] Step 5: Commit `feat(explore): show AI-written summaries, labelled, in structure and docs only`.

### Task 7: Docs and the release checks

**Files:**
- Modify `AGENTS.md`: one paragraph under the module layout on `src/summaries/`, the separate file, and the send rules.
- Modify `CHANGELOG.md`: one entry under `[Unreleased]` > New Features.
- Modify `README.md` only if it already has a CLI command list.

- [ ] Step 1: Write the docs.
- [ ] Step 2: `npm run build && npx vitest run`. Expected: no new failures. The known Windows daemon load flakes pass when run alone.
- [ ] Step 3: `npm run gate`. Expected: no GRAPH or explore change, because without a summaries file the output is identical.
- [ ] Step 4: Acceptance on this repo, which costs money.
  - Run `projectmap summarize --dry-run` and show the user the plan and est. cost.
  - **Ask the user before** running `projectmap summarize --yes`.
  - Then ask explore 3 structure questions and 2 "why" questions, and check the labelled summaries appear.
  - Run it a second time and confirm 0 calls.
- [ ] Step 5: Commit `docs: AI summaries are opt-in, sent only after a dry run and a yes`.
