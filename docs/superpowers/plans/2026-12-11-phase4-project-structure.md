# Phase 4: Project Structure in Explore — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A broad question about how the project is laid out ("how is this project structured", "architecture overview") gets a short **Project structure** section at the top of `projectmap_explore`'s answer. The section covers directories and their roles, which directories depend on which, entry points, and circular imports.

**Architecture:** The derivations behind the viewer's Map and Entry points move from `src/ui-server/api/` into `src/graph/`, as pure functions that take plain arguments. The viewer endpoints become thin wrappers, and their payloads stay byte-identical. A new `src/mcp/explore-structure.ts` decides whether a query is a structure query and renders the section. A wrapper in `tools.ts`, beside `exploreWithDocs`, puts the section first and holds the code answer to the budget minus the section's length.

**Tech Stack:** TypeScript, node:sqlite, vitest.

**Spec:** `docs/plans/2026-12-11-whole-project-understanding.md`, Phase 4, plus the section "Every phase must keep these true".

## Global Constraints
- The explore budget stays monotonic with repo size. No up-front reservation is made for any query except a structure query (Ruling 2).
- Never lose a named definition. A query with any token written like code, a pinned file or line, or a named doc file gets **byte-identical** output to master `93a856b`.
- Explore output never says "use Read". Responses stay success-shaped; never `isError`.
- A derivation rendered by more than one surface lives in `src/graph/`, never in `ToolHandler` (AGENTS.md).
- `src/index.ts` stays light: nothing new imported there.
- No schema change and no `EXTRACTION_VERSION` bump. The gate's GRAPH check must not move.
- Every disk read goes through `validatePathWithinRoot` (#527).
- `tools.ts` is CRLF; edit with CRLF anchors.
- Off switch: `PROJECTMAP_EXPLORE_STRUCTURE=0` gives output identical to master.
- The full `npm test` runs after every task that touches explore. `npm run gate` runs before finishing.

## Rulings made while planning
1. **Which queries count as structure queries.** A query is a structure query when all three hold:
   - `isProseQuery(query)` is true (no token written like code);
   - it names no file, line or doc file;
   - it contains one of these phrases (case-insensitive, whole words): `architecture`, `structure`, `structured`, `overview`, `layout`, `organized`, `organised`, `organization`, `organisation`, `big picture`, `high level`, `high-level`, `main parts`, `where do i start`, `where to start`, `entry point`, `entry points`, `what does this project do`, `project do`.

   A "why" or "how does X work" question without these phrases gets no section; the Docs block already serves it.
   *Why:* the spec's literal "no anchors" would add the section to every one-name and prose query.
   *Cost if wrong:* a broad question phrased another way misses the section; the fix is one more phrase in the list.
2. **The section takes room from code, for structure queries only.**
   - Measured on a 700-file copy of this repo: "how is this project structured" was 23,072 characters, "architecture overview" 22,781, and "what are the main parts of this codebase" 24,740.
   - All of that was word-search matches on unrelated symbols (`acquireProject`, `parseTurboModuleSpec`, `partParent`). Headroom is about 0, so using leftover room only would never show the section where it matters.
   - The code answer is therefore held to `budget − section length` (never below `MIN_EXPLORE_CAP_CHARS`).
   - *Why it is safe:* a structure query names no symbol, so no named definition can be lost.
   - *Cost if wrong:* a structure query that happened to need a word-matched function shows about 1,500 characters less of it.
3. **The Docs block, if any, is added after the section,** on the headroom left by the finished text, as in Phase 2. The section's length counts against that headroom, so the total never passes `min(1.5 × budget, 25000)`.
4. **Only part of the viewer's computation runs for explore.** Explore uses modules, declared links, cycles, entry files, route count and frameworks. It skips dependents, top symbol pairs, the Tests list and hubs, so the query cost stays small.
5. **Import direction uses `declared`, not `count`.** The `map.ts` header explains why: name matches put storage under the CLI.
6. **What moves for entry points.** Only the entry-file ranking (`executableFiles` + `withoutPreviews`) moves to `src/graph/entry-points.ts`. It takes a `readText(relPath, maxBytes)` callback: the viewer passes `readIndexedFileText`; explore passes a reader that goes through `validatePathWithinRoot`. Routes stay in the viewer; explore shows the route count from `getStats().nodesByKind.route` and `getDetectedFrameworks()`.
7. **Directory roles come from the doc index,** not disk: the first section heading (else the first non-empty line) of `<dir>/README.md` (or .markdown, .rst, .txt, .adoc). If the doc tables are missing, no role is shown.

## Review Focus
1. **Anchored, one-name, pinned-file and named-doc queries:** output byte-identical to master, also when they contain a structure word (e.g. `overview of parseConfig and loadEnv`).
2. **Monorepo or a project with every file in one directory:** the section still says something true (it uses `pickDefaultView`'s root and depth, the same as the viewer), or is omitted when there are fewer than 2 modules.
3. **Huge repo:** the derivation stays cheap. Under 300 ms on the largest sweep project, with a cache keyed like the viewer's.
4. **The viewer payloads after the move:** the existing `ui-map-api`, `ui-entrypoints-api`, `ui-server-api`, `dead-code` and `swiftui-viewer-noise` tests pass unmodified.
5. **The section never carries file contents:** only paths, counts, README headings and names, so no config value (#383) can leak through it.

---

### Task 1: Move the map derivation to `src/graph/project-map.ts`

**Files:**
- Create: `src/graph/project-map.ts`
- Modify: `src/ui-server/api/map.ts` (thin wrapper + re-exports), `src/ui-server/api/wire.ts` (re-export `UNCERTAIN_BELOW` from graph)
- Test: `__tests__/project-map.test.ts`

**Interfaces:**
- Produces, in `project-map.ts`:
  - moved unchanged: `MAP_EDGE_KINDS`, `UNCERTAIN_BELOW` (=0.6), `rootFilesId`, `normalizeRoot`, `passThroughDirs`, `moduleIdFor`, `pickDefaultRoot`, `pickDefaultDepth`, `pickDefaultView`;
  - `computeProjectMap(cg: ProjectMap, opts: { root: string | null; depth: number | null; stats: { edgeCount: number; fileCount: number }; detail: boolean }): DirectoryMap`. Its fields: `root`, `depth`, `modules: ProjectModule[]`, `links: ProjectLink[]`, `cycles` and `uncertainEdges`. When `detail` is false it skips `countDependents` and the top pairs.
- `map.ts` keeps `buildMap`, the Wire types, `parseMapQuery`, `resetMapCache` and its cache. Every name it exported before is still exported.

- [ ] **Step 1: Write the failing test.**
  - `__tests__/project-map.test.ts` indexes a 3-directory fixture (`src/api/` imports `src/db/`, plus `src/index.ts`).
  - It asserts that `computeProjectMap(cg, {root:null, depth:null, stats, detail:false})` gives:
    - modules `src/api`, `src/db`, `src/index.ts`;
    - one link `src/api → src/db` with `declared ≥ 1`;
    - `modules[i].dependents` undefined.
  - It asserts that `detail:true` gives the same modules as `buildMap(...).modules`.
- [ ] **Step 2: Run it; it fails** with "Cannot find module '../src/graph/project-map'".
- [ ] **Step 3: Move the code.** Keep the doc comments with the functions they describe.
- [ ] **Step 4: Run** `npx vitest run __tests__/project-map.test.ts __tests__/ui-map-api.test.ts __tests__/ui-server-api.test.ts __tests__/dead-code.test.ts __tests__/swiftui-viewer-noise.test.ts`. Expected: all pass, with no edits to the four existing files.
- [ ] **Step 5: Run** `npx tsc --noEmit -p .`. Expected: exit 0.
- [ ] **Step 6: Commit** `refactor(graph): the project map derivation lives in src/graph`.

### Task 2: Move the entry-file ranking to `src/graph/entry-points.ts`

**Files:**
- Create: `src/graph/entry-points.ts`
- Modify: `src/ui-server/api/entrypoints.ts`
- Test: `__tests__/graph-entry-points.test.ts`

**Interfaces:**
- Produces `rankEntryFiles(cg: ProjectMap, limit: number, readText: (relPath: string, maxBytes: number) => string | null): { items: Array<{ node: Node; calls: number; reaches: number }>; eligible: number }`. This is today's `executableFiles` minus the wire mapping, including `withoutPreviews`, `swiftPreviewSpans` (still re-exported from `entrypoints.ts`), `MAX_FILES_PER_DIR` and `SCAN_ROWS`.

- [ ] **Step 1: Write the failing test.** A fixture with `src/main.ts` making 3 top-level calls, and a test file making 5. Assert that `rankEntryFiles(cg, 5, () => null).items[0].node.filePath === 'src/main.ts'` and that no item is a test file.
- [ ] **Step 2: Run it; it fails** (module missing).
- [ ] **Step 3: Move the code.** `executableFiles` in `entrypoints.ts` calls `rankEntryFiles(cg, limit, (p, n) => readIndexedFileText(cg, cg.getProjectRoot(), p, n))`.
- [ ] **Step 4: Run** the new test plus `__tests__/ui-entrypoints-api.test.ts __tests__/swiftui-viewer-noise.test.ts __tests__/ui-server-api.test.ts`. Expected: all pass, with no changes to the existing files.
- [ ] **Step 5: Commit** `refactor(graph): entry-file ranking lives in src/graph`, then run the full `npm test`.

### Task 3: Recognise a structure query and render the section

**Files:**
- Create: `src/mcp/explore-structure.ts`
- Test: `__tests__/explore-structure.test.ts`

**Interfaces:**
- Consumes `computeProjectMap`, `pickDefaultView`, `rankEntryFiles`, `DocStore` (`fileByPath`, `sectionsOf`), `isProseQuery` and `validatePathWithinRoot`.
- Produces:
  - `STRUCTURE_HEADER = '**Project structure**'` and `STRUCTURE_MAX_CHARS = 1500`;
  - `isStructureQuery(query: string): boolean`, per Ruling 1;
  - `buildStructureSection(cg: ProjectMap, projectRoot: string, docs: DocStore | null): string | null`, which returns `null` when there are fewer than 2 non-test modules;
  - `resetStructureCache()`.
- **Section layout, exactly in this order:**
  - `STRUCTURE_HEADER`;
  - up to 8 lines `- `dir/` — N files, Language — <role>` (the role from the README, cut to 80 chars; omitted when absent), non-test modules by file count;
  - `Depends on:` then up to 8 ``a` → `b`` links by `declared` descending (declared > 0 only);
  - `Entry points:` with up to 5 entry files, plus `; N routes (framework, …)` when there are routes;
  - `Circular imports: N groups, e.g. `a.ts` ↔ `b.ts`` only when there are any.
- Hard cap at `STRUCTURE_MAX_CHARS`, cut at a line boundary. The output is deterministic (every list sorted with a tie-break on path).

- [ ] **Step 1: Write the failing tests.**
  - `isStructureQuery`: true for `how is this project structured`, `architecture overview`, `where do I start`; false for `why is there a daemon`, `overview of parseConfig and loadEnv`, `README.md overview`, `src/app.ts layout`.
  - On a fixture with `src/api/README.md` titled `# HTTP handlers`, the section contains `src/api/` and `HTTP handlers`, a `Depends on:` line with `src/api` → `src/db`, an `Entry points:` line naming `src/main.ts`, and is at most 1,500 chars.
  - A circular-import fixture shows `Circular imports: 1 group`.
  - A one-directory fixture returns `null`.
  - With the doc tables dropped, the section has no role and does not throw.
  - Two calls return the same string.
- [ ] **Step 2: Run them; they fail** (module missing).
- [ ] **Step 3: Implement.** Cache keyed like `buildMap`'s: `[projectRoot, lastIndexedAt, edgeCount, fileCount]`, size 8. Take `stats` as an argument from the caller so `getStats` runs once per explore call.
- [ ] **Step 4: Run the tests;** they pass.
- [ ] **Step 5: Commit** `feat(explore): describe the project's layout from the index`.

### Task 4: Put the section first in a structure query's answer

**Files:**
- Modify: `src/mcp/tools.ts` (`exploreWithDocs` path, and `handleExplore` gains `heldToChars?: number`)
- Test: `__tests__/explore-structure-e2e.test.ts`

**Interfaces:**
- Consumes `isStructureQuery` and `buildStructureSection` (Task 3).
- `handleExplore(args, namedSizing = true, heldToChars?: number)`. When `heldToChars` is set, the budget becomes `heldTo(budget, max(MIN_EXPLORE_CAP_CHARS, heldToChars))` after the env cap, and only if smaller.

- [ ] **Step 1: Write the failing tests.**
  - On a fixture of about 30 files in 4 directories:
    - the `architecture overview` answer starts with `**Project structure**`;
    - its length is at most `min(round(1.5 × budget), 25000)`;
    - every `Depends on` arrow names directories that exist.
  - **Byte-identical to `PROJECTMAP_EXPLORE_STRUCTURE=0` for:**
    - a one-name query;
    - an anchored query with a structure word (`overview of parseConfig and loadEnv`);
    - a pinned file;
    - a named doc file;
    - `why is there a daemon`.
  - The structure query with `PROJECTMAP_EXPLORE_STRUCTURE=0` has no section.
  - `getStats` is called once per structure-query call (spy, as in Phase 3).
  - On a 600-file generated fixture (tier ≥ 2), a structure query still shows the section (the Ruling 2 guard).
- [ ] **Step 2: Run them; they fail.**
- [ ] **Step 3: Implement.**
  - In the explore wrapper: when the switch is on and `isStructureQuery(raw)` holds, build the section first and call `handleExplore(args, true, budget − section.length − 2)`.
  - Prepend `section + '\n\n'` after the answer's first line when that line is `**Exploration: …**`; otherwise prepend it to the whole text.
  - Then apply the Docs step as before, which measures headroom on the combined text.
  - Update the emission's `responseBytes`.
  - Any throw from the section keeps the plain answer.
- [ ] **Step 4: Run the tests.** They pass. Then run `npx vitest run __tests__/explore-*.test.ts __tests__/explore-named-sizing.test.ts`; all pass.
- [ ] **Step 5: Run the full `npm test`.** Expected: 0 failures beyond the 2 expected ones. Commit `feat(explore): a question about the project's layout opens with its structure`.

### Task 5: Instructions, changelog, measurement

**Files:**
- Modify: `src/mcp/server-instructions.ts` (one sentence: a broad question such as "architecture overview" opens with the project's structure), `CHANGELOG.md` (one New Features bullet under [Unreleased], followed by a blank line)
- Modify: the server-instructions snapshot test, if one pins the text.

- [ ] **Step 1: Edit both files.** Run `npx vitest run __tests__/server-instructions*.test.ts`; it passes.
- [ ] **Step 2: Sweep.**
  - Create a fresh baseline worktree of `93a856b`.
  - Add 6 structure questions per project to the sweep question set (the Ruling 1 phrases) and re-run:
    - A: switch off equals the baseline, for all questions;
    - B: answers differ only for structure questions;
    - C: 0 named definitions lost, and no new "No relevant code found".
  - Record section timing on the largest sweep project; it must be under 300 ms when the cache is cold.
- [ ] **Step 3: Run `npm run gate`.** Expected: PASS, with no change to the GRAPH check.
- [ ] **Step 4: Commit** `docs: tell agents explore opens a layout question with the project's structure`.
