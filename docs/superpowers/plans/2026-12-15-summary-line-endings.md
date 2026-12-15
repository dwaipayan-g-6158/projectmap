# Summaries survive a line-ending flip: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `projectmap summarize` re-stamps a stored summary whose file differs from it only in line endings (CRLF/LF), with no model call, instead of writing it again.

**Architecture:** One exported function, `reconcileLineEndings`, in `src/summaries/summarize.ts` compares each stored file row with the file's text in both line-ending forms and rewrites the row's hash, then does the same for the directory rows above. `summarizeCommand` calls it before it plans. Explore and the engine are untouched.

**Tech Stack:** TypeScript, `node:sqlite` through `SummaryStore`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-summary-line-endings-design.md`

## Global Constraints

- The engine is untouched: no change to `hashContent` or to the five other readers of `files.content_hash`; no schema change; nothing new is sent to the model.
- `src/summaries/` must not import the engine (`../extraction`): the hash is a local helper in `fresh.ts`, pinned equal to `hashContent` by a test.
- Explore is unchanged: it never opens a file to judge a summary, and its answers are byte-identical when no summary is stale.
- Only inputs of kind `code` and `prose` are re-stamped; `config` and `outline` inputs are not.
- A file is re-stamped only when `sha256(text)` equals the input's hash (index and disk agree) and `sha256` of the text with CRLF made LF, or with every LF made CRLF, equals the stored hash.
- Re-stamping needs `PROJECTMAP_SUMMARIES=1` (it runs after the command's on-switch check), is skipped by `--force`, and `--dry-run` writes nothing.
- Report line, verbatim: `Re-stamped N file(s) and M directory(ies): only their line endings changed, no model call.`
- Repo rules: no `git push`, `git tag` or `npm publish`; no version bump; no CHANGELOG entry (`projectmap summarize` is itself unreleased). End commit messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

Each line is pinned by a test in the task named.

- A file that was edited and also flipped in the same step must not be re-stamped (Task 1).
- A file whose old text had mixed endings, so neither form matches the stored hash, falls through to a model call (Task 1).
- A file that starts with a BOM is re-stamped like any other (Task 1).
- A second run finds nothing left to re-stamp (Task 1, Task 3).
- A stored row for a file no longer in the run neither blocks nor is touched by its directory's re-stamp (Task 2).

---

### Task 1: The hash helper and the file pass

**Files:**
- Modify: `src/summaries/fresh.ts` (add `sha256Hex`)
- Modify: `src/summaries/summarize.ts` (add `LineEndingReconcile`, `reconcileLineEndings` with the file pass only)
- Create: `__tests__/summarize-line-endings.test.ts`

**Interfaces:**
- Produces:
  - `sha256Hex(text: string): string` in `fresh.ts`.
  - `interface LineEndingReconcile { files: string[]; dirs: string[] }` and `reconcileLineEndings(inputs: SummaryInput[], store: SummaryStore, opts: { write: boolean }): LineEndingReconcile` in `summarize.ts`. `files` lists the paths whose rows were (or, with `write: false`, would be) re-stamped. `dirs` is always `[]` until Task 2.

- [ ] **Step 1: Write the failing tests** in `__tests__/summarize-line-endings.test.ts`. Copy the `store()` temp-store helper and the `afterEach` cleanup from `__tests__/summarize-run.test.ts`. Fixtures:

```ts
const LF = 'export const a = 1;\nexport const b = 2;\n';
const CRLF = LF.replace(/\n/g, '\r\n');
const real = (p: string, text: string, kind: SummaryInput['sourceKind'] = 'code'): SummaryInput =>
  ({ path: p, sourceKind: kind, sourceHash: sha256Hex(text), text, estTokens: 1 });
const row = (target: string, hash: string): SummaryRow =>
  ({ target, kind: 'file', text: 'Stored words.', sourceHash: hash, model: 'm', createdAt: 1 });
```

  Tests, in one `describe('reconcileLineEndings')` (each is a few lines; the assertions are the point):
  - `re-stamps a file that only changed from LF to CRLF`: put `row('src/a.ts', sha256Hex(LF))`; `reconcileLineEndings([real('src/a.ts', CRLF)], s, { write: true })` gives `files` equal to `['src/a.ts']`, and `s.get('src/a.ts','file')` `toMatchObject({ sourceHash: sha256Hex(CRLF), text: 'Stored words.', model: 'm', createdAt: 1 })`.
  - `re-stamps the reverse flip, CRLF to LF`.
  - `leaves a file that was really edited, even when it was also flipped`: stored LF; input is `CRLF.replace('1', '9')`; `files` is `[]` and the stored hash is unchanged.
  - `leaves a file whose index hash does not match its text`: `{ ...real('src/a.ts', CRLF), sourceHash: 'index-is-behind' }` against a stored LF hash gives `files: []`.
  - `leaves a file whose old text had mixed endings`: stored `sha256Hex('a\r\nb\n')`, input text `'a\nb\n'` gives `files: []`.
  - `re-stamps a file that starts with a BOM`: `'\uFEFF' + LF` stored, `'\uFEFF' + CRLF` input.
  - `re-stamps prose, never config or outline`: three inputs of kinds `prose`, `config`, `outline`, each with a flip-shaped stored row (the config and outline inputs' `text` is irrelevant to their hash, so give them `sourceHash: sha256Hex(CRLF)` and `text: CRLF`); only the `prose` path is in `files`.
  - `with write: false it reports and changes nothing`: `files` is `['src/a.ts']`, and the stored row is byte-identical afterwards.
  - `a second call finds nothing`: after a `write: true` call, the same call returns `files: []`.
  - `sha256Hex equals hashContent`: import `hashContent` from `'../src/extraction'` and compare on `'é\r\n日本\n'` and on `LF`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run __tests__/summarize-line-endings.test.ts`
Expected: FAIL, `sha256Hex` and `reconcileLineEndings` are not exported.

- [ ] **Step 3: Implement `sha256Hex` in `src/summaries/fresh.ts`** (sha256 of the UTF-8 string, hex; `createHash` is already imported there).

- [ ] **Step 4: Implement `reconcileLineEndings` (file pass) in `src/summaries/summarize.ts`** with the signature above. For each input of kind `code` or `prose` that has a stored `file` row with a different hash, apply the two conditions in Global Constraints. The LF form is `text.replace(/\r\n/g, '\n')`; the CRLF form is `text.replace(/\r?\n/g, '\r\n')`. Collect the paths; when `opts.write`, `store.put({ ...row, sourceHash: input.sourceHash })` for each. Return `{ files, dirs: [] }`.

- [ ] **Step 5: Run to verify they pass**

Run: `npx vitest run __tests__/summarize-line-endings.test.ts`
Expected: all tests in the file PASS.

- [ ] **Step 6: Commit**

```bash
git add src/summaries/fresh.ts src/summaries/summarize.ts __tests__/summarize-line-endings.test.ts
git commit -m "feat(summaries): re-stamp a file summary whose text differs only in line endings"
```

---

### Task 2: The directory pass

**Files:**
- Modify: `src/summaries/summarize.ts` (extend `reconcileLineEndings`)
- Test: `__tests__/summarize-line-endings.test.ts`

**Interfaces:**
- Consumes: Task 1's `reconcileLineEndings` and `LineEndingReconcile`; in `summarize.ts`, `directoriesOf(paths)` (deepest first) and `childRows(dir, store, fileSet, dirSet)`; from `fresh.ts`, `dirSourceHash` and `childName`.
- Produces: `dirs` now lists the directories re-stamped (or that would be), deepest first.

- [ ] **Step 1: Write the failing tests.** Add the `fake()` recording client and `OPTS` from `summarize-run.test.ts`. A helper `firstRun(texts)` runs `runSummaries` over `src/a.ts`, `src/lib/b.ts` and `README.md` (built with `real()` from LF texts) so the store holds six consistent rows. Then, with the same three texts in CRLF:
  - `re-stamps the directories above flipped files, and the next run makes no call`: `reconcileLineEndings` gives `files` of length 3 and `dirs` equal to `['src/lib', 'src', '.']`; `runSummaries` with a fresh `fake()` makes 0 calls and every `text` is unchanged.
  - `a directory already stale before the flip is still summarized`: before the flip put `src/lib`'s dir row back with `sourceHash: 'old'`. After reconcile, `dirs` is `[]` and a run's calls start with `['Directory: src/lib', 'Directory: src', 'Directory: .']` (compare the first lines of the prompts as `summarize-run.test.ts` does).
  - `a really changed file keeps its directories to be summarized`: edit `src/lib/b.ts`'s text as well as flipping all three. `files` is `['src/a.ts', 'README.md']`; a run's calls, by first line, are `['Path: src/lib/b.ts', 'Directory: src/lib', 'Directory: src', 'Directory: .']`.
  - `a stored row for a file no longer in the run does not block its directory`: after the first run put a file row for `src/gone.ts` (any hash); `dirs` still contains `'src'` after the flip, and the `src/gone.ts` row is untouched.
  - `with write: false the directories are reported and no row changes`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run __tests__/summarize-line-endings.test.ts`
Expected: the new tests FAIL (`dirs` is `[]`); Task 1's tests still PASS.

- [ ] **Step 3: Implement the directory pass.** Keep a map from row key (kind plus target) to the hash each row will carry; the file pass sets the re-stamped files' new hashes there. If no file was re-stamped, return at once. Then, for each directory of `directoriesOf(fileSet)` that has a stored dir row, deepest first: take its children with `childRows`; compute the hash of those rows as stored and the hash of them under the new-hash map (both through `dirSourceHash` with `childName`, as `dirHashOf` does). If the directory's stored hash equals the first and the second differs, record the new hash for it and add it to `dirs`. Writing happens last, only with `opts.write`: `store.put({ ...row, sourceHash })` for every recorded file and directory.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run __tests__/summarize-line-endings.test.ts __tests__/summarize-run.test.ts`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/summaries/summarize.ts __tests__/summarize-line-endings.test.ts
git commit -m "feat(summaries): re-stamp the directories above re-stamped files"
```

---

### Task 3: Wire it into the command, pin it end to end, document it

**Files:**
- Modify: `src/summaries/command.ts`
- Modify: `AGENTS.md` (the `src/summaries/` paragraph)
- Test: `__tests__/summarize-command.test.ts`, `__tests__/explore-summaries.test.ts`

**Interfaces:**
- Consumes: `reconcileLineEndings(inputs, store, { write })` from Task 2.
- Produces: the report line and the dry-run note below.

- [ ] **Step 1: Write the failing command tests** in a new `describe('summarizeCommand after a line-ending flip')` at the end of `__tests__/summarize-command.test.ts`, with its own temp project (indexed in `beforeAll` like the file's existing one: `src/a.ts` and `README.md`, LF) and a `flip(crlf: boolean)` helper that rewrites both files in that form and runs `ProjectMap.openSync(dir)`, `await cg.sync()`, `cg.close()`. A first `summarizeCommand(dir, { yes: true }, ...)` in `beforeAll` writes the summaries. Then, in order:
  - `a flip is re-stamped with no model call`: `flip(true)`; `summarizeCommand(dir, { yes: true }, d.deps)`; `d.calls()` is 0 and `d.made()` is 0; the output contains `Re-stamped 2 file(s) and 2 directory(ies): only their line endings changed, no model call.` and `Nothing to summarize: every summary is up to date.`. This also proves the helper hash equals the index's for a code file and a doc file.
  - `a second run has nothing to re-stamp`: same call; output has no `Re-stamped`.
  - `--dry-run says what a real run would re-stamp and writes nothing`: `flip(false)`; open the store, take `store.all()`, run `{ dryRun: true }`; the output matches `/2 file\(s\) differ from their summary only in line endings/` and `store.all()` is deeply equal to before.
  - `--force does not re-stamp, it summarizes everything again`: still in the stale state from the previous test, `{ force: true, yes: true }` makes 4 client calls and prints no `Re-stamped`.

- [ ] **Step 2: Write the failing explore test** in `__tests__/explore-summaries.test.ts`, inserted after `shows a fresh file summary in a Docs entry` and before `hides a summary once its file changes`: `after a line-ending flip and a re-stamp, the summaries show again`. Rewrite `README.md` and `src/billing/charge.ts` with CRLF endings; `await cg.sync()`; expect the Docs summary text and the `Takes and returns customer money.` structure summary to be gone from `explore(DOCS_Q)` and `explore(STRUCTURE_Q)`. Then call `reconcileLineEndings(selectSummaryInputs(cg, cg.getDocStore(), dir).inputs, store, { write: true })` through `withStore` and expect both summaries back (the Docs one as `LABEL + ' Explains what the shop does.'`).

- [ ] **Step 3: Run to verify they fail**

Run: `npx vitest run __tests__/summarize-command.test.ts __tests__/explore-summaries.test.ts`
Expected: the four command tests FAIL (no re-stamp line, the client is called). The explore test already PASSES, because it calls `reconcileLineEndings` directly: it pins the end-to-end claim that explore shows the summaries again, not the command wiring. Existing tests PASS.

- [ ] **Step 4: Wire the command in `src/summaries/command.ts`.** Right after the store is opened, `restamp = opts.force ? { files: [], dirs: [] } : reconcileLineEndings(inputs, store, { write: !opts.dryRun })`. When not a dry run and `restamp.files.length > 0`, print the report line from Global Constraints before the `Model:` line. When a dry run and the count is above 0, print, right after the `About … tokens` line: `N file(s) differ from their summary only in line endings; a real run re-stamps them with no model call, so it plans fewer than the figures above.`

- [ ] **Step 5: Document.** Append to the `src/summaries/` paragraph of `AGENTS.md`: ``projectmap summarize` re-stamps, with no model call, a summary whose file differs from it only in line endings (`reconcileLineEndings`): the index hashes the text as written, so a CRLF/LF flip would otherwise make every summary stale.`

- [ ] **Step 6: Run to verify they pass, then the wider checks**

Run: `npx vitest run __tests__/summarize-line-endings.test.ts __tests__/summarize-command.test.ts __tests__/summarize-run.test.ts __tests__/explore-summaries.test.ts __tests__/summary-select.test.ts __tests__/summary-store.test.ts __tests__/lazy-engine.test.ts`
Expected: all PASS.

Run: `npm run build`, then `node dist/bin/projectmap.js sync` and `node dist/bin/projectmap.js summarize --dry-run` in this repo.
Expected: build succeeds; the dry run prints no line-ending note. A false positive would show here, because this repo's summaries match the index except for the files this work added or edited, which are the only ones planned.

Run: `npm test`, then `npm run gate`.
Expected: `npm test` passes except the two known failures: the `ui-server-api` "engine's own busiest symbol" threshold test, and `mcp-daemon` "two invocations share ONE detached daemon" if it times out (it passes alone). The gate passes with `expected.json` unchanged.

- [ ] **Step 7: Commit**

```bash
git add src/summaries/command.ts AGENTS.md __tests__/summarize-command.test.ts __tests__/explore-summaries.test.ts
git commit -m "feat(summaries): summarize re-stamps line-ending-only changes before it plans"
```
