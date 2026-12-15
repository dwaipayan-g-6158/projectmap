/**
 * `GET /api/map` — the repository at module granularity.
 *
 * The Map answers "what is in here and how is it organised" without anybody
 * having drawn a diagram: modules are directories, the arrows between them are
 * the edges the index already holds, and the vertical order falls out of the
 * dependency direction (design spec §3.6). This module produces the *data*;
 * the layering, cycle-breaking and geometry are pure functions in the viewer
 * (`ui/src/lib/map-model.ts`), so toggling tests or selecting a module never
 * costs a round-trip.
 *
 * Three decisions shape the payload, and all three are about not lying:
 *
 * **A module is a directory, not a guess.** `moduleIdFor` maps each indexed
 * file to the first {@link MapQuery.depth} path segments under the chosen root.
 * A file sitting loose in the root gets folded into one `(root files)` box —
 * except a façade (`index.ts`, `lib.rs`, `__init__.py`), which is its own box
 * because it is the thing everything else imports. No clustering, no
 * heuristics about "what belongs together": if two files are in the same
 * directory the repository already said they belong together.
 *
 * **Weight counts edges; layering counts *declared* edges.** A link's `count`
 * is every confident cross-module edge behind it, which is what the reader
 * sees as thickness. Its `declared` count is the subset resolved through an
 * import, a qualified name, an inheritance clause or a typed receiver — and
 * that is what the layout layers on. The difference is not academic: on this
 * repository, bare name matching resolves calls to `run`, `push` and `finish`
 * across unrelated directories, and layering on raw counts puts the storage
 * layer directly under the CLI. Layering on declared edges reproduces the
 * pipeline the project's own docs describe.
 *
 * **Nothing is dropped silently.** Uncertain edges (confidence below
 * {@link UNCERTAIN_BELOW}) are excluded from every count, and how many were
 * excluded rides on the payload so the side panel can say so.
 */

import type { ProjectMap } from '../../index';
import {
  MAX_DEPTH,
  UNCERTAIN_BELOW,
  computeProjectMap,
  normalizeRoot,
  readMapFiles,
  resolveMapView,
  type MapFile,
} from '../../graph/project-map';
import { badRequest } from './respond';
import { wireList, type WireList } from './wire';
import type { EdgeKind, Language } from '../../types';

// The derivation lives in src/graph/project-map.ts; these names were exported
// from here first and the viewer's callers and tests still import them here.
export {
  MAP_EDGE_KINDS,
  moduleIdFor,
  normalizeRoot,
  passThroughDirs,
  pickDefaultDepth,
  pickDefaultRoot,
  pickDefaultView,
  rootFilesId,
} from '../../graph/project-map';

/**
 * File paths listed per module.
 *
 * The panel's file list is a drill-down, not a directory listing, and it rides
 * on this payload so that clicking a module and then one of its files costs no
 * round-trip at all. Capped because a module can hold hundreds of files and the
 * map is not where you read them; `total` stays the real number.
 */
const MAX_FILES_PER_MODULE = 40;

// =============================================================================
// Wire shapes
// =============================================================================

export interface WireMapModule {
  /** Directory path, or the `(root files)` bucket, or a façade file's own path. */
  id: string;
  /**
   * What the box says: the id, with a folder chain the repository never forks
   * in written `first/…/last` — Maven's `src/main/java/…/petclinic/owner`
   * rather than all seven segments. Equal to `id` everywhere else.
   */
  label: string;
  files: number;
  symbols: number;
  /** File count by language, most files first. */
  languages: Array<{ language: Language; files: number }>;
  /** More than half its files are tests — drawn dashed, hidden by default. */
  test: boolean;
  /**
   * How many of its files are tool-generated. A module whose files are ALL
   * generated is drawn in ink-4 (design spec §2.6): code nobody wrote by hand
   * and nobody deletes by hand.
   */
  generated: number;
  /** Which of {@link fileList}'s entries are generated, so a row can dim too. */
  generatedFiles: string[];
  /** True when this box is a single file kept out of the root bucket (a façade). */
  facade: boolean;
  /** Its files, capped — what the side panel lists when the module is selected. */
  fileList: WireList<string>;
  /**
   * What a change in here reaches: files OUTSIDE this module holding a direct,
   * confident reference into one of its files, and how many modules those
   * files span.
   *
   * DIRECT, deliberately. The transitive closure was measured first and it is
   * useless on a real repository: any dependency cycle — and a mobile app had
   * nine mutual pairs — saturates it, so every module comes out reaching
   * nearly every file (139–282 of 377, a flat 2× spread that says nothing but
   * "this repo has cycles"). The direct count on the same repository spreads
   * 0–127 and names the modules a reader would name by hand: the shared types
   * at the top, the CLI at zero.
   *
   * The counts are FILES, not symbols: a module is a set of files, and "94
   * files would have to be re-read if this changed" is a claim the index can
   * stand behind. It is a floor on blast radius, not the whole of it — a
   * symbol-level answer for one symbol is what the Symbol view is for.
   */
  dependents: { files: number; modules: number };
}

export interface WireMapLink {
  source: string;
  target: string;
  /** Every confident cross-module edge behind this link. Drives thickness. */
  count: number;
  /**
   * The subset resolved through an import, a qualified name, an inheritance
   * clause or a typed receiver. Drives the layering — see the module header.
   */
  declared: number;
  /** `count` broken down by edge kind, biggest first. */
  byKind: Array<{ kind: EdgeKind; count: number }>;
  /**
   * The busiest symbol pairs behind the link, at most
   * {@link TOP_PAIRS_PER_LINK}, declared ones first.
   */
  topPairs: Array<{ from: string; to: string; count: number; declared: number }>;
}

export interface WireMapCycle {
  /** How many files are in the component. `files` may be shorter. */
  size: number;
  /** The files, capped — a 200-file knot is a fact, not a list anybody reads. */
  files: string[];
  /** The modules the cycle passes through, deduped in order. */
  modules: string[];
}

export interface WireMapPayload {
  root: string;
  depth: number;
  /** Every root the selector may offer, this index's own directories. */
  roots: Array<{ root: string; label: string; files: number }>;
  modules: WireMapModule[];
  links: WireMapLink[];
  /**
   * File-level circular dependencies — the strongly connected components of
   * the file graph, which is what `findCircularDependencies` reports, computed
   * from one query so it stays affordable on a large index.
   */
  cycles: { total: number; shown: number; truncated: boolean; items: WireMapCycle[] };
  excluded: {
    /** Cross-module edges left out for being name-only guesses. */
    uncertainEdges: number;
    /** The confidence floor applied. */
    confidenceBelow: number;
  };
  index: { lastIndexedAt: number | null; edges: number; files: number };
  /** How long the aggregation took, and whether this answer came from the cache. */
  timing: { elapsedMs: number; cached: boolean };
}

export interface MapQuery {
  root: string;
  depth: number;
}

// =============================================================================
// Cache
// =============================================================================

/**
 * One aggregation per (project, index build, root, depth).
 *
 * The map is the one screen whose cost is proportional to the whole edge
 * table, so it is also the one screen worth caching. Keyed on the index's
 * stamp AND its edge count, exactly as the blast scale is: a re-index or a
 * sync that only moved edges must invalidate it, or the map draws a shape the
 * code no longer has. A handful of entries, because the root selector is the
 * only thing that varies.
 */
const CACHE_LIMIT = 8;
const cache = new Map<string, WireMapPayload>();

export function resetMapCache(): void {
  cache.clear();
}

// =============================================================================
// Build
// =============================================================================

/**
 * `null` for either field means "nobody said" — the answer picks. Absence has
 * to survive parsing: a depth defaulted to 1 here is indistinguishable from a
 * reader who asked for 1, and {@link pickDefaultDepth} would never run.
 */
export function parseMapQuery(query: URLSearchParams): {
  root: string | null;
  depth: number | null;
} {
  const rawDepth = query.get('depth');
  let depth: number | null = null;
  if (rawDepth !== null && rawDepth !== '') {
    depth = Number.parseInt(rawDepth, 10);
    if (!Number.isFinite(depth) || depth < 1 || depth > MAX_DEPTH) {
      throw badRequest(`depth must be a whole number from 1 to ${MAX_DEPTH}.`);
    }
  }
  const rawRoot = query.get('root');
  return { root: rawRoot === null ? null : normalizeRoot(rawRoot), depth };
}

export function buildMap(cg: ProjectMap, projectRoot: string, query: URLSearchParams): WireMapPayload {
  const started = Date.now();
  const { root: requestedRoot, depth: requestedDepth } = parseMapQuery(query);

  const fileRecords = readMapFiles(cg);
  const { root, depth, passThrough } = resolveMapView(fileRecords, requestedRoot, requestedDepth);
  const stats = cg.getStats();
  const key = [
    projectRoot,
    cg.getLastIndexedAt() ?? 0,
    stats.edgeCount,
    stats.fileCount,
    root,
    depth,
  ].join('\u0000');
  const hit = cache.get(key);
  if (hit) {
    // Re-stamp rather than mutate: the cached body is shared, and a caller
    // must not see another request's elapsed time.
    return { ...hit, timing: { elapsedMs: Date.now() - started, cached: true } };
  }

  const map = computeProjectMap(cg, { files: fileRecords, root, depth, detail: true, passThrough });

  const payload: WireMapPayload = {
    root,
    depth,
    roots: rootOptions(fileRecords),
    modules: map.modules.map((entry) => {
      const shown = entry.paths.slice().sort().slice(0, MAX_FILES_PER_MODULE);
      return {
        id: entry.id,
        label: entry.label,
        files: entry.files,
        symbols: entry.symbols,
        languages: [...entry.languages]
          .map(([language, files]) => ({ language, files }))
          .sort((a, b) => b.files - a.files || a.language.localeCompare(b.language)),
        test: entry.testFiles * 2 > entry.files,
        generated: entry.generatedFiles,
        facade: entry.facade,
        // Only the SHOWN paths, so the list the panel dims and the list it
        // draws are the same list — the count-equals-list rule.
        generatedFiles: shown.filter((path) => entry.generatedPaths.has(path)),
        fileList: wireList(shown, entry.files),
        dependents: entry.dependents ?? { files: 0, modules: 0 },
      };
    }),
    links: map.links,
    cycles: map.cycles,
    excluded: { uncertainEdges: map.uncertainEdges, confidenceBelow: UNCERTAIN_BELOW },
    index: {
      lastIndexedAt: cg.getLastIndexedAt(),
      edges: stats.edgeCount,
      files: stats.fileCount,
    },
    timing: { elapsedMs: Date.now() - started, cached: false },
  };

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, payload);
  return payload;
}

/**
 * The roots the selector offers: the repository root plus every top-level
 * directory that holds indexed files, biggest first.
 *
 * A monorepo's answer to "which project am I looking at" — and on a single
 * project it is a one-line list nobody has to use.
 */
function rootOptions(
  files: ReadonlyArray<MapFile>
): WireMapPayload['roots'] {
  const byDir = new Map<string, number>();
  for (const file of files) {
    const slash = file.path.indexOf('/');
    if (slash <= 0) continue;
    const dir = file.path.slice(0, slash);
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const dirs = [...byDir]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([root, count]) => ({ root, label: root, files: count }));
  return [{ root: '', label: 'whole repository', files: files.length }, ...dirs];
}
