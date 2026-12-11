/**
 * The repository at module granularity: modules are directories, the links
 * between them are the confident edges the index already holds, and circular
 * imports are the file graph's strongly connected components.
 *
 * Rendered by two surfaces, the viewer's Map (`ui-server/api/map.ts`, which
 * adds the wire shapes, the URL query and its cache) and explore's Project
 * structure section, so it lives here (AGENTS.md: a derivation two callers
 * render must live in `src/graph/`). Why a module is a directory, why layering
 * counts declared edges and why nothing is dropped silently: see the header of
 * `ui-server/api/map.ts`.
 */

import type { ProjectMap } from '../index';
import type { EdgeKind, Language } from '../types';
import { findFileCycles } from './file-cycles';
import { isTestFile } from '../search/query-utils';
import { normalizePath as toPosixPath } from '../utils';

/**
 * Below this resolution confidence an edge is a name-only guess. The viewer
 * folds these away behind "Uncertain · N name-only matches, confidence < 0.6"
 * rather than mixing them into the rails as if they were resolved.
 */
export const UNCERTAIN_BELOW = 0.6;

/**
 * The edge kinds that count as "module A reaches into module B".
 *
 * `contains` is absent on purpose — a file containing its own symbols is not a
 * dependency, and including it would make every module depend on itself.
 */
export const MAP_EDGE_KINDS: readonly EdgeKind[] = [
  'calls',
  'imports',
  'references',
  'instantiates',
  'extends',
  'implements',
  'navigates',
];

/**
 * The kinds whose symbol pairs the tooltip names.
 *
 * A `references` edge to a type is real traffic but "Config → Config" is not
 * an interesting row; calls and imports are what a reader wants named.
 */
const PAIR_EDGE_KINDS: readonly EdgeKind[] = ['calls', 'imports', 'instantiates', 'navigates'];

/** Symbol pairs kept per link — the tooltip shows four (design spec §3.6). */
const TOP_PAIRS_PER_LINK = 4;

/** Longest cycle reported, and how many. Beyond this a cycle list stops being readable. */
const MAX_FILE_CYCLES = 40;
const MAX_CYCLE_LENGTH = 12;

/** Default segments below the root that name a module. */
const DEFAULT_DEPTH = 1;
export const MAX_DEPTH = 4;

/**
 * Basenames that stay their own box when they sit loose in a module root.
 *
 * These are façades — the file every other module imports the directory
 * *through*. Folding `src/index.ts` into a "(root files)" bucket with the type
 * declarations next to it hides the busiest node on the map.
 */
const FACADE_STEMS = new Set(['index', 'main', 'lib', 'mod', '__init__', 'init']);

/** Id of the bucket loose files fall into. Deliberately not a real directory name. */
export function rootFilesId(root: string): string {
  return root ? `${root}/(root files)` : '(root files)';
}


// =============================================================================
// Shapes
// =============================================================================

/** One indexed file, as the map reads it. */
export interface MapFile {
  path: string;
  language: Language;
  symbols: number;
  test: boolean;
  generated: boolean;
}

export interface ProjectModule {
  id: string;
  label: string;
  facade: boolean;
  files: number;
  symbols: number;
  testFiles: number;
  generatedFiles: number;
  generatedPaths: Set<string>;
  languages: Map<Language, number>;
  /** Its files' paths, in index order. */
  paths: string[];
  /** Only with `detail`: files outside it reaching in, and across how many modules. */
  dependents?: { files: number; modules: number };
}

export interface ProjectLink {
  source: string;
  target: string;
  /** Every confident cross-module edge behind this link. */
  count: number;
  /** The subset resolved through an import, a qualified name, an inheritance clause or a typed receiver. */
  declared: number;
  /** `count` broken down by edge kind, biggest first. */
  byKind: Array<{ kind: EdgeKind; count: number }>;
  /** Only with `detail`: the busiest symbol pairs, declared ones first. */
  topPairs: Array<{ from: string; to: string; count: number; declared: number }>;
}

export interface ProjectCycle {
  /** How many files are in the component. `files` may be shorter. */
  size: number;
  files: string[];
  /** The modules the cycle passes through, deduped and sorted. */
  modules: string[];
}

export interface ProjectCycles {
  total: number;
  shown: number;
  truncated: boolean;
  items: ProjectCycle[];
}

export interface DirectoryMap {
  root: string;
  depth: number;
  /** Sorted by id. */
  modules: ProjectModule[];
  /** Sorted by source, then target. */
  links: ProjectLink[];
  cycles: ProjectCycles;
  /** Cross-module edges left out for being name-only guesses. */
  uncertainEdges: number;
}

// =============================================================================
// Module naming
// =============================================================================

/** Strip a trailing slash and any leading `./`, so `src/` and `src` are one root. */
export function normalizeRoot(raw: string | undefined): string {
  let root = (raw ?? '').trim().replace(/\\/g, '/');
  while (root.startsWith('./')) root = root.slice(2);
  while (root.endsWith('/')) root = root.slice(0, -1);
  if (root === '.' || root === '/') return '';
  return root;
}

function stemOf(basename: string): string {
  const dot = basename.indexOf('.');
  return dot <= 0 ? basename : basename.slice(0, dot);
}

/**
 * Directories a module boundary never falls on: exactly one subdirectory and
 * no file of their own. A Maven project keeps every line of Java under
 * `src/main/java/org/springframework/samples/petclinic/`, and the first four
 * of those folders split nothing — cutting at any of them draws the whole
 * program as one box, and no depth the reader can pick gets past them. Such a
 * folder joins the level below it, so depth counts folders that fork.
 *
 * Read from every indexed file, tests included, so a module's id does not
 * change when the reader toggles tests. The repository root is never one.
 */
export function passThroughDirs(paths: Iterable<string>): Set<string> {
  const children = new Map<string, Set<string>>();
  const holdsFiles = new Set<string>();
  for (const raw of paths) {
    const parts = toPosixPath(raw).split('/').filter(Boolean);
    let dir = '';
    for (let i = 0; i < parts.length - 1; i++) {
      let kids = children.get(dir);
      if (!kids) children.set(dir, (kids = new Set()));
      kids.add(parts[i]!);
      dir = dir ? `${dir}/${parts[i]}` : parts[i]!;
    }
    holdsFiles.add(dir);
  }
  const out = new Set<string>();
  for (const [dir, kids] of children) {
    if (dir !== '' && kids.size === 1 && !holdsFiles.has(dir)) out.add(dir);
  }
  return out;
}

/**
 * Where each level of a file's directory path ends, as indexes into `dirs`: a
 * level is one folder plus every pass-through folder that follows it.
 */
function levelEnds(root: string, dirs: readonly string[], passThrough: ReadonlySet<string> | undefined): number[] {
  const ends: number[] = [];
  for (let i = 0; i < dirs.length; ) {
    i++;
    while (passThrough && i < dirs.length && passThrough.has(joinPath(root, dirs.slice(0, i)))) i++;
    ends.push(i);
  }
  return ends;
}

function joinPath(root: string, segments: readonly string[]): string {
  return [root, ...segments].filter(Boolean).join('/');
}

/** The first `levels` levels of `dirs`, a chain of three or more folders written `first/…/last`. */
function levelLabel(root: string, dirs: readonly string[], ends: readonly number[]): string {
  const out: string[] = root ? [root] : [];
  let from = 0;
  for (const end of ends) {
    const chain = dirs.slice(from, end);
    out.push(chain.length >= 3 ? `${chain[0]}/…/${chain[chain.length - 1]}` : chain.join('/'));
    from = end;
  }
  return out.join('/');
}

/**
 * Which module a file belongs to, or `null` when it is outside the root.
 *
 * `depth` levels under the root name the module — a level being a folder and
 * the {@link passThroughDirs} that follow it (without them, one level per
 * folder). A file with fewer levels than that is loose in the root: a façade
 * keeps its own box, everything else joins the `(root files)` bucket.
 */
export function moduleIdFor(
  filePath: string,
  root: string,
  depth: number,
  passThrough?: ReadonlySet<string>
): { id: string; facade: boolean; label: string } | null {
  const path = toPosixPath(filePath);
  let rel = path;
  if (root) {
    if (!path.startsWith(`${root}/`)) return null;
    rel = path.slice(root.length + 1);
  }
  const parts = rel.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  const dirs = parts.slice(0, -1);
  const ends = levelEnds(root, dirs, passThrough);
  if (ends.length < depth) {
    // A loose file. The directories it DOES have still qualify it, so
    // `src/a/b.ts` at depth 2 lands in `src/a/(root files)`, not the top one.
    const dir = joinPath(root, dirs);
    const dirLabel = levelLabel(root, dirs, ends);
    const file = parts[parts.length - 1] ?? '';
    if (FACADE_STEMS.has(stemOf(file))) {
      return { id: joinPath(root, parts), facade: true, label: dirLabel ? `${dirLabel}/${file}` : file };
    }
    return { id: rootFilesId(dir), facade: false, label: rootFilesId(dirLabel) };
  }
  return {
    id: joinPath(root, dirs.slice(0, ends[depth - 1])),
    facade: false,
    label: levelLabel(root, dirs, ends.slice(0, depth)),
  };
}

/**
 * The root the map opens on: the directory holding the most non-test symbols.
 *
 * A repository's source almost always lives under one directory (`src`, `lib`,
 * `pkg`, `app`), and opening there is what keeps the default map about the
 * program rather than about its tests, scripts and sibling packages. The
 * fallback is the repository root, which is correct for a flat project.
 *
 * A directory only wins if it holds a clear majority of the symbols — anything
 * less and the honest answer is "this repository has no single source root".
 */
export function pickDefaultRoot(
  files: ReadonlyArray<{ path: string; symbols: number; test: boolean }>
): string {
  const byDir = new Map<string, number>();
  let total = 0;
  for (const file of files) {
    if (file.test) continue;
    // A file loose in the repository root is program too: git's hundreds of
    // top-level `.c` files made `builtin/` look like the majority of the code.
    total += file.symbols;
    const slash = file.path.indexOf('/');
    if (slash <= 0) continue;
    const dir = file.path.slice(0, slash);
    byDir.set(dir, (byDir.get(dir) ?? 0) + file.symbols);
  }
  if (total === 0) return '';
  let best = '';
  let bestSymbols = 0;
  let second = 0;
  for (const [dir, symbols] of [...byDir].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (symbols > bestSymbols) {
      second = bestSymbols;
      best = dir;
      bestSymbols = symbols;
    } else if (symbols > second) second = symbols;
  }
  // A second root holding a fifth of the code (a React Native app's `ios/`
  // beside its `src/`) belongs on the picture: map the whole project.
  if (second * 5 >= total) return '';
  return bestSymbols * 2 > total ? best : '';
}

/**
 * A box holding more than this share of the mapped symbols IS the program, and
 * a map whose subject is one box has not said anything.
 */
const DOMINANT_SHARE = 0.4;

/**
 * …but only if there is something inside it. A dominant box of four files is a
 * small project honestly drawn; opening it just spreads four files over four
 * boxes. This is the line between "grouped too coarsely" and "actually small".
 */
const DOMINANT_MIN_FILES = 25;

/** Fewer boxes than this is a list, not a picture. */
const MIN_MODULES = 4;

/** More than this and a deeper grouping has traded one unreadable map for another. */
const MAX_MODULES = 60;

/** The non-test modules a given depth would draw, and how concentrated they are. */
function tallyModules(
  files: ReadonlyArray<{ path: string; symbols: number; test: boolean }>,
  root: string,
  depth: number,
  passThrough?: ReadonlySet<string>
): { count: number; share: number; largestFiles: number } {
  const byModule = new Map<string, { symbols: number; files: number }>();
  let total = 0;
  for (const file of files) {
    if (file.test) continue;
    const assigned = moduleIdFor(file.path, root, depth, passThrough);
    if (assigned === null) continue;
    let entry = byModule.get(assigned.id);
    if (!entry) byModule.set(assigned.id, (entry = { symbols: 0, files: 0 }));
    entry.symbols += file.symbols;
    entry.files += 1;
    total += file.symbols;
  }
  let largest = { symbols: 0, files: 0 };
  for (const entry of byModule.values()) {
    if (entry.symbols > largest.symbols) largest = entry;
  }
  return {
    count: byModule.size,
    share: total === 0 ? 0 : largest.symbols / total,
    largestFiles: largest.files,
  };
}

/**
 * How many segments name a module, when the reader has not said.
 *
 * Depth is not a property of the reader's taste, it is a property of the
 * repository: one level under the root is the right grouping for a project
 * whose directories ARE its modules, and the wrong one for the very common
 * shape where every line of the program lives under a single `src/`. Drawing
 * that project at depth 1 produces the map this rule exists to prevent — a box
 * labelled `src`, holding two thirds of the code, with nothing to say about it.
 *
 * So: take the shallowest depth that is neither dominated by one box worth
 * opening nor too small to be a picture; stop before a deeper one becomes a
 * crowd; and never go past the last level the directory tree actually has.
 *
 * The walk does NOT stop at the first depth that fails to add boxes. A repo
 * packaged as `frontend/src/...` plateaus at two boxes for two levels running
 * before the third splits it, and a rule that gave up on the plateau would
 * draw exactly the picture this function exists to avoid.
 */
export function pickDefaultDepth(
  files: ReadonlyArray<{ path: string; symbols: number; test: boolean }>,
  root: string,
  passThrough?: ReadonlySet<string>
): number {
  // Past the deepest directory, a bigger number only renames boxes to
  // `src/a/(root files)`. There is nothing below the leaves.
  let deepest = DEFAULT_DEPTH;
  for (const file of files) {
    if (file.test) continue;
    const path = toPosixPath(file.path);
    if (root && !path.startsWith(`${root}/`)) continue;
    const rel = root ? path.slice(root.length + 1) : path;
    const dirs = rel.split('/').filter(Boolean).slice(0, -1);
    deepest = Math.max(deepest, levelEnds(root, dirs, passThrough).length);
  }

  let fallback = DEFAULT_DEPTH;
  let fallbackCount = 0;
  for (let depth = DEFAULT_DEPTH; depth <= Math.min(MAX_DEPTH, deepest); depth += 1) {
    const tally = tallyModules(files, root, depth, passThrough);
    if (tally.count === 0) break;
    // Deeper only gets more crowded from here.
    if (tally.count > MAX_MODULES) break;
    const dominated = tally.share > DOMINANT_SHARE && tally.largestFiles >= DOMINANT_MIN_FILES;
    if (tally.count >= MIN_MODULES && !dominated) return depth;
    // Not a picture yet. Worth keeping only if it drew more than the last one:
    // a deeper grouping that splits nothing is the same map with longer labels.
    if (tally.count > fallbackCount) {
      fallback = depth;
      fallbackCount = tally.count;
    }
  }
  return fallback;
}

/**
 * The root and depth the map opens on when the reader named neither.
 *
 * A source directory whose files all sit in one folder — Express's `lib/`, an
 * R package's `R/`, an Erlang app's `src/`, fmt's `include/fmt/` — draws as one
 * box at any depth, and a map whose subject is one box has said nothing. The
 * repository around it (that folder beside a CLI, a `src/`, the examples) is
 * then the picture worth opening on, when it draws more than one box.
 */
export function pickDefaultView(
  files: ReadonlyArray<{ path: string; symbols: number; test: boolean }>,
  passThrough?: ReadonlySet<string>
): { root: string; depth: number } {
  const root = pickDefaultRoot(files);
  const depth = pickDefaultDepth(files, root, passThrough);
  if (root === '' || tallyModules(files, root, depth, passThrough).count > 1) return { root, depth };
  const wholeDepth = pickDefaultDepth(files, '', passThrough);
  return tallyModules(files, '', wholeDepth, passThrough).count > 1 ? { root: '', depth: wholeDepth } : { root, depth };
}

/**
 * Rename `x/(root files)` to `x` wherever the bucket is all `x` has.
 *
 * The bucket earns its name only when it stands beside something: `src` holding
 * both `src/api` and three loose files needs a box for the loose ones, and that
 * box has to say it is not the whole of `src`. But a `backend/controllers` with
 * no subdirectories in it is not a directory with a bucket in it — it IS the
 * directory, and drawing it as `backend/controllers/(root files)` names a thing
 * the repository does not have. Deeper groupings hit this constantly (every
 * leaf directory becomes a bucket), which is what makes it worth a pass.
 *
 * Returns only the ids that move, so a caller can leave the rest alone.
 */
function collapseLoneRootFiles(ids: ReadonlySet<string>): Map<string, string> {
  const renamed = new Map<string, string>();
  for (const id of ids) {
    const cut = id.lastIndexOf('/(root files)');
    // A bucket at the very top (`(root files)`) has no directory to become.
    if (cut <= 0 || cut + '/(root files)'.length !== id.length) continue;
    const dir = id.slice(0, cut);
    let alone = true;
    for (const other of ids) {
      // A façade counts: `src/utils` beside `src/utils/index.tsx` would read as
      // if the box contained the file drawn next to it.
      if (other !== id && other.startsWith(`${dir}/`)) {
        alone = false;
        break;
      }
    }
    // `dir` can only already be a module if something lives BELOW it, which is
    // exactly the case `alone` just ruled out — so this rename cannot collide.
    if (alone) renamed.set(id, dir);
  }
  return renamed;
}


// =============================================================================
// Build
// =============================================================================

/** Every indexed file, as the map reads it. */
export function readMapFiles(cg: ProjectMap): MapFile[] {
  return cg.getFiles().map((file) => {
    const path = toPosixPath(file.path);
    return {
      path,
      language: file.language,
      symbols: file.nodeCount ?? 0,
      test: isTestFile(path),
      generated: file.generated === true,
    };
  });
}

/**
 * The root and depth to draw: what the reader asked for, the rest picked.
 * Root first, then depth against THAT root: how finely to cut depends on what
 * is being cut. Choosing `src` and then asking for one level under it is the
 * same question as choosing the whole project and asking for two.
 */
export function resolveMapView(
  files: ReadonlyArray<MapFile>,
  requestedRoot: string | null,
  requestedDepth: number | null
): { root: string; depth: number; passThrough: Set<string> } {
  const passThrough = passThroughDirs(files.map((f) => f.path));
  const view = requestedRoot === null ? pickDefaultView(files, passThrough) : null;
  const root = view?.root ?? requestedRoot ?? '';
  const depth = requestedDepth ?? view?.depth ?? pickDefaultDepth(files, root, passThrough);
  return { root, depth, passThrough };
}

/**
 * The modules, links and cycles under `root` at `depth`. `detail` adds what
 * only the viewer draws — each module's dependents and each link's busiest
 * symbol pairs — which cost a second pass over the edge table.
 */
export function computeProjectMap(
  cg: ProjectMap,
  opts: { files: ReadonlyArray<MapFile>; root: string; depth: number; detail: boolean; passThrough?: ReadonlySet<string> }
): DirectoryMap {
  const { files: fileRecords, root, depth, detail } = opts;
  const passThrough = opts.passThrough ?? passThroughDirs(fileRecords.map((f) => f.path));

  const assignments: Array<{ filePath: string; module: string }> = [];
  const modules = new Map<string, ProjectModule>();
  const moduleOfFile = new Map<string, string>();

  const assigned = new Map<string, { id: string; facade: boolean; label: string }>();
  const labelOf = new Map<string, string>();
  for (const file of fileRecords) {
    const at = moduleIdFor(file.path, root, depth, passThrough);
    if (at === null) continue;
    assigned.set(file.path, at);
    labelOf.set(at.id, at.label);
  }
  const renamed = collapseLoneRootFiles(new Set([...assigned.values()].map((a) => a.id)));
  for (const [from, to] of renamed) {
    labelOf.set(to, (labelOf.get(from) ?? to).replace(/\/\(root files\)$/, ''));
  }

  for (const file of fileRecords) {
    const at = assigned.get(file.path);
    if (at === undefined) continue;
    const id = renamed.get(at.id) ?? at.id;
    assignments.push({ filePath: file.path, module: id });
    moduleOfFile.set(file.path, id);
    let entry = modules.get(id);
    if (!entry) {
      entry = {
        id,
        label: '',
        facade: at.facade,
        files: 0,
        symbols: 0,
        testFiles: 0,
        generatedFiles: 0,
        generatedPaths: new Set(),
        languages: new Map(),
        paths: [],
      };
      modules.set(id, entry);
    }
    entry.files += 1;
    entry.paths.push(file.path);
    entry.symbols += file.symbols;
    if (file.test) entry.testFiles += 1;
    if (file.generated) {
      entry.generatedFiles += 1;
      entry.generatedPaths.add(file.path);
    }
    entry.languages.set(file.language, (entry.languages.get(file.language) ?? 0) + 1);
  }
  for (const entry of modules.values()) entry.label = labelOf.get(entry.id) ?? entry.id;

  const aggregation = cg.getModuleAggregation(assignments, {
    kinds: MAP_EDGE_KINDS,
    minConfidence: UNCERTAIN_BELOW,
    topPairsPerLink: TOP_PAIRS_PER_LINK,
    pairKinds: PAIR_EDGE_KINDS,
  });

  const links = new Map<string, ProjectLink>();
  let uncertainEdges = 0;
  for (const row of aggregation.links) {
    // The same pass counts what the confidence floor left out, so the "N
    // name-only matches excluded" note reports the number the map actually
    // applied rather than a second query's opinion of it.
    uncertainEdges += row.uncertain;
    if (row.count === 0) continue;
    const id = `${row.source}\u0000${row.target}`;
    let link = links.get(id);
    if (!link) {
      link = { source: row.source, target: row.target, count: 0, declared: 0, byKind: [], topPairs: [] };
      links.set(id, link);
    }
    link.count += row.count;
    link.declared += row.declared;
    link.byKind.push({ kind: row.kind, count: row.count });
  }
  for (const link of links.values()) {
    link.byKind.sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  }
  if (detail) {
    for (const pair of aggregation.pairs) {
      const link = links.get(`${pair.source}\u0000${pair.target}`);
      if (link && link.topPairs.length < TOP_PAIRS_PER_LINK) {
        link.topPairs.push({ from: pair.from, to: pair.to, count: pair.count, declared: pair.declared });
      }
    }
    const dependents = countDependents(cg.getFileDependencyPairs(UNCERTAIN_BELOW), moduleOfFile);
    for (const entry of modules.values()) entry.dependents = dependents.get(entry.id) ?? { files: 0, modules: 0 };
  }

  return {
    root,
    depth,
    // Sorted so two runs over one index produce byte-identical output.
    modules: [...modules.values()].sort((a, b) => a.id.localeCompare(b.id)),
    links: [...links.values()].sort(
      (a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target)
    ),
    cycles: fileCycles(cg.getFileImportPairs(), moduleOfFile),
    uncertainEdges,
  };
}

/**
 * Per module: how many files outside it reference into it, and across how many
 * modules those files sit.
 *
 * One pass over the edge list. A pair whose two ends land in the same module is
 * internal cohesion, not blast radius, and is skipped; a pair touching a file
 * outside the chosen root has no module and is skipped too. The `Set` per
 * module is what makes the count DISTINCT FILES rather than distinct
 * references — twelve calls from one file are one file that has to be re-read.
 */
function countDependents(
  pairs: ReadonlyArray<{ source: string; target: string }>,
  moduleOfFile: Map<string, string>
): Map<string, { files: number; modules: number }> {
  const incoming = new Map<string, Set<string>>();
  for (const pair of pairs) {
    const from = moduleOfFile.get(pair.source);
    const to = moduleOfFile.get(pair.target);
    if (from === undefined || to === undefined || from === to) continue;
    let seen = incoming.get(to);
    if (!seen) incoming.set(to, (seen = new Set()));
    seen.add(pair.source);
  }
  const out = new Map<string, { files: number; modules: number }>();
  for (const [module, files] of incoming) {
    const modules = new Set<string>();
    for (const file of files) modules.add(moduleOfFile.get(file)!);
    out.set(module, { files: files.size, modules: modules.size });
  }
  return out;
}

/**
 * The circular imports inside the chosen root (see {@link findFileCycles}).
 *
 * A component longer than {@link MAX_CYCLE_LENGTH} is reported truncated rather
 * than printed — a 200-file knot is a fact about the repository, not a list
 * anybody reads.
 */
function fileCycles(
  pairs: ReadonlyArray<{ source: string; target: string }>,
  moduleOfFile: Map<string, string>
): ProjectCycles {
  const cycles = findFileCycles(
    pairs.filter((pair) => moduleOfFile.has(pair.source) && moduleOfFile.has(pair.target))
  );

  const items = cycles.slice(0, MAX_FILE_CYCLES).map((files) => ({
    size: files.length,
    files: files.slice(0, MAX_CYCLE_LENGTH),
    modules: [...new Set(files.map((file) => moduleOfFile.get(file) ?? file))].sort(),
  }));
  return {
    total: cycles.length,
    shown: items.length,
    truncated: cycles.length > items.length,
    items,
  };
}
