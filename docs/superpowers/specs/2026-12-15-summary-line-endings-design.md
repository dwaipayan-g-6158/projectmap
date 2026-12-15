# Summaries survive a line-ending flip

Date: 2026-12-15. Status: awaiting approval. Size: small change (about 60 lines of product code, tests first).

## Why

A summary is fresh only while the hash it was written from equals the index's `content_hash`. That hash is the sha256 of the file's text, line endings included. On this Windows checkout (`core.autocrlf=true`, 1,723 working files CRLF and 710 LF) a checkout, stash or reset rewrites line endings without changing a line of content. After one such flip a `projectmap sync` made 519 of 828 file summaries stale, and the re-run cost about 10 minutes of plan time and 6.4M input tokens. For 398 of the 402 stale code summaries the stored hash was exactly the hash of the current file with LF endings; only 4 had changed. Docs were not re-checked (the stale state was overwritten by the paid run).

A flip in line endings should cost no model call.

## Goals

- After a flip and a `projectmap sync`, `projectmap summarize` re-stamps the affected rows with the index's new hash and makes no model call, and says how many it re-stamped.
- A file whose content really changed is still summarized again.
- Explore is unchanged: it never opens a file to judge a summary, and its answers stay byte-identical when no summary is stale.

## Non-goals and anti-goals

- No change to `hashContent` or to anything else the engine hashes. Five other places re-hash raw file text against `files.content_hash` (`graph/file-drift.ts`, `mcp/answer-freshness.ts`, `ui-server/api/source.ts`, `mcp/explore-docs.ts`, `mcp/tools.ts`) and `mcp-stale-slice.test.ts` pins their parity with it.
- No schema change, no new column, no change to what is sent to the model.
- Not an anti-goal to avoid but to name: explore still hides the affected summaries between a flip and the next `projectmap summarize`. Making that gap vanish needs explore to read files (rejected, see B) or the engine to hash differently (rejected, see A).
- Config files and outline-only files (code over 200 KB) are not re-stamped. Their summary input is not the file's text (key names from the index, an outline from the index), so there is nothing here to compare. They are summarized again as today.

## Approaches

- **A. Normalize line endings in `hashContent`.** Fixes the cause at the root. Every existing index sees every file as changed once (full re-parse), the five sites above must change in lockstep, and it is the widest change. Rejected.
- **B. Summaries keep their own line-ending-neutral hash and explore reads each file to check it.** No engine change, but a whole-project question would open hundreds of files (a directory is fresh only if every child file is) and explore stops being light. Rejected.
- **C. `projectmap summarize` re-stamps rows whose text differs only in line endings. Chosen.** Explore and the engine are untouched.

## Design (C)

One exported function in `src/summaries/summarize.ts`:

`reconcileLineEndings(inputs, store, { write })` returns `{ files: string[]; dirs: string[] }`.

1. **Files.** For each input of kind `code` or `prose` (the only kinds whose `text` is the file's own text) with a stored row whose hash differs from the input's: re-stamp it when all of these hold.
   - `sha256(text)` equals the input's hash. This says the index and the disk agree; if they do not, the user should `sync` first and the row is left alone.
   - `sha256(text with CRLF made LF)` or `sha256(text with every LF made CRLF)` equals the stored hash. Both directions, because a flip can go either way.
   - The row then keeps its text, model and date, and takes the input's hash.
2. **Directories**, deepest first. A directory row is re-stamped when its stored hash equals the hash of its children's rows as they were before the re-stamps (so it was fresh until the flip), and the hash of those rows after differs. A directory that was already stale for another reason is left alone and is summarized again as today. Children are taken as `childRows` takes them: only paths in the current run.
3. **Where it runs.** In `summarizeCommand`, after the on-switch check and before the plan, so that a run with nothing else to do ends with "Nothing to summarize" instead of calls. Skipped with `--force`. It makes no model call and sends nothing, so it needs no confirmation.
4. **Report.** `Re-stamped N file(s) and M directory(ies), no model call: the files changed only in line endings. A directory with another change is still summarized below.` (Softened after review: a directory above a really changed file is stamped here and then rewritten by the run, so "only their line endings changed" overstated it.)
5. **`--dry-run`** writes nothing (`write: false`) and prints how many it would re-stamp, with a note that the plan above counts them and a real run will not. The plan stays an upper bound: the dry run's estimate is not recomputed.

The sha256 is a small helper in `src/summaries/fresh.ts`, not an import of `hashContent`: summaries must not load the engine (`__tests__/lazy-engine.test.ts`). A test pins that it equals `hashContent` for code and for a prose file, as the readers' parity is pinned elsewhere.

## Tests (written first, each failing for the right reason)

`__tests__/summarize-line-endings.test.ts`:
- LF-hashed row, CRLF text and CRLF index hash: re-stamped, then a run makes zero calls.
- The reverse flip.
- A real edit: not re-stamped, summarized again.
- Index hash disagrees with the disk text: not re-stamped.
- Directory rows follow their files and are not rewritten; a directory already stale before the flip is still summarized.
- Config and outline inputs are not re-stamped.
- `write: false` changes nothing and returns the counts.
- The helper hash equals `hashContent` for a code file and a prose file.

`__tests__/summarize-command.test.ts`: after a flip, `--yes` prints the re-stamp line and "Nothing to summarize", with zero client calls; a dry run prints its note and leaves the store unchanged.

`__tests__/explore-summaries.test.ts`: after re-stamping, the same summaries show as before the flip.

Then: the six summaries test files, the full suite, `npm run gate` (not expected to move: summaries are outside it).

## Calls made without asking (change any of them)

- Re-stamp needs `PROJECTMAP_SUMMARIES=1` like any non-dry run, although it sends nothing, to keep one switch.
- The index-agrees-with-disk check (item 1) is stricter than the existing run, which pairs the index hash with disk text unchecked.
- The dry-run plan is an upper bound rather than recomputed.
- One sentence added to the `src/summaries/` paragraph of `AGENTS.md`; no CHANGELOG entry, because `projectmap summarize` is itself unreleased.
