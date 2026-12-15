# Plan: whole-project understanding (every file, plus the "why")

Status: draft, 2026-12-11. A private fork of `@dwaipayan-g-6158/projectmap` 1.6.7. Upstream release and CHANGELOG rules apply only as guidance.

## Goal

When an agent asks `projectmap_explore` about a project, the answer should cover three things:
- **What and how**: the code. This works today.
- **Why**: doc comments, README and markdown sections, text files and config that explain the code.
- **Where things sit**: a short map of the project's structure.

The answer should cover every non-binary file in the project, not only code in the supported languages.

## Decisions

- **Exact text first, AI summaries later (decided).** Phases 1-5 index text exactly as written, with no model calls. Phase 6 adds an optional AI-summary layer, off by default and behind a setting.
- **No git history (decided).** Commit messages and blame are out of scope.
- **Everything goes through `projectmap_explore` (constraint).** It is the only tool exposed by default (`DEFAULT_MCP_TOOLS`, `src/mcp/tools.ts:2186`). Repo evidence shows agents rarely pick new tools, and that steering through instructions does not change what they pick. So no new MCP tool is added: everything appears inside explore's answer, driven by the query the agent already writes.
- **Leave the code graph untouched (my call).** Prose goes into its own tables, following the `object_members` precedent from migration v17, not into `nodes` or `edges`. Reasons:
  - The regression gate's GRAPH check stays meaningful, so a change in it still points to a code-extraction change.
  - The anchor and `exactNamesOnly` logic, ranking, dead-code detection and callers never see doc chunks.
  - Large markdown files can't inflate node counts.

## What exists today (from the survey)

| Area | Today | Where |
|---|---|---|
| Doc comments | Stored in `nodes.docstring` and searched through `nodes_fts` | `extraction/tree-sitter.ts:932` (`docstringFor`) |
| Doc comments in answers | explore never prints them. `projectmap_node` prints them only if under 200 characters | `tools.ts:9751` |
| Markdown, txt, rst, JSON | Not indexed: `isSourceFile` rejects the `unknown` language | `extraction/grammars.ts:250`, `:1048` |
| YAML, properties, twig | File row only, plus Spring keys and Drupal routes | `grammars.ts:1044-1072` |
| Config secrets | Config-key nodes are never rendered | `utils.ts:83` (`isConfigLeafNode`), `config-secret-redaction.test.ts` |
| Project map and entry points | Viewer only, behind `PROJECTMAP_UI=1` | `ui-server/api/map.ts:583`, `entrypoints.ts:166` |
| Cycles | CLI only | `graph/file-cycles.ts` |
| Agent guidance | Says docs and configs are not indexed | `mcp/server-instructions.ts:71` |
| Re-index signal | `EXTRACTION_VERSION = 31` | `extraction/extraction-version.ts` |
| Schema | Migrations up to v17 | `db/migrations.ts` |

## Phases

### Phase 0: Baseline on this machine (Windows)
1. Run `git init` and commit the current tree, so every later change can be diffed.
2. Run `npm ci`, `npm run build:kernel` (Rust is installed), and `npm run build`.
   - Verify: `node dist/bin/projectmap.js --help` runs.
3. Run `npm test` and `npm run gate`, and save their output before changing anything. Do **not** run `--update` here: it would overwrite the accepted reference. The one expected Windows failure is the symlink test in `security.test.ts`.
   - Verify: a baseline log is saved, so later failures can be told apart from ones that were already there.

### Phase 1: Show the "why" that is already stored (no schema change)
1. explore shows the doc comment of each symbol whose source it prints. The Source section slices each symbol from `n.startLine` (`tools.ts:6970`), which is the declaration line, so a comment above a symbol is not printed today. Fix: start the range at the first line of that comment when one exists, so the answer shows the real lines with real line numbers. The extra lines count against the per-file budget and must never push a named definition out. Confirm this on one TS and one Python symbol before coding it.
2. `projectmap_node` shows the full docstring, with a high cap of about 2,000 characters instead of < 200.
3. Each file's module docstring (`tree-sitter.ts` around line 1209) goes in that file's header in explore.
4. Tests: an explore answer for a symbol with a JSDoc or Python docstring contains it. The named-sizing tests (`explore-named-sizing.test.ts`) stay green.

### Phase 2: Index prose files (md, mdx, txt, rst, adoc)
1. Discovery: a new `isDocumentFile` path in `grammars.ts`. It covers known prose extensions and extensionless names such as `README`, `LICENSE` and `CHANGELOG`.
   - The same gitignore and `.projectmap` ignore rules apply.
   - Binary files are skipped by a NUL-byte sniff.
   - Files over a size cap (default about 2 MB) are skipped and counted in `projectmap status`.
2. Extraction: a TypeScript extractor that splits a file into **sections by heading**. Markdown uses ATX and setext headings, rst uses underlines, and plain text uses blank-line paragraphs grouped to about 60 lines.
   - Each section stores: file, heading path (`Install > Windows`), start and end line, and text.
   - It runs in a single linear pass. This repo's 573 KB `CHANGELOG.md` is the large-file test case.
   - TypeScript only: the Rust kernel is optional and falls back to TS.
3. Schema migration v18:
   - `doc_files(path, content_hash, kind, size, indexed_at)`
   - `doc_sections(id, file_path, heading_path, start_line, end_line)`
   - `doc_sections_fts` (fts5 over heading_path and the section text; FTS-only content, so the text is not stored twice)
   - Rows cascade from `doc_files`.
   - Excerpts are re-read from disk when an answer is built, as explore already does for code, so the staleness banner covers docs too.
   - Prose files get **no** `files` row and **no** file node. The gate's GRAPH check hashes every node, edge and unresolved reference (`scripts/regression/gate.mjs:21`). Keeping prose in its own tables leaves that hash unchanged, and nothing that assumes a `files` row has a parser behind it breaks. `projectmap status` reports doc files as a separate count.
4. Sync and the file watcher pick up prose changes, using the same content-hash path as code files.
5. Bump `EXTRACTION_VERSION` so existing indexes are told to re-index.
6. Verify:
   - `doc_sections` for this repo's `README.md` and `AGENTS.md` match their headings.
   - The 573 KB `CHANGELOG.md` indexes in well under a second.
   - `npm run gate` reports no GRAPH change.

### Phase 3: Link prose to code, and surface it in explore (ships with Phase 2)
This rule comes from the repo: a half-connected feature is worse than none. Phase 2 must not ship without this phase.
1. Mentions: while sections are extracted, record each backticked identifier, `Class.method`, and relative file path that the index defines.
   - Store them as `doc_mentions(section_id, node_id | file_path)`, resolved after code resolution.
   - This is deterministic. There is no fuzzy matching.
2. explore gets a capped **"Docs"** block, of about 15% of the answer's budget, never more than 3,000 characters. Its budget comes out of the "code around them" share, never the anchors' own source. It respects `PROJECTMAP_EXPLORE_MAX_CHARS`, and in the lean frame (answers under 18,000 characters) it shrinks to the top two entries. It holds:
   - sections that mention the named symbols or files (the strongest signal);
   - otherwise, the best `doc_sections_fts` hits for the query's words.
   Each entry is the heading path, `file:lines`, and a trimmed excerpt. It is placed after Flow and before Source.
3. A query with no code-like token, such as "how is auth designed" or "why do we use a daemon", may let docs lead, and may give them a larger share.
4. Naming a doc file in an explore query (`README.md`, `docs/architecture.md`) returns that file's text, line-numbered like code. This is the main path, because `projectmap_node` is hidden by default. `projectmap_node` with `file` set to a doc gets the same view as a secondary path.
5. Update `server-instructions.ts` so it says docs are indexed and that explore answers "why" questions. This is a fact, not a steering attempt.
6. Guardrails:
   - Never "use Read".
   - Responses stay success-shaped.
   - Named definitions always win the budget.
7. Verify:
   - A query naming a symbol that a README section mentions in backticks shows that section.
   - "Why" questions on this repo find their design doc, for example "why is there a daemon" and "why is node:sqlite the only backend".
   - Anchored code queries lose no named definitions. Re-run the named-sizing tests and the explore sweep.

### Phase 4: Show project structure in explore
1. Move the derivations behind `ui-server/api/map.ts` and `entrypoints.ts` into `src/graph/` (`project-map.ts`, `entry-points.ts`), per the house rule on derivations used by more than one surface. The viewer then calls them from there.
2. explore leads with a compact **"Project structure"** block, about 1,500 characters, when the query is broad: no anchors, or words like architecture, structure, overview or layout. The block holds:
   - top directories and their roles, using the directory's README first heading or line when one exists;
   - the import direction between them;
   - entry points;
   - file cycles, if any.
3. Tests: a broad query gets the block. An anchored query gets no block, and its answer is byte-identical to before.

### Phase 5: Config and other text files
1. JSON, TOML, INI and env-example files, plus YAML beyond its file row, are indexed as one section per top-level key.
2. **Secrets:**
   - Index key paths only, never values.
   - Exclude `.env` and `.env.*`, apart from `*.example` and `*.sample`.
   - Run the full suite, not only the touched tests, so `config-secret-redaction.test.ts` and the render-loop refusal stay green.
3. Any other non-binary file under the size cap is indexed as plain-text paragraphs (the Phase 2 path). This completes "every file". It has three hard exclusions:
   - **Secret-shaped files are never indexed:** `.env*` (except `*.example` and `*.sample`), `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `.pypirc`, `*.tfvars`, `*.tfstate*`, and `credentials*` / `secrets*` files.
   - **Config formats never take the plain-text path.** A JSON, TOML, INI, YAML or properties file is key paths only, or nothing.
   - **Lockfiles and generated files are skipped** (`package-lock.json`, `yarn.lock`, `Cargo.lock`, and any file `generated-detection.ts` flags).
4. Verify:
   - A fixture holding `password = hunter2` in each config format never shows the value in any explore answer.
   - The secret-shaped fixtures are absent from `doc_files`.
   - The full `npm test` run passes.

### Phase 6: Optional AI-written summaries (off by default)
1. A setting turns it on: `PROJECTMAP_SUMMARIES=1` plus a provider key. The default model is the smallest current Claude (Haiku): summarizing a file is a reading task, and indexing a whole project makes cost per file the main constraint. A setting lets the user pick a larger model.
2. Summaries are written per directory and per file and stored in `summaries(target, kind, text, source_hash, model)`. They are regenerated only when `source_hash` changes, which keeps cost predictable.
3. explore labels them **"Summary (AI-generated, may be wrong)"**, keeps them out of every exact-name path, and places them in the Project structure and Docs blocks only.
4. The command `projectmap summarize [--dry-run]` prints the estimated token cost before spending anything.
5. Before building this phase, read the current Claude API docs (claude-api skill).
6. **This phase sends file contents off the machine** to the model provider. It is off unless set, the first run asks for confirmation, and it uses every Phase 5 exclusion (secret-shaped files, config values, lockfiles, generated files).
7. Verify:
   - `--dry-run` makes no network call.
   - A second run on an unchanged tree makes no calls.
   - Summaries never appear in an anchored code query's answer.

## Every phase must keep these true
- The explore budget stays monotonic with repo size, and named definitions are never lost. Re-run the explore sweep and the named-sizing tests.
- Indexing cost stays linear in file size (`docs/design/large-file-performance.md`). Add a 4 MB markdown case to `scripts/benchmarks/large-files/`.
- `npm test` passes fully, and `npm run gate` passes.
  - Phases 1, 3 and 4 change explore answers. Update `expected.json` with a written reason.
  - Phases 2 and 5 should leave the GRAPH check unchanged, because prose lives in its own tables.
- Platform-specific tests are gated, and CRLF is handled with `/\r?\n/`.

## Acceptance for the whole goal
Pick two or three real repos: this one, plus one of the user's own projects. Ask explore about five "why" questions and three "structure" questions, before and after each phase. Pass bar:
- The after-answer contains the relevant doc section, comment or structure block.
- An agent run answering those questions needs no Read or Grep.
- Code-question answers are no worse: no lost definitions and no slower wall-clock.

## Order and size
| Phase | Size | Depends on |
|---|---|---|
| 0 | small | none |
| 1 | small | 0 |
| 2+3 | large; ship them together | 1 |
| 4 | medium | 1 |
| 5 | medium | 2 |
| 6 | medium | 2, 4 |

## Open, decided per phase
- Exact size cap and chunk length for text files. Tune them on real repos.
- Whether the "Docs" share of the budget scales with repo tier.
- AI provider and the default model for Phase 6.
