/**
 * Where a project starts: the files that run something at module level, ranked
 * by how much they call and how far it reaches, tests left out and at most two
 * per directory.
 *
 * Rendered by the viewer's Entry points screen (`ui-server/api/entrypoints.ts`)
 * and by explore's Project structure section, so it lives here (AGENTS.md: a
 * derivation two callers render must live in `src/graph/`).
 */

import type { ProjectMap } from '../index';
import type { Node } from '../types';
import { isTestFile } from '../search/query-utils';

/** Reads an indexed file's text, at most `maxBytes`, or returns null. */
export type EntryFileReader = (relPath: string, maxBytes: number) => string | null;

/**
 * Ranked rows examined before the test filter and the per-directory cap run.
 *
 * Fixed rather than a multiple of `limit` so the same project answers with the
 * same rows whatever the caller asks for. It also means the `total` on the two
 * derived lists is a FLOOR — "at least this many" — because the tests it skips
 * are only recognisable in JavaScript (`isTestFile` reads directory shapes and
 * CamelCase suffixes that do not survive translation into SQL). That is the
 * honest reading, and the viewer prints the rows rather than the count.
 */
export const SCAN_ROWS = 400;

/**
 * At most this many executable files from any one directory.
 *
 * Without it a repo with twenty one-off scripts in `scripts/` answers "where do
 * I start" with twenty scripts, and the CLI everybody actually wants falls off
 * the end. Two keeps a directory represented without letting it own the list.
 */
const MAX_FILES_PER_DIR = 2;

/**
 * Files that do something on the way down, most first.
 *
 * Over-fetched before filtering, because the two things that shrink the list —
 * tests and the per-directory cap — are only knowable after the rows come back,
 * and a project whose noisiest module-level callers are all test files would
 * otherwise answer with an empty list.
 *
 * `readText` reads an indexed file (at most `maxBytes`), or returns null; the
 * caller decides how, so a disk read always goes through its own containment
 * check. `eligible` counts every non-test file the scan saw: a floor, never an
 * overstatement.
 */
export function rankEntryFiles(
  cg: ProjectMap,
  limit: number,
  readText: EntryFileReader
): { items: Array<{ node: Node; calls: number; reaches: number }>; eligible: number } {
  const ranked = withoutPreviews(cg, cg.getTopCallingFiles(SCAN_ROWS), readText);

  const kept: Array<{ node: Node; calls: number; reaches: number }> = [];
  const perDir = new Map<string, number>();
  let eligible = 0;

  for (const row of ranked) {
    if (isTestFile(row.filePath)) continue;
    eligible += 1;
    if (kept.length >= limit) continue;
    const dir = directoryOf(row.filePath);
    const taken = perDir.get(dir) ?? 0;
    if (taken >= MAX_FILES_PER_DIR) continue;
    const node = cg.getNode(row.nodeId);
    if (!node) continue;
    perDir.set(dir, taken + 1);
    kept.push({ node, calls: row.calls, reaches: row.reaches });
  }
  return { items: kept, eligible };
}

/** A Swift file read for its `#Preview` blocks, at most. */
const MAX_PREVIEW_SCAN = 1024 * 1024;

/**
 * The ranking with a Swift file's `#Preview { … }` calls taken out.
 *
 * A preview sits at the top level of a SwiftUI view's file, so its body's
 * constructions are module-level edges out of the file — and every view with
 * a preview ranked as "a file that runs something". A preview is Xcode's
 * canvas, never code the app runs. A file whose only module-level calls are
 * previews leaves the list; the rest are re-ranked on what is left.
 */
function withoutPreviews<T extends { nodeId: string; filePath: string; calls: number; reaches: number; score: number }>(cg: ProjectMap, rows: T[], readText: EntryFileReader): T[] {
  let adjusted = false;
  const out: T[] = [];
  for (const row of rows) {
    if (!row.filePath.endsWith('.swift')) {
      out.push(row);
      continue;
    }
    const text = readText(row.filePath, MAX_PREVIEW_SCAN);
    const spans = text && text.includes('#Preview') ? swiftPreviewSpans(text) : [];
    if (spans.length === 0) {
      out.push(row);
      continue;
    }
    const inPreview = cg
      .getOutgoingEdges(row.nodeId)
      .filter((e) => (e.kind === 'calls' || e.kind === 'instantiates') && e.line != null && spans.some(([from, to]) => e.line! >= from && e.line! <= to)).length;
    if (inPreview === 0) {
      out.push(row);
      continue;
    }
    adjusted = true;
    const calls = row.calls - inPreview;
    if (calls > 0) out.push({ ...row, calls, score: calls * (1 + row.reaches) });
  }
  if (adjusted) out.sort((a, b) => b.score - a.score || b.calls - a.calls || (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
  return out;
}

/**
 * The line spans (1-based, inclusive) of a Swift file's top-level
 * `#Preview { … }` macros, trailing closures included — WidgetKit's
 * `#Preview(as: .systemSmall) { … } timeline: { … }` is one preview.
 */
export function swiftPreviewSpans(text: string): Array<[number, number]> {
  const lines = text.split(/\r?\n/);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^#Preview\b/.test(lines[i]!)) continue;
    let depth = 0;
    let opened = false;
    let end = -1;
    for (let j = i; j < lines.length && end < 0; j++) {
      const line = lines[j]!;
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (ch === '{') {
          depth++;
          opened = true;
        } else if (ch === '}' && opened && --depth === 0) {
          // Another trailing closure (`} timeline: {`) continues the macro.
          const rest = `${line.slice(c + 1)} ${lines[j + 1] ?? ''}`;
          if (!/^\s*\w+\s*:\s*\{/.test(rest)) {
            end = j;
            break;
          }
        }
      }
    }
    if (end < 0) break;
    spans.push([i + 1, end + 1]);
    i = end;
  }
  return spans;
}

/** `src/bin/projectmap.ts` -> `src/bin`; a root file -> `.`. */
function directoryOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const cut = normalized.lastIndexOf('/');
  return cut < 0 ? '.' : normalized.slice(0, cut);
}
