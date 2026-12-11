# Phase 5: Config and Every Other Text File — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish "read every file".
- Config files (JSON, TOML, INI, YAML, env examples) are indexed as their **key paths only**, one section per top-level key.
- Every other non-binary text file under 2 MB is indexed as plain-text paragraphs.
- Secret-shaped files, lockfiles and generated files are never read.

Two small fixes deferred from Phase 4 are folded in.

**Architecture:**
- **One classifier** (`classifyDocFile`) decides each file's kind or excludes it.
- **Config files go through a new key splitter,** which fails closed: a file it cannot parse indexes nothing.
- **The FTS body, mentions and headings of a config section are key paths.** No value is stored.
- **At query time a config section is never opened from disk.** It is rendered from the stored key paths, so no renderer can leak a value.
- **Files the code index already has (YAML) keep the code index's precedence.**

**Tech Stack:** TypeScript, node:sqlite (FTS5), `jsonc-parser` (already a dependency), vitest.

**Spec:** `docs/plans/2026-12-11-whole-project-understanding.md`, Phase 5, plus "Every phase must keep these true".

## Global Constraints
- **No config value is ever stored, searched or shown.** This holds for the doc tables, explore, `projectmap_node` and the Docs block. #383 still stands, with the render-loop refusal and `config-secret-redaction.test.ts`.
- **The full `npm test` runs after every task that touches indexing or explore,** not only the touched tests.
- **Reads go through `validatePathWithinRoot`** (#527).
- **Answers stay success-shaped:** never `isError`, never "use Read".
- **The explore budget is unchanged.** Docs use leftover room only (Phase 2 rules).
- **No `EXTRACTION_VERSION` bump and no change to the code graph.** The gate's GRAPH check must not move.
- **Speed:** every splitter is linear in file size, including a single-line 2 MB file.
- **Skipped as before:** files over `DOC_MAX_BYTES` (2 MB) and `.gitignore`d files. The default ignore directories (`node_modules`, `dist`, `build`, `vendor`, `.venv`, `target` …) are skipped in git and non-git projects alike.
- **`src/index.ts` stays light.** Splitters are indexing-only, reached through `engine()`.

## Rulings made while planning
1. **Kinds.** `DocKind` gains `'config'` and `'other'`. `'other'` is the catch-all plain-text path. `'text'` stays for `.txt` and the well-known names. `doc_files.kind` has no CHECK constraint, so there is no schema change.
2. **A config format is key paths or nothing.**
   - JSON, JSONC and JSON5 are read with `jsonc-parser`'s visitor, which handles strings correctly.
   - YAML, TOML, INI and env files get small scanners. These skip block scalars (`|`, `>`), multi-line strings (`"""`, `'''`) and continued arrays.
   - When a scanner meets anything it does not understand, the file indexes nothing. It never falls back to the text path.
3. **Unknown extensions get a content check.** If more than half of a file's non-blank, non-comment lines look like `key = value` or `KEY: value`, the file is **skipped** rather than guessed at. A config-shaped file with no known format is never quoted.
4. **The secret list widens** to:
   - `.env` and `.env.*` (except `*.example` and `*.sample`), `*.env`, `.envrc`;
   - `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`;
   - `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `id_dsa*`;
   - `.npmrc`, `.netrc`, `.pypirc`, `.htpasswd`, `.pgpass`, `.git-credentials`, `kubeconfig`;
   - `*.tfvars`, `*.tfstate*`;
   - `credentials*`, `secrets*`, `secret*`, `passwords*`, `tokens*`, `api-key*` and `api_key*` (the Phase 2 pattern).
5. **Skipped by name:**
   - **lockfiles:** `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `Gemfile.lock`, `poetry.lock`, `composer.lock`, `Pipfile.lock`, `go.sum`, `*.lock`;
   - **binary or non-prose extensions:** images, fonts, archives, media, `.wasm`, `.class`, `.so`, `.dll`, `.exe`, `.pdf`, `.map`, `.svg`, `*.min.*`;
   - anything `isGeneratedFile(rel)` flags, and any content `detectGeneratedFile` flags.
6. **The code index wins for a file it has.**
   - `extractDocFileMentions` and the `projectmap_node` doc branch ignore any doc path that has a row in `files` (YAML today), so `application.yml` is answered exactly as on master.
   - YAML's config sections still feed the Docs block. They are rendered from stored keys.
7. **A config section is rendered from stored key paths only, and its file is never opened at query time.**
   - **Docs entry:** `- `database` — `config/app.json:3-9` keys: database.host, database.port`.
   - **Named config file:** `**`config/app.json`** (config: key names only)`, then `line\tkey.path` rows.
8. **Docs-block ranking puts prose first.** Config and `'other'` sections fill the block only when no prose section matched. They are always reachable by naming the file.
9. **Caps:**
   - 500 sections and 2,000 key paths per file;
   - key depth at most 6;
   - a key segment kept only if it matches `/^[A-Za-z_$][\w$.-]{0,63}$/`, so a sentence or number used as a key is dropped.
10. **Existing indexes pick the new files up without re-indexing code.**
    - A metadata key `doc_index_version` = `2` is added.
    - When it differs, the next full reconcile clears the doc tables and fills them again.
    - The `EXTRACTION_VERSION` stays.
11. **The scoped-sync bug is fixed:** a path that stops being a document has its rows removed.

## Review Focus
1. **A secret inside a multi-line value that looks like a key line** (YAML block scalar, TOML `"""`, a JSON string holding `"password": "hunter2"`) never shows up as a key or in any answer.
2. **`application.yml`, named in a query or in `projectmap_node`,** gives byte-identical output to master, with and without Spring key nodes.
3. **A project full of fixtures, CSVs and SQL** still answers the Phase 2 acceptance questions with the same prose docs.
4. **A watcher event under `.projectmap/` or `.git/`** never schedules a sync. `src/logo.png` is still ignored.
5. **A 2 MB single-line JSON file and a 2 MB locale file with 50,000 keys** index in linear time, within the caps.

---

### Task 1: Classify every file

**Files:** Modify `src/docs/doc-files.ts`. Test `__tests__/doc-files.test.ts` (extend).

**Interfaces:**
- Produces `classifyDocFile(rel: string, overrides?: Record<string, Language>, rootDir?: string): DocKind | null`. `DocKind` is `'markdown' | 'rst' | 'adoc' | 'text' | 'config' | 'other'`.
- `isDocumentFile(...)` becomes `classifyDocFile(...) !== null`.
- `docKindOf(rel)` keeps its signature and returns the classifier's kind for an accepted path.
- `ConfigFormat = 'json' | 'yaml' | 'toml' | 'ini' | 'env'` and `configFormatOf(rel): ConfigFormat | null`.
- `isProseDocPath(rel): boolean` is true for markdown, rst, adoc and text.

- [ ] **Step 1: Failing tests (a table).**
  - **→ config:** `config/app.json`, `tsconfig.json`, `Cargo.toml`, `setup.cfg`, `tox.ini`, `.env.example`, `docker-compose.yml`.
  - **→ other:** `schema.sql`, `data.csv`, `Dockerfile` (only if `isSourceFile` rejects it), `notes.log`.
  - **→ null:**
    - every Ruling 4 name and every Ruling 5 name;
    - `src/app.ts` (source);
    - `src/logo.png`;
    - `bundle.min.js`;
    - `app.js.map`.
  - **Existing kinds are unchanged** for `README.md` (markdown), `docs/x.rst`, `LICENSE` (text).
- [ ] **Step 2: Run** `npx vitest run __tests__/doc-files.test.ts`. Expected: the new rows fail.
- [ ] **Step 3: Implement.** Order of checks: secret → lockfile → skip extension → generated path → YAML (config even though `isSourceFile`) → `isSourceFile` (null) → known doc extensions and names → config extensions → other.
- [ ] **Step 4: Tests pass.** Commit `feat(docs): classify every project file`.

### Task 2: Key paths from config files, failing closed

**Files:** Create `src/docs/config-keys.ts`. Test `__tests__/config-keys.test.ts`.

**Interfaces:**
- Produces `splitConfigKeys(text: string, format: ConfigFormat): DocSection[] | null`.
- Each section is one top-level key (for TOML and INI, one table or section):
  - `headingPath` is the key;
  - `startLine` and `endLine` are its span;
  - `mentions` holds its key paths (for example `database.host`), within the Ruling 9 caps.
- An env file gives one section named after the file, with every variable name as a mention.
- `null` means "do not index this file".

- [ ] **Step 1: Failing tests, one fixture per format.** Each fixture holds `password = hunter2` in its native syntax.
  - **Shapes:**
    - nested keys come out as dotted paths;
    - TOML `[a.b]` tables and INI `[section]` become sections;
    - JSONC comments are tolerated.
  - **Traps** (Review Focus 1):
    - a YAML `|` block scalar holding `password: hunter2`;
    - a TOML `"""` string holding `token = hunter2`;
    - a JSON string value of `"{\"password\":\"hunter2\"}"`.
  - **Invariant:** `JSON.stringify(result)` never contains `hunter2`, for every fixture.
  - **Failing closed:** unbalanced JSON, YAML with tabs for indentation, and an unterminated TOML `"""` each return `null`.
  - **Caps and speed** (Review Focus 5):
    - 50,000 top-level JSON keys give ≤ 500 sections and ≤ 2,000 mentions;
    - a non-identifier key (`"hello world"`) is dropped;
    - a 2 MB single-line JSON file finishes in under 2 s, and 4× the input takes at most about 4× the time.
- [ ] **Step 2: Run them;** they fail (module missing).
- [ ] **Step 3: Implement.**
  - JSON uses `jsonc-parser`'s `visit` with an offset-to-line table (one pass).
  - The other formats use line scanners that track multi-line state.
- [ ] **Step 4: Tests pass.** Commit `feat(docs): read config files as key names only`.

### Task 3: Index config and other files

**Files:** Modify `src/docs/doc-indexer.ts` and `src/index.ts` (the doc index version check in `reconcileDocIndex`). Test `__tests__/doc-indexing.test.ts` (extend).

**Interfaces:**
- Consumes `classifyDocFile`, `configFormatOf`, `splitConfigKeys`, `detectGeneratedFile`.
- **Config:** sections come from `splitConfigKeys`. The FTS body is the section's key paths joined with spaces, and its mentions are those key paths. When the splitter returns `null`, the file's rows are removed and the file is counted in a new `result.skipped`.
- **Other:** if the content check (Ruling 3) or `detectGeneratedFile` says so, skip it. Otherwise `splitDocSections(text, 'text')`.
- `DOC_INDEX_VERSION = 2` is stored in metadata `doc_index_version`. On a mismatch, `reconcileDocIndex` (full only) clears the doc tables, reconciles, then writes the version.

- [ ] **Step 1: Failing tests.**
  - A project with the Task 2 fixtures, plus `prod.env`, `.envrc`, `settings.conf` (key-value), `dump.sql`, `notes.txt` and `package-lock.json`.
  - **No value stored anywhere** (Review Focus 1):
    - after `init`, `SELECT count(*) FROM doc_sections_fts WHERE doc_sections_fts MATCH 'hunter2'` is 0;
    - no `doc_mentions.token` or `heading_path` contains `hunter2`.
  - **What gets indexed:**
    - the secret, lockfile and key-value files are absent from `doc_files`;
    - `dump.sql` is present with kind `other`;
    - `config/app.json` has a section `database` with mention `database.host`.
  - **Doc index version:** an index whose `doc_index_version` is deleted picks up `dump.sql` on the next `sync()`, with no full re-index.
  - **Scoped sync:** a scoped sync of a path that turned into a secret name removes its rows.
  - **Graph unchanged:** the graph counts equal those of the same project with every new kind removed.
- [ ] **Step 2: Run them;** they fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test file, `__tests__/watcher.test.ts` and `__tests__/fts5-fallback.test.ts`. Then the full `npm test`. Commit `feat(docs): index config keys and every other text file`.

### Task 4: Answer from config and other files without a value

**Files:** Modify `src/mcp/explore-docs.ts` and `src/mcp/tools.ts` (the named-file and `projectmap_node` doc branches). Test `__tests__/explore-config.test.ts`.

**Interfaces:**
- `renderDocsBlock`: a `kind === 'config'` row is rendered from `DocStore.mentionsOf(sectionId)` (new: its stored key paths, sorted) and never reads the file.
- `renderDocFile`: for `'config'`, a key outline from `store.sectionsOf` plus `mentionsOf`, with header `(config: key names only)`.
- `findDocEntries` ranks prose first (Ruling 8): a first pass excludes non-prose paths, and a second pass runs only when the first is empty.
- `extractDocFileMentions(raw, store, hasCodeFile: (p) => boolean)` skips paths the code index has (Ruling 6).

- [ ] **Step 1: Failing tests** on the Task 3 project.
  - **No value in any answer** (Review Focus 1). `hunter2` is absent from:
    - `explore` of `database host`, `database.host`, `config/app.json`, `config/app.json:1-40`, `password` and `app.json`;
    - `projectmap_node {file: 'config/app.json'}`.
  - **Key names are reachable:** `explore('database.host')` contains `config/app.json` and `database.host`.
  - **The code index keeps YAML** (Review Focus 2): `explore('application.yml')` and `projectmap_node {file:'application.yml'}` are byte-identical to master's behaviour. Compare with the doc kinds `config` and `other` turned off via a test hook, on a Spring fixture and on a plain YAML fixture.
  - **Prose first** (Review Focus 3): with a README section and a CSV both matching a word, the Docs block shows the README entry and not the CSV.
- [ ] **Step 2: Run them;** they fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all `explore-*.test.ts` files and `config-secret-redaction.test.ts`, then the full `npm test`. Commit `feat(explore): config files answer with key names, never values`.

### Task 5: The two Phase 4 fixes

**Files:** Modify `src/mcp/explore-structure.ts` and `src/mcp/tools.ts` (`exploreWithStructure`). Test the two `explore-structure*.test.ts` files.

**Interfaces:**
- **Strong and weak phrases:**
  - **strong phrases:** `architecture`, `overview`, `big picture`, `high level`, `high-level`, `main parts`, `where do i start`, `where to start`, `what does this project do`, `project do`, `organized`, `organised`, `organization`, `organisation`;
  - **weak phrases:** `structure`, `structured`, `layout`, `entry point`, `entry points`. These count only when the query also has one of `project`, `repo`, `repository`, `codebase`, `code base`, `app`, `application`, `system` or `this code`.
- **When the code answer starts with `No relevant code found`:** the answer is the section, plus one line: `No code matched the question's words; name a directory or file above in projectmap_explore to read it.` The Docs step still runs on that text.

- [ ] **Step 1: Failing tests.**
  - **False:** `structure of the config file`, `how is the layout of the request structured`, `what is the entry point for the request handler`.
  - **True:** `how is this project structured`, `project layout`, `entry points of the app`.
  - **No "No relevant code found" text:** for a structure query on a fixture whose words match no code, the answer contains the section and not `No relevant code found`.
  - **The Docs block still appears when a README matches.**
- [ ] **Step 2: Run them;** they fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Tests pass.** Run the full `npm test`. Commit `fix(explore): only a question about the whole project opens with its structure`.

### Task 6: Docs, measurement, acceptance

**Files:** Modify `src/mcp/server-instructions.ts` (one sentence: config files are searchable by key name; values are never shown), `CHANGELOG.md` (one New Features bullet) and `AGENTS.md` (`src/graph/` list: `project-map.ts`, `entry-points.ts`; the switches `PROJECTMAP_EXPLORE_STRUCTURE` and `PROJECTMAP_EXPLORE_DOCS`).

- [ ] **Step 1: Edit the three files.** Run the instructions-related tests.
- [ ] **Step 2: Acceptance on a fresh index of this repo copy** (`scratchpad/sweep/proj/real/cg-docs`, re-copied with `package.json`, `tsconfig.json` and `scripts/` added):
  - **The Phase 2 queries give the same doc:**
    - "why is there a daemon" → `docs/design/agent-projectmap-adoption.md`;
    - "why is node:sqlite the only backend" → `AGENTS.md`;
    - `sizedToNamedSymbols` → AGENTS.
  - `explore('compilerOptions strict')` names `tsconfig.json`.
  - First-fill time and the longest event-loop gap are recorded.
- [ ] **Step 3: Sweep.**
  - Use a baseline worktree of master `6fdf8da` and the Phase 4 question set (5,357 questions).
  - The rebuilt doc index is the only change in the projects, so answers may differ only by Docs-block content.
  - Expected: 0 named definitions lost, 0 new "No relevant code found", no `hunter2` anywhere.
  - Before the sweep, add the Task 3 config fixture to the generated projects.
- [ ] **Step 4: Run `npm run gate`.** Expected: PASS, with no change to the GRAPH check.
- [ ] **Step 5: Commit** `docs: config and text files in explore`.
