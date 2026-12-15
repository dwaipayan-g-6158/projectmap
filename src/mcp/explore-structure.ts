/**
 * explore's **Project structure** section: for a question about how the
 * project is laid out ("architecture overview", "how is this structured"), a
 * short account of its directories and their roles, which depends on which,
 * where it starts, and its circular imports — from the index alone.
 *
 * The derivations are the viewer's Map and Entry points
 * (`graph/project-map.ts`, `graph/entry-points.ts`), cut down to what one
 * screen of text can say: no dependents, no symbol pairs, no test ranking.
 * The section carries paths, counts and README headings only — never a line
 * of a file — so no config value can reach an answer through it (#383). An
 * AI-written summary of a module (`projectmap summarize`, opt-in) is added,
 * labelled, only while it still matches the module's files.
 */

import * as fs from 'fs';
import type { ProjectMap } from '../index';
import type { DocStore } from '../docs/doc-store';
import { MAX_DEPTH, computeProjectMap, moduleIdFor, readMapFiles, resolveMapView, type MapFile, type ProjectModule } from '../graph/project-map';
import { rankEntryFiles } from '../graph/entry-points';
import { normalizePath, validatePathWithinRoot } from '../utils';
import { isProseQuery } from './explore-docs';
import type { SummaryStore } from '../summaries/summary-store';
import { SUMMARY_LABEL, summaryView, type SummaryView } from '../summaries/fresh';

export const STRUCTURE_HEADER = '**Project structure**';
export const STRUCTURE_MAX_CHARS = 1500;
/** Closes a structure answer whose question matched no code by its words. */
export const STRUCTURE_NO_CODE_NOTE = "No code matched the question's words; name a directory or file above in projectmap_explore to read it.";

const MAX_MODULES = 8;
const MAX_LINKS = 8;
const MAX_ENTRY_FILES = 5;
const MAX_ROLE_CHARS = 80;
const README_NAMES = ['README.md', 'README.markdown', 'README.rst', 'README.adoc', 'README.txt', 'readme.md'];

/**
 * Phrases that ask about the project as a whole. Matched as whole words in a
 * query with nothing written like code; anything else is answered as before.
 */
const STRUCTURE_PHRASES = [
  'architecture', 'overview', 'big picture', 'high level', 'high-level', 'main parts',
  'organized', 'organised', 'organization', 'organisation',
  'where do i start', 'where to start', 'what does this project do', 'project do',
];

/**
 * Words that ask about the project's layout only when the question is about
 * the whole project: "the structure of the config file" is a question about
 * one file, "how is this project structured" about all of it.
 */
const WEAK_PHRASES = ['structure', 'structured', 'layout', 'entry point', 'entry points'];
const WHOLE_PROJECT = ['project', 'repo', 'repository', 'codebase', 'code base', 'app', 'application', 'system', 'this code'];

/**
 * True for a question in words about how the project is laid out, before the
 * index is consulted. `isStructureQueryIn` adds the index's verdict.
 */
export function isStructureQuery(query: string): boolean {
  if (!isProseQuery(query)) return false;
  const text = ` ${query.toLowerCase().replace(/[^\p{L}\p{N}\s-]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const has = (phrase: string) => text.includes(` ${phrase} `);
  if (STRUCTURE_PHRASES.some(has)) return true;
  return WEAK_PHRASES.some(has) && WHOLE_PROJECT.some(has);
}

/** A word with a capital, a digit, `_` or `$`: how explore tells a name from a word. */
const WRITTEN_AS_CODE = /[\p{Lu}\p{N}_$]/u;

/**
 * A structure question that names nothing the index defines. A capitalised
 * word is plain English to `isProseQuery` (`Router`, `Engine`), but when the
 * index defines it the query asks about that code — an anchored query, which
 * must be answered exactly as before. "Where do I start" still qualifies: no
 * symbol is named `Where`.
 */
export function isStructureQueryIn(cg: Pick<ProjectMap, 'getNodesByName'>, query: string): boolean {
  if (!isStructureQuery(query)) return false;
  for (const m of query.matchAll(/[\p{L}\p{N}_$]+/gu)) {
    if (WRITTEN_AS_CODE.test(m[0]) && cg.getNodesByName(m[0]).length > 0) return false;
  }
  return true;
}

const CACHE_LIMIT = 8;
const cache = new Map<string, string | null>();

export function resetStructureCache(): void {
  cache.clear();
}

/**
 * The section, or null when the project has fewer than two non-test modules
 * (one box says nothing a file list would not). Cached per index build, keyed
 * as the viewer's map is.
 */
export function buildStructureSection(
  cg: ProjectMap,
  projectRoot: string,
  docs: DocStore | null,
  stats: { edgeCount: number; fileCount: number; nodesByKind?: Partial<Record<string, number>> },
  summaries: SummaryStore | null = null,
): string | null {
  const key = JSON.stringify([projectRoot, cg.getLastIndexedAt() ?? 0, stats.edgeCount, stats.fileCount, summaries?.version() ?? 0]);
  if (cache.has(key)) return cache.get(key)!;
  const view = summaries ? summaryView(summaries, currentHashIn(cg, docs)) : null;
  const section = render(cg, projectRoot, docs, stats.nodesByKind?.route ?? 0, view);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, section);
  return section;
}

/** A file's indexed content hash, from the code index or the doc index. */
export function currentHashIn(cg: ProjectMap, docs: DocStore | null): (filePath: string) => string | null {
  return (p) => cg.getFile(p)?.contentHash ?? docs?.fileByPath(p)?.contentHash ?? null;
}

/** A summary cut for the section: its first sentence, at most this long. */
const STRUCTURE_SUMMARY_CHARS = 160;

function shortSummary(text: string): string {
  const first = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  if (first.length <= STRUCTURE_SUMMARY_CHARS) return first;
  const cut = first.slice(0, STRUCTURE_SUMMARY_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return (space > 40 ? cut.slice(0, space) : cut) + '…';
}

function render(cg: ProjectMap, projectRoot: string, docs: DocStore | null, routes: number, summaries: SummaryView | null = null): string | null {
  const files = readMapFiles(cg);
  const view = resolveMapView(files, null, null);
  const depth = shallowestDepth(files, view.root, view.passThrough);
  const map = computeProjectMap(cg, { files, root: view.root, depth, detail: false, passThrough: view.passThrough });
  const program = map.modules.filter((m) => m.testFiles * 2 <= m.files);
  if (program.length < 2) return null;
  const shown = new Set(program.map((m) => m.id));
  const labelOf = new Map(map.modules.map((m) => [m.id, displayName(m)]));

  const lines: string[] = [STRUCTURE_HEADER];
  const top = program.slice().sort((a, b) => b.files - a.files || a.id.localeCompare(b.id)).slice(0, MAX_MODULES);
  // A language is worth naming only where the directories differ in it.
  const mixed = new Set(top.map(topLanguage)).size > 1;
  const summaryAt = new Map<number, string>();
  for (const m of top) {
    const role = m.facade ? null : roleOf(docs, m.id);
    const language = mixed ? topLanguage(m) : null;
    const facts = `${m.files} file${m.files === 1 ? '' : 's'}${language ? `, ${language}` : ''}`;
    lines.push(`- ${labelOf.get(m.id)} — ${facts}${role ? ` — ${role}` : ''}`);
    const summary = m.facade ? null : summaries?.dir(m.id);
    if (summary) summaryAt.set(lines.length - 1, `  ${SUMMARY_LABEL} ${shortSummary(summary)}`);
  }
  if (program.length > top.length) lines.push(`- …and ${program.length - top.length} more`);

  const links = map.links
    .filter((l) => l.declared > 0 && shown.has(l.source) && shown.has(l.target))
    .sort((a, b) => b.declared - a.declared || a.source.localeCompare(b.source) || a.target.localeCompare(b.target))
    .slice(0, MAX_LINKS);
  if (links.length > 0) {
    lines.push(`Depends on: ${links.map((l) => `${labelOf.get(l.source)} → ${labelOf.get(l.target)}`).join(', ')}`);
  }

  const entry = rankEntryFiles(cg, MAX_ENTRY_FILES, (rel, maxBytes) => readContainedText(projectRoot, rel, maxBytes));
  const starts = entry.items.map((i) => `\`${normalizePath(i.node.filePath)}\``);
  if (starts.length > 0 || routes > 0) {
    const routeNote = routes > 0 ? `${starts.length > 0 ? '; ' : ''}${routes} route${routes === 1 ? '' : 's'}` : '';
    lines.push(`Entry points: ${starts.join(', ')}${routeNote}`);
  }

  if (map.cycles.total > 0) {
    const first = map.cycles.items[0]!;
    const example = first.files.slice(0, 3).map((f) => `\`${f}\``).join(' ↔ ');
    lines.push(`Circular imports: ${map.cycles.total} group${map.cycles.total === 1 ? '' : 's'}, e.g. ${example}${first.size > 3 ? ' …' : ''}`);
  }

  return withSummaries(lines, summaryAt);
}

/**
 * The section's lines, each summary after its module line while the whole
 * still fits: a summary is left out before any of the section's own lines.
 * With none, exactly the section as it was.
 */
function withSummaries(lines: string[], summaryAt: Map<number, string>): string {
  const base = capAtLine(lines, STRUCTURE_MAX_CHARS);
  if (summaryAt.size === 0) return base;
  const kept = lines.slice(0, base.split('\n').length);
  const added = new Set<number>();
  for (const at of [...summaryAt.keys()].sort((a, b) => a - b)) {
    if (at >= kept.length) break;
    const trial = new Set(added).add(at);
    const out = kept.flatMap((l, i) => (trial.has(i) ? [l, summaryAt.get(i)!] : [l]));
    if (out.join('\n').length <= STRUCTURE_MAX_CHARS) added.add(at);
  }
  return kept.flatMap((l, i) => (added.has(i) ? [l, summaryAt.get(i)!] : [l])).join('\n');
}

/**
 * The viewer draws a diagram and opens at the depth that gives it four to sixty
 * boxes; a few lines of text read best at the top level. So: the shallowest
 * depth under the viewer's root that splits the program into two or more.
 */
function shallowestDepth(files: ReadonlyArray<MapFile>, root: string, passThrough: ReadonlySet<string>): number {
  for (let depth = 1; depth <= MAX_DEPTH; depth++) {
    const ids = new Set<string>();
    for (const file of files) {
      if (file.test) continue;
      const at = moduleIdFor(file.path, root, depth, passThrough);
      if (at) ids.add(at.id);
    }
    if (ids.size >= 2) return depth;
  }
  return 1;
}

/** How a module is written, code spans included: `dir/`, a façade file, or a directory's loose files. */
function displayName(m: ProjectModule): string {
  if (m.facade) return `\`${m.label}\``;
  const loose = m.label.match(/^(.*?)\/?\(root files\)$/);
  if (loose) return loose[1] ? `\`${loose[1]}/\` (its own files)` : 'files at the top level';
  return `\`${m.label}/\``;
}

function topLanguage(m: ProjectModule): string | null {
  let best: [string, number] | null = null;
  for (const [language, n] of m.languages) {
    if (!best || n > best[1] || (n === best[1] && language < best[0])) best = [language, n];
  }
  return best ? best[0] : null;
}

/** The first heading of the directory's README, from the doc index; never a disk read. */
function roleOf(docs: DocStore | null, dir: string): string | null {
  if (!docs || dir.endsWith('(root files)')) return null;
  try {
    for (const name of README_NAMES) {
      const path = `${dir}/${name}`;
      if (!docs.fileByPath(path)) continue;
      const heading = docs.sectionsOf(path).find((s) => s.headingPath !== '')?.headingPath.split(' > ')[0]?.trim();
      if (!heading) return null;
      return heading.length > MAX_ROLE_CHARS ? `${heading.slice(0, MAX_ROLE_CHARS - 1)}…` : heading;
    }
  } catch {
    // A doc index that cannot answer leaves the role out.
  }
  return null;
}

/**
 * An indexed file's text, or null when it is outside the project (never
 * through a link out, #527), not a file, or over `maxBytes` — the viewer's rule
 * (`readIndexedFileText`), so both surfaces rank entry files alike.
 */
export function readContainedText(projectRoot: string, rel: string, maxBytes: number): string | null {
  const full = validatePathWithinRoot(projectRoot, rel);
  if (!full) return null;
  try {
    const stats = fs.statSync(full);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    return fs.readFileSync(full, 'utf-8');
  } catch {
    return null;
  }
}

/** Whole lines only, header always kept, never longer than `max`. */
function capAtLine(lines: string[], max: number): string {
  let out = lines[0]!;
  for (const line of lines.slice(1)) {
    const fit = max - out.length - 1;
    if (fit <= 0) break;
    if (line.length > fit) break;
    out += '\n' + line;
  }
  return out;
}