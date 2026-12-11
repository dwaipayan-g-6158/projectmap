# Phase 1: Show the stored "why" (doc comments) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Every task is test-first (superpowers:test-driven-development).

**Goal:** `projectmap_explore` and `projectmap_node` show the doc comments the index already stores, so an answer carries the author's stated intent next to the code.

**Architecture:** Doc comments are already extracted into `nodes.docstring`, but explore slices each symbol from `node.startLine` — the declaration (or decorator) line — so the comment above it is never printed. We add one pure helper that finds where a symbol's leading doc comment starts in the file's lines, and use it in the three render paths that build a symbol's line range. `projectmap_node` stops dropping docstrings ≥ 200 chars. No schema, extraction or graph change.

**Tech Stack:** TypeScript, Vitest (real temp dirs + real SQLite, no mocks), Node ≥ 22.12.

**Spec:** `docs/plans/2026-12-11-whole-project-understanding.md` (Phase 1).

## Global Constraints

- No change to `src/extraction/`, `src/db/`, `schema.sql`, `EXTRACTION_VERSION`: the gate's GRAPH check must stay unchanged.
- A named definition must never be dropped to make room for a comment (AGENTS.md "Explore budget"; `explore-named-sizing.test.ts`, `explore-named-symbol-render.test.ts` stay green).
- Explore output must never tell the agent to "use Read"; responses stay success-shaped (no `isError`).
- Comment lines are rendered as real source lines with their real line numbers (`<n>\t<line>`), never as injected text — the agent edits from these lines.
- Split source on `/\r?\n/` in new tests (Windows checkouts may be CRLF).
- Tests create temp dirs with `fs.mkdtempSync` and remove them in `afterAll`/`afterEach`.

## Review Focus

1. A file-header license or a commented-out code block separated from the symbol by a blank line must not be pulled in — the scan stops at the first blank line (Task 1 test `stops at a blank line`).
2. A symbol with no stored docstring keeps its exact old range, so answers for undocumented code are byte-identical (Task 1 test `returns startLine when docstring is empty`; Task 2 test `undocumented symbol renders exactly as before`).
3. A huge doc comment (generated API docs, > 40 lines) must not eat the per-file budget — the range is not extended (Task 1 test `does not extend past 40 lines`).
4. Rust `#[attr]` / Java-TS `@Decorator` lines between the comment and the declaration: comment still found, attribute lines kept (Task 1 test `steps over attribute lines`).
5. `#include` / `#define` / `#!` / `#[` are not comments: a C macro line directly above a function is not swallowed (Task 1 test `does not treat preprocessor lines as comments`).

---

## File Structure

- Create `src/mcp/doc-comment-span.ts` — one pure function, no I/O; used by both `tools.ts` and `explore-one-symbol.ts`.
- Modify `src/mcp/tools.ts` — cluster path range builder (~line 7294), per-symbol view (~6945 and ~6972), `formatNodeDetails` (~9751).
- Modify `src/mcp/explore-one-symbol.ts` — `definitionSource` (~664).
- Create `__tests__/doc-comment-span.test.ts`, `__tests__/explore-doc-comments.test.ts`.

---

### Task 1: `leadingDocCommentStart` helper

**Files:**
- Create: `src/mcp/doc-comment-span.ts`
- Test: `__tests__/doc-comment-span.test.ts`

**Interfaces:**
- Produces: `export function leadingDocCommentStart(lines: readonly string[], node: { startLine: number; docstring?: string | null }): number` — 1-based line where the doc comment directly above `node.startLine` begins, or `node.startLine` when there is none / it doesn't qualify. `lines` is the file split into lines (index 0 = line 1).
- Produces: `export const MAX_DOC_COMMENT_LINES = 40`.

- [ ] **Step 1: Write the failing tests** (`describe('leadingDocCommentStart')`), each building `lines` from a template string split on `/\r?\n/`:
  - `includes a JSDoc block`: `/**\n * Retries because the API rate-limits.\n */\nexport function fetchAll() {}` with `{startLine: 4, docstring: 'Retries because…'}` → `1`.
  - `includes // line comments (Go, TS, Rust ///)`: three `//`/`///` lines then `func X() {}` at line 4 → `1`.
  - `includes # comments (Python, Ruby)`: two `# …` lines then `def f():` at 3 → `1`.
  - `returns startLine when docstring is empty`: same JSDoc input with `docstring: undefined` → `4`; with `''` → `4`.
  - `stops at a blank line`: `// License\n\n// Explains f\nfunction f(){}` startLine 4 → `3`.
  - `steps over attribute lines`: `/// Doc\n#[derive(Debug)]\nstruct S;` startLine 3 → `1`; `/** Doc */\n@Injectable()\nclass S {}` startLine 3 → `1`. And attribute with no comment above: `#[derive(Debug)]\nstruct S;` startLine 2 → `2`.
  - `does not treat preprocessor lines as comments`: `#define X 1\nint f(){}` startLine 2, docstring `'x'` → `2`; same for `#include <a.h>` and `#!/usr/bin/env node`.
  - `does not extend past 40 lines`: 41 `// x` lines then a function at 42 → `42`; 40 lines then function at 41 → `1`.
  - `startLine 1 or invalid` → returns startLine unchanged.

- [ ] **Step 2: Run and see them fail**
  Run: `npx vitest run __tests__/doc-comment-span.test.ts` — Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `leadingDocCommentStart` in `src/mcp/doc-comment-span.ts`.
  Approach: return `startLine` unless `docstring?.trim()`. Walk upward from `startLine - 1`. Skip lines whose trimmed text starts with `@` or `#[` (attributes) without counting them as comment. A comment line matches `/^(\/\/|\/\*|\*|--|#(?![!\[a-zA-Z]))/` on its trimmed text (so `# x`, `##`, `#` alone match; `#define`, `#include`, `#!`, `#[` don't). Stop at a blank line or a non-comment, non-attribute line. If no comment line was found return `startLine`; if the comment block (first comment line → startLine-1) exceeds `MAX_DOC_COMMENT_LINES` return `startLine`; else return the first comment line. (Python body docstrings are inside the body already — nothing to do for them.)

- [ ] **Step 4: Run tests** — Expected: PASS. Also `npx tsc --noEmit -p .` — Expected: no errors.

- [ ] **Step 5: Commit** — `git add src/mcp/doc-comment-span.ts __tests__/doc-comment-span.test.ts && git commit -m "feat(explore): find a symbol's leading doc comment span"`

---

### Task 2: Explore renders the doc comment above each symbol it shows

**Files:**
- Modify: `src/mcp/tools.ts` — the `ranges` builder in the cluster path (`start: n.startLine, end: n.endLine, … definition: true`, ~7294); per-symbol view `const range = { start: n.startLine, … }` (~6945) and the full-body push `fileLines.slice(n.startLine - 1, end)` / `range: { start: n.startLine, end }` (~6970-6973); the body-cost sum for `namedBodyChars` (~6855) uses the same start.
- Modify: `src/mcp/explore-one-symbol.ts` — `definitionSource`: `start` (~665).
- Test: `__tests__/explore-doc-comments.test.ts`

**Interfaces:**
- Consumes: `leadingDocCommentStart(lines, node)` from Task 1. `tools.ts` already has `fileLines` in scope at each site; `definitionSource` has `lines`.
- Leave unchanged: `wantedFrom` (~6833, the completeness check keys on the definition line), the signature-only branch (~6988), the anchored-envelope opening lines (~7314), `namedSymbolsShown`/`showsEveryNamedSymbol` (they check the definition's first line, which stays inside the widened range).

- [ ] **Step 1: Write the failing tests.** Fixture built in `beforeAll` in a temp dir (pattern: `__tests__/explore-named-symbol-render.test.ts` — `ProjectMap.initSync(dir)`, `await cg.indexAll()`, `new ToolHandler(cg).execute('projectmap_explore', { query })`):
  - `src/billing.ts`: `/**\n * Charges in cents because the payment API rejects fractional amounts.\n */\nexport function chargeCustomer(id: string, cents: number) { return applyCharge(id, cents); }` plus an undocumented `export function applyCharge(id: string, cents: number) { return cents; }` and an undocumented `export function refund(id: string) { return applyCharge(id, -1); }`.
  - `app/jobs.py`: `# Runs nightly; the warehouse locks tables during the day.\ndef sync_warehouse():\n    return 1`.
  Tests:
  - `one-symbol answer shows the JSDoc`: query `chargeCustomer` → response contains `1\t/**` and `2\t * Charges in cents because the payment API rejects fractional amounts.`
  - `anchored multi-symbol answer shows the JSDoc`: query `chargeCustomer applyCharge` → contains `2\t * Charges in cents`.
  - `python # comment shown`: query `sync_warehouse` → contains `1\t# Runs nightly; the warehouse locks tables during the day.`
  - `undocumented symbol renders exactly as before`: query `refund` → response's first rendered source line for `refund` is its own declaration line (no extra line above it).
  - `named definitions still shown`: query `chargeCustomer applyCharge refund` → every one of the three declaration lines appears as `<n>\t`.

- [ ] **Step 2: Run** `npx vitest run __tests__/explore-doc-comments.test.ts` — Expected: the three "shows" tests FAIL (comment lines absent); the other two PASS.

- [ ] **Step 3: Implement** — at each listed site replace the symbol's start line `n.startLine` with `leadingDocCommentStart(fileLines, n)` (in `definitionSource`: `Math.max(1, Math.min(leadingDocCommentStart(lines, def), end))`). Leave the `end` side and every other use of `startLine` untouched.

- [ ] **Step 4: Run** the new file plus the explore guards:
  `npx vitest run __tests__/explore-doc-comments.test.ts __tests__/explore-named-sizing.test.ts __tests__/explore-named-symbol-render.test.ts __tests__/explore-one-symbol.test.ts __tests__/explore-output-budget.test.ts __tests__/explore-reservation-invariant.test.ts __tests__/explore-displacement-guard.test.ts`
  Expected: all PASS. A budget test that now fails because a fixture's symbol has a doc comment is a real signal — inspect it; adjust the assertion only if the named definitions are all still shown and the overrun is the comment lines.

- [ ] **Step 5: Commit** — `git commit -am "feat(explore): show each symbol's doc comment with its source"` (plus the new test file via `git add`).

---

### Task 3: `projectmap_node` shows the full docstring

**Files:**
- Modify: `src/mcp/tools.ts` `formatNodeDetails` (~9751-9753)
- Test: append to `__tests__/explore-doc-comments.test.ts` (same fixture; add `src/long-doc.ts` with a function whose JSDoc is 600 chars and one whose JSDoc is 3,000 chars).

**Interfaces:**
- Produces: `export const NODE_DOCSTRING_MAX_CHARS = 2000` in `tools.ts`.

- [ ] **Step 1: Failing tests** — call `execute('projectmap_node', { symbol })` with `PROJECTMAP_MCP_TOOLS` unset (handler-level call works regardless of the allowlist; if it doesn't, set `process.env.PROJECTMAP_MCP_TOOLS='explore,node'` in the test and restore it):
  - `shows a 600-char docstring whole`: response contains the docstring's last sentence.
  - `caps a 3000-char docstring at 2000 chars with an ellipsis`: response contains the first 100 chars, does not contain the last sentence, and contains `…`.
- [ ] **Step 2: Run** — Expected: both FAIL (docstring ≥ 200 is omitted today).
- [ ] **Step 3: Implement** — print the docstring when non-empty; if longer than `NODE_DOCSTRING_MAX_CHARS`, the first 2,000 chars + `…`.
- [ ] **Step 4: Run** the file + `npx vitest run __tests__/explore-one-symbol.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(node): show full docstrings up to 2,000 characters"`

---

### Task 4: Full verification and record

**Files:**
- Modify: `CHANGELOG.md` under `## [Unreleased]` → `### New Features`: one sentence — "`projectmap_explore` and `projectmap_node` now show the doc comment written above each function and class, so answers include why the code exists."
- Possibly modify: `scripts/regression/expected.json` (only per Step 3).

- [ ] **Step 1:** `npm run build` then `npm test`. Expected: same result as the Phase 0 baseline log (`scratchpad/phase0/test.log`) — any new failure is investigated, not excused.
- [ ] **Step 2:** `npm run gate`. Expected: GRAPH, SPEED, GROWTH pass. ANSWERS may flag "much longer" answers because comment lines were added.
- [ ] **Step 3:** If only ANSWERS length moved and every definition is still shown, run `npm run gate -- --update` and note in the commit message which projects' answers grew and that the growth is doc-comment lines. Any GRAPH change or lost definition is a bug — go back to Task 2.
- [ ] **Step 4:** Manual check on this repo: `node dist/bin/projectmap.js init` (in a temp copy, never the real checkout's `.projectmap` unless the user agrees) then `node dist/bin/projectmap.js explore "getExploreBudget getExploreOutputBudget"` — Expected: the JSDoc above both functions is in the output.
- [ ] **Step 5: Commit** — `git commit -am "docs(changelog): doc comments in explore and node answers"`
