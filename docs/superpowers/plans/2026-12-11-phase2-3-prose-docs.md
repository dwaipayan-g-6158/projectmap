# Phase 2+3: Index Prose Files and Surface Them in Explore — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ProjectMap indexes markdown / text / rst / adoc files as heading-split sections, links them to the code they name in backticks, and `projectmap_explore` shows the relevant sections (and whole doc files when named) without costing any named definition.

**Architecture:** Prose lives in its own tables (`doc_files`, `doc_sections`, `doc_sections_fts`, `doc_mentions`), never in `files`/`nodes`, so the graph hash, file counts and explore tiers do not move. A light read module (`src/docs/doc-store.ts`) serves explore; the scanner, splitter and indexer run only through `engine()`. Explore adds a **Docs** block after Flow and before Source. Code queries fund it from leftover room only; prose-only queries and named doc files get a small up-front share.

**Tech Stack:** TypeScript, node:sqlite (FTS5 with `contentless_delete=1`), vitest.

**Spec:** `docs/plans/2026-12-11-whole-project-understanding.md` (Phases 2 and 3). Phase 1 lessons: the Phase 1 commits on master (`b802ec4` and before).

## Global Constraints

- Prose files get **no** `files` row and **no** file node. `npm run gate` GRAPH must not move. `stats.fileCount`, `index_files_discovered` and `index_files_accounted` are unchanged by docs.
- Discovery: extensions `.md .mdx .markdown .txt .rst .adoc .asciidoc`, plus these basenames with no extension or a doc extension, case-insensitive: `README LICENSE LICENCE CHANGELOG CHANGES HISTORY CONTRIBUTING AUTHORS NOTICE COPYING`. `isSourceFile` wins over `isDocumentFile`.
- Ignore rules are the same as for code: git ls-files / `.gitignore`, `.projectmap`, `projectmap.json` excludes, `node_modules`.
- Skip files over 2 MB (`2 * 1024 * 1024` bytes) and count them.
- Skip binaries: a NUL byte in the first 8 KB.
- Secret-shaped names are never indexed, even in this phase: basename `/^(credentials|secrets)([._-].*)?$/i`.
- Splitting is one linear pass. Lines split on `/\r?\n/`.
- Mentions are stored as text tokens and matched at query time. There are no node ids, so a code re-index never orphans them. Matching is deterministic and exact.
- Docs block cap is `min(round(0.15 * budget.maxOutputChars), 3000)`.
  - Lean frame (`budget.maxOutputChars < 18000`): at most 2 entries; otherwise at most 5.
  - Placed after Flow and before `**Source Code**`.
- `PROJECTMAP_EXPLORE_DOCS=0` turns off every doc behaviour in explore and node. With it set, answers are byte-identical to master.
- Never tell the agent to "use Read". No `isError`. A database without the doc tables answers exactly as before.
- Schema v18 goes in `migrations.ts` and `schema.sql` in lockstep. `EXTRACTION_VERSION` 31 → 32.
- Indexing-only code is reached through `engine()` (`src/engine.ts`). `__tests__/lazy-engine.test.ts` stays green.
- Run the whole `npm test` at the end of every task (house rule for explore changes).

## Rulings taken while planning

1. **Budget per query class.** The spec takes ~15% from the "code around them" share; Phase 1 showed a reservation costs lower files their code.
   - **Code queries** get Docs from leftover room only, after the doc-comment pass, so the superset guard holds. A code query has a token written like code, an anchor, a pinned file or a line anchor.
   - **Prose-only queries** with at least one doc hit reserve the Docs cap up front.
   - **Named doc files** reserve up front (Task 6).
   - Cost if wrong: on saturated code answers Docs rarely appear. The sweep reports how often.
2. **Mentions as text:** `doc_mentions(section_id, token, tail)` instead of `node_id | file_path`. Node ids are rewritten on re-index, so a stored id would orphan an unchanged README. Matching stays exact.
3. **Reference docs** (CHANGELOG, LICENSE/LICENCE, NOTICE, COPYING, AUTHORS, HISTORY, CHANGES) are indexed but excluded from Docs-block hits: they mention nearly every name and would flood it. They are still reachable by naming the file.
4. **`doc_files` gains `mtime_ms`** so a reconcile does not re-read unchanged docs.
5. **Stale excerpts:** at read time the file's hash is recomputed. On a mismatch the file is re-split in memory and the section is found by heading path, or dropped if gone.

## Review Focus

1. A code edit plus sync must not drop a README's mention of that code (Task 4 test).
2. These are never indexed (Task 1 and Task 4 tests): a `.txt` named like a secret, a binary `.txt`, a doc over 2 MB, a doc under `node_modules` or gitignored.
3. With no code hits but doc hits, the answer shows the docs, success-shaped, not "No relevant code found" alone (Task 5 test).
4. Anchored code queries lose no line of code to Docs (superset guard, Task 5), and named definitions stay first.
5. A pre-v18 database, or a build without FTS5, answers explore exactly as before (Task 3 and Task 5 tests).

---

### Task 1: Discover document files

**Files:** Create `src/docs/doc-files.ts`. Test `__tests__/doc-files.test.ts`.

**Interfaces — Produces:**
- `type DocKind = 'markdown' | 'rst' | 'adoc' | 'text'`
- `isDocumentFile(relPath: string, overrides?: Record<string, Language>, rootDir?: string): boolean`
- `docKindOf(relPath: string): DocKind`
- `isReferenceDoc(relPath: string): boolean` (the ruling-3 names)
- `looksBinary(buf: Buffer): boolean`
- `DOC_MAX_BYTES = 2 * 1024 * 1024`

- [ ] **Step 1: Failing tests**
  - `isDocumentFile` is true for `README.md`, `docs/a.MDX`, `notes.txt`, `x.rst`, `y.adoc`, `README`, `LICENSE`, `sub/CHANGELOG`, `Readme.markdown`.
  - It is false for `a.ts`, `a.json`, `a.yaml`, `credentials.txt`, `secrets.md`, `SECRETS`, `image.png`, `Makefile`.
  - It is false for an extension that a `projectmap.json` override maps to a language.
  - `docKindOf`: md/mdx/markdown → markdown; rst → rst; adoc/asciidoc → adoc; txt and extensionless → text.
  - `isReferenceDoc('CHANGELOG.md')` is true; `isReferenceDoc('docs/design.md')` is false.
  - `looksBinary` is true when a NUL occurs in the first 8192 bytes, false otherwise.
- [ ] **Step 2:** `npx vitest run __tests__/doc-files.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement as a light module that imports only `isSourceFile` (from `../extraction/grammars`) and `path`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(docs): recognise prose files`.

### Task 2: Split prose into sections and collect mentions

**Files:** Create `src/docs/doc-sections.ts`. Test `__tests__/doc-sections.test.ts`.

**Interfaces:**
- **Consumes:** `DocKind`.
- **Produces:**
  - `interface DocSection { headingPath: string; startLine: number; endLine: number; mentions: string[] }`
    - Lines are 1-based and inclusive.
    - Heading paths are joined with `' > '`; `''` marks the preamble before the first heading.
  - `splitDocSections(text: string, kind: DocKind): DocSection[]`
  - `mentionTokens(sectionText: string): string[]`
  - `mentionTail(token: string): string`

**Splitting rules:**
- **Markdown:** ATX `#`–`######` headings and setext headings (`===` or `---` under a non-blank, non-list line). Lines inside `~~~` or triple-backtick fences are ignored.
- **rst:** a title line plus an underline (optional overline) of one repeated punctuation character, at least the title's length. The level is the order in which each character is first seen.
- **adoc:** `=` to `======` followed by a space.
- **text:** blank-line paragraphs merged into groups of at most 60 lines. The heading is the group's first non-blank line, cut to 80 characters.
- A preamble that is only blank lines is not a section.

**Mention rules:**
- A mention is a backticked span (single or double backticks) whose content, after dropping a trailing `()`, is one of:
  - an identifier chain: `/^[A-Za-z_$][\w$]*(?:(?:\.|::|#)[A-Za-z_$][\w$]*)*$/`;
  - a relative path: `/^[\w.@-]+(?:\/[\w.@\[\]+-]+)+$/`;
  - a bare file name with an extension.
- Mentions are deduped, at most 200 per section.
- `mentionTail('Foo.bar')` is `'bar'`; `mentionTail('a::b')` is `'b'`; `mentionTail('src/x.ts')` is `'src/x.ts'`.

- [ ] **Step 1: Failing tests**
  - ATX nesting `# A`, `## B`, `### C`, `## D` gives heading paths `A`, `A > B`, `A > B > C`, `A > D` with correct start and end lines. The last section ends at the last line.
  - Setext `Title` over `=====` and `Sub` over `---` are headings. A `---` after a blank line is not a heading. A `# x` inside a fence is not a heading.
  - CRLF input gives the same sections as LF.
  - rst: `====` then `----` give two levels. adoc: `= T` and `== S`.
  - text: 150 lines in 3 paragraphs of 50 give groups of at most 60 lines, contiguous, covering every non-blank line.
  - Mentions — the section text, written in the test as a normal JS string:
    - text: `'call ' + BT + 'chargeCustomer()' + BT + ' and ' + BT + 'Billing.refund' + BT + ', see ' + BT + 'src/billing.ts' + BT + ', not ' + BT + 'npm test' + BT`, where `BT` is a backtick;
    - expected: `['chargeCustomer', 'Billing.refund', 'src/billing.ts']`.
  - Real files: in this repo's `README.md` and `AGENTS.md`, every line matching `/^#{1,6} /` outside fences is the last segment of exactly one section's heading path, in order.
  - Linear time: `CHANGELOG.md` repeated 1x and 4x. time(4x) < 6 × time(1x) + 50 ms, and the 1x split takes < 1000 ms.
- [ ] **Step 2:** `npx vitest run __tests__/doc-sections.test.ts` → FAIL.
- [ ] **Step 3:** Implement as one forward pass with a heading stack. Never slice everything before the current line.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(docs): split prose files into heading sections`.

### Task 3: Schema v18 and the doc store

**Files:**
- Modify `src/db/migrations.ts` (v18; `CURRENT_SCHEMA_VERSION = 18`) and `src/db/schema.sql`.
- Create `src/docs/doc-store.ts`.
- Test `__tests__/doc-store.test.ts`.

Tables, identical in both files. The FTS part goes in a try/catch, as v17 does:

```sql
CREATE TABLE IF NOT EXISTS doc_files (path TEXT PRIMARY KEY, content_hash TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, indexed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS doc_sections (id INTEGER PRIMARY KEY, file_path TEXT NOT NULL REFERENCES doc_files(path) ON DELETE CASCADE, heading_path TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_doc_sections_file ON doc_sections(file_path);
CREATE TABLE IF NOT EXISTS doc_mentions (section_id INTEGER NOT NULL REFERENCES doc_sections(id) ON DELETE CASCADE, token TEXT NOT NULL, tail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_doc_mentions_token ON doc_mentions(token);
CREATE INDEX IF NOT EXISTS idx_doc_mentions_tail ON doc_mentions(tail);
CREATE VIRTUAL TABLE IF NOT EXISTS doc_sections_fts USING fts5(heading_path, body, content='', contentless_delete=1);
CREATE TRIGGER IF NOT EXISTS doc_sections_ad AFTER DELETE ON doc_sections BEGIN DELETE FROM doc_sections_fts WHERE rowid = OLD.id; END;
```

**Interfaces:**
- **Consumes:** `DocSection`, `DocKind`, `mentionTail`.
- **Produces:** class `DocStore`, constructed from the `SqliteDatabase`. Every read returns empty when the tables are missing.
  - `available(): boolean` (doc_files exists); `ftsAvailable(): boolean`.
  - `listFiles(): Array<{path; contentHash; kind; size; mtimeMs}>`.
  - `replaceFile(file, sections: DocSection[], bodies: string[]): void` runs in one transaction: delete the old row, then insert the file, the sections, the FTS rows (rowid = section id) and the mentions.
  - `deleteFile(path: string): void`.
  - `sectionsMentioning(tokens: string[], tails: string[], limit: number): DocSectionRow[]` returns rows where `token IN tokens` or `tail IN tails`.
    - Ranked by distinct matches desc, then path, then start line.
    - Values go in batches of 500, one query per batch.
  - `searchSections(words: string[], limit: number): DocSectionRow[]` runs an FTS5 OR of the quoted words, ordered by `bm25(doc_sections_fts, 5.0, 1.0)`.
  - `fileByPath(path)`, `filesByBasename(name)`, `sectionsOf(path): DocSectionRow[]`, `counts(): {files; sections}`.
  - `DocSectionRow = { id; filePath; headingPath; startLine; endLine; kind; contentHash }`.

- [ ] **Step 1: Failing tests**
  - A fresh DB has the v18 tables.
  - A v17 DB migrates to v18. Build it from the schema, then drop the v18 tables and version row, as the existing migration tests do.
  - After `replaceFile`, `searchSections(['daemon'])` finds the section.
  - After `deleteFile`, `doc_sections` and `doc_mentions` are empty **and FTS returns zero matches**.
  - `replaceFile` twice for one path leaves only the second version.
  - `sectionsMentioning([], ['refund'])` finds a section that mentions `Billing.refund`.
  - With the doc tables dropped, every read returns `[]`, null or zero, and `available()` is false.
  - With only the FTS table dropped, `searchSections` returns `[]` and mentions still work.
  - The existing schema lockstep tests (`foundation.test.ts` and others) still pass.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement the migration, `schema.sql` and `DocStore`.
- [ ] **Step 4:** `npx vitest run __tests__/doc-store.test.ts __tests__/foundation.test.ts __tests__/migration-concurrent-opens.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(db): v18 doc tables`.

### Task 4: Index and sync prose files

**Files:**
- Create `src/docs/doc-indexer.ts`, exported from `src/engine.ts`.
- Modify:
  - `src/extraction/index.ts`: export a `listProjectFiles(rootDir)` wrapper over `getGitVisibleFiles` that falls back to the ignore-aware walk.
  - `src/index.ts`: call the indexer after a successful `indexAll` and after `sync`.
  - `src/sync/watcher.ts:678`: accept `isDocumentFile` paths.
  - `src/extraction/extraction-version.ts`: 32.
  - `src/bin/projectmap.ts`: status, human and `--json`.
- Test `__tests__/doc-indexing.test.ts`.

**Interfaces:**
- **Consumes:** Tasks 1–3.
- **Produces:** `reconcileDocs(rootDir: string, store: DocStore, opts?: { paths?: string[] }): { indexed; removed; oversize; unchanged }`.
  - Without `paths` it scans every visible file and keeps the `isDocumentFile` ones the scope ignore accepts.
    - It skips files over `DOC_MAX_BYTES` (counted) and binaries.
    - It skips unchanged files: same size and mtime, or else the same hash.
    - It replaces changed files and deletes rows whose file is gone.
  - With `paths` it handles only those paths that are doc files; a path that is gone is deleted.
  - It writes metadata `doc_files_oversize`.
- Status prints `Docs:      N files, M sections`, adding `(K over 2 MB skipped)` when K > 0. The JSON gains `docFiles`, `docSections` and `docOversize`.

- [ ] **Step 1: Failing tests** (real temp project, `ProjectMap.init` + `indexAll`)
  - A project with `README.md`, `docs/arch.md` and `src/a.ts`:
    - both docs get rows;
    - `getStats().fileCount` and the node count equal those of the same project indexed with the two docs removed.
  - Not indexed:
    - `node_modules/x/README.md`;
    - a gitignored `out/notes.md`, both in a git repo and in a non-git project;
    - `credentials.txt`;
    - a `big.md` of 2 MB + 1 byte, which is counted in oversize;
    - a `bin.txt` containing a NUL.
  - Sync:
    - edit the README and `sync()`: the new heading is present and the old one gone;
    - delete it and `sync()`: no rows remain;
    - after an edit, a scoped `sync({paths: ['README.md']})` updates it;
    - a scoped sync of a doc path does not throw and does not touch code rows.
  - A mention survives a code edit.
    - The README mentions `alpha` in backticks; `alpha` is defined in `src/a.ts`.
    - Edit `src/a.ts` (add a line above) and `sync()`.
    - `sectionsMentioning(['alpha'], ['alpha'])` still returns the section.
  - `indexed_with_extraction_version` is 32.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement.
  - Read files with the safe regular-file reader extraction already uses.
  - The watcher only lets doc paths reach `sync({paths})`. Verify that the orchestrator ignores non-source paths; if it does not, filter them out before passing them.
- [ ] **Step 4:** `npx vitest run __tests__/doc-indexing.test.ts __tests__/lazy-engine.test.ts __tests__/status-json.test.ts __tests__/status-language-coverage.test.ts __tests__/cli-sync.test.ts`, then the full `npm test` → PASS.
- [ ] **Step 5:** Commit `feat(docs): index and sync prose files`.

### Task 5: Docs block in explore

**Files:**
- Create `src/mcp/explore-docs.ts`.
- Modify `src/mcp/tools.ts`:
  - a placeholder line before `**Source Code**`, filled after the doc-comment pass;
  - the "No relevant code found" return at about line 5055;
  - the one-symbol answer path, and `src/mcp/explore-one-symbol.ts` if that path assembles there.
- Test `__tests__/explore-docs.test.ts`.

**Interfaces:**
- **Consumes:** `DocStore`, `isReferenceDoc`, `splitDocSections` (for the stale re-split).
- **Produces:**
  - `isProseQuery(query: string): boolean` is true when no token has any of: a capital after its first character, a digit, `_`, `.`, `::`, `/` or backticks.
  - `findDocEntries(store, { names: string[]; qualified: string[]; paths: string[]; words: string[]; limit: number }): DocSectionRow[]`
    - Mention hits come first, then FTS hits.
    - Reference docs are excluded.
    - Entries are deduped, at most 2 per file.
  - `renderDocsBlock(entries, projectRoot, room: number, maxEntries: number): string` returns `''` when nothing fits.

**Entry format:**

```
**Docs (project documentation that mentions what you asked about)**

- `Install > Windows` — `README.md:40-58`
  > first lines of the section, cut at a line boundary (≤ 600 chars per entry)
```

- The preamble's heading shows as the file name.
- Excerpts are re-read from disk. On a hash mismatch the file is re-split and the section located by heading path. A missing file drops the entry.

**Budget (ruling 1):**
- `cap = min(round(0.15 * budget.maxOutputChars), 3000)`; `maxEntries = budget.maxOutputChars < 18000 ? 2 : 5`.
- Code query: `room = min(cap, min(budget.maxOutputChars, renderCeiling) - totalChars)`, taken after the doc-comment jobs.
- Prose query with at least one doc hit: subtract `cap` from the budget the render loop uses, and render with `room = cap`.
- Inputs to the lookup:
  - names: the query's named or anchor symbols' names and qualified names, plus the paths of pinned files;
  - words: the query's non-stopword lowercase words.

- [ ] **Step 1: Failing tests.** The fixture:
  - `src/billing.ts` with `chargeCustomer` and filler code;
  - `README.md` with a `## Billing` section that mentions `chargeCustomer` in backticks;
  - `docs/daemon.md` with a "# Why a daemon" prose section;
  - `CHANGELOG.md` mentioning `chargeCustomer` 20 times.

  The tests:
  - **One-symbol query** `chargeCustomer`: the answer contains `**Docs`, `README.md:` and `Billing`. The Docs block never contains `CHANGELOG.md:`.
  - **Anchored query** `chargeCustomer applyCharge`: the Docs block is present, after Flow and before `**Source Code**`, and every named definition's first line is shown.
  - **Prose query** `why is there a daemon`: `docs/daemon.md:` is in Docs. When no code matches, the answer is success-shaped and contains the Docs block, not "No relevant code found" alone.
  - **Superset guard** (reuse `shownLines` from `explore-doc-comments.test.ts`): for the Phase 1 fixture queries and 3 anchored queries here, every code line shown with `PROJECTMAP_EXPLORE_DOCS=0` is shown with docs on.
  - **Switch off:** with `PROJECTMAP_EXPLORE_DOCS=0` there is no `**Docs`, and the answer is byte-identical to the answer with the doc tables dropped.
  - **Lean frame:** at most 2 entries, and the block is no longer than the cap. With `PROJECTMAP_EXPLORE_MAX_CHARS=6000` the whole answer stays under its hard ceiling.
  - **Stale doc:** insert 5 lines above `## Billing` in the README without syncing. The excerpt still shows the Billing text, with the new line numbers.
  - **No doc tables** (drop them): the explore answer equals the docs-off answer and has no `isError`. The text never contains "use Read" or "Read tool to".
  - **Second pass:** an anchored query that triggers the named-sizing retry (reuse a shape from `explore-named-sizing.test.ts`) still carries the Docs block.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npx vitest run __tests__/explore-docs.test.ts __tests__/explore-doc-comments.test.ts __tests__/explore-named-sizing.test.ts`, then the full `npm test` → PASS.
- [ ] **Step 5:** Commit `feat(explore): show project docs that mention the queried code`.

### Task 6: Naming a doc file in explore (and in projectmap_node)

**Files:**
- Modify `src/mcp/tools.ts`: before `extractQueryPaths`, and in the `projectmap_node` file handling.
- Modify `src/mcp/explore-docs.ts`.
- Test `__tests__/explore-doc-files.test.ts`.

**Interfaces — Produces:**
- `extractDocFileMentions(rawQuery: string, store: DocStore): { files: Array<{ path: string; start?: number; end?: number }>; strippedQuery: string }`. A span counts as a doc file when, in order of preference:
  - it equals a doc path, optionally with `:N-M`;
  - it is a bare basename that matches exactly one doc file;
  - it matches the root-level doc file of that name.
- `renderDocFile(projectRoot, path, room, start?, end?): string`
  - The header is the file path in backticks, in bold, followed by "(documentation)".
  - The text is line-numbered in the same format as code sections.
  - It is cut at a line boundary, with the note: `File continues at line N; ask projectmap_explore for "README.md:N-M" to see more.`

**Budget:**
- A query that names only doc files shares the whole `budget.maxOutputChars` among them.
- A query with other text as well reserves `round(0.4 * budget.maxOutputChars)` up front.

- [ ] **Step 1: Failing tests**
  - `README.md` → the answer contains the README's lines, numbered, and no "No indexed file uniquely matches".
  - `docs/arch.md:3-5` → exactly lines 3–5.
  - A long doc → the cut note is present and the answer is under the hard ceiling.
  - `README.md chargeCustomer` → both the README text and `chargeCustomer`'s definition.
  - `PROJECTMAP_EXPLORE_DOCS=0` → unchanged from master's behaviour.
  - `projectmap_node` with `file: 'README.md'` → the same line-numbered view, success-shaped.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The test file, then the full `npm test` → PASS.
- [ ] **Step 5:** Commit `feat(explore): return a doc file named in the query`.

### Task 7: Agent guidance, changelog, whole-change verification

**Files:**
- `src/mcp/server-instructions.ts` (line ~71): docs are indexed; explore answers "why" questions from them and returns a doc file named in the query.
- `CHANGELOG.md`: one New Features bullet under `[Unreleased]`. It names `PROJECTMAP_EXPLORE_DOCS=0` and says a re-index is needed.
- Any tests that pin the instruction text.

- [ ] **Step 1:** Update the text. Run the tests that snapshot server instructions; change an expectation only where the new sentence is the cause.
- [ ] **Step 2:** `npm run build`; `npm test` → all pass (baseline: 2 expected failures, 211 skipped).
- [ ] **Step 3:** `npm run gate` → GRAPH unchanged for every project. Explain any SPEED or GROWTH movement; never clear it with `--update`.
- [ ] **Step 4:** Run the explore-answer sweep against a worktree of master, with arms `new`, `new-off` and `new-cap`. Pass bar:
  - `new-off` is identical to master on every question;
  - `new` loses 0 named definitions, adds 0 new "No relevant code found", and anchored answers lose no code line;
  - report how many answers gained a Docs block.
- [ ] **Step 5:** Acceptance on this repo (index it):
  - README and AGENTS sections match their headings;
  - record the CHANGELOG indexing time;
  - `why is there a daemon` and `why is node:sqlite the only backend` each return a doc section that answers the question (record which);
  - a symbol named in README backticks shows that section.
- [ ] **Step 6:** Commit `docs: tell agents explore reads project docs`. Then the final Opus review, the fix pass, and finishing the branch.
