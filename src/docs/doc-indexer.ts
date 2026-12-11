/**
 * Brings the doc index in line with the prose files on disk: a full reconcile
 * after an index or a full sync, or just the given paths after a scoped sync.
 * Indexing-only: reached through `engine()`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildScopeIgnore, hashContent, scanProjectFiles } from '../extraction';
import { loadExtensionOverrides } from '../project-config';
import { readRegularFileSync } from '../file-limits';
import { validatePathWithinRoot } from '../utils';
import { createYielder } from '../resolution/cooperative-yield';
import { DOC_MAX_BYTES, classifyDocFile, configFormatOf, isDocumentFile, looksBinary } from './doc-files';
import { splitConfigKeys } from './config-keys';
import { detectGeneratedFile } from '../extraction/generated-detection';
import type { DocSection } from './doc-sections';

/**
 * A file of mostly `key = value` / `KEY: value` lines, in a format with no
 * reader of its own (`settings.conf`, `deploy.props`): config-shaped, so its
 * lines may be secrets. It is skipped rather than read as text.
 */
export function looksKeyValue(text: string): boolean {
  let lines = 0;
  let pairs = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
    lines++;
    if (/^[\w.$-]+\s*[:=]/.test(line)) pairs++;
  }
  return lines > 0 && pairs * 2 > lines;
}
import { splitDocSections } from './doc-sections';
import type { DocStore } from './doc-store';

export interface DocReconcileResult { indexed: number; removed: number; oversize: number; unchanged: number; skipped: number }

export async function reconcileDocs(rootDir: string, store: DocStore, opts: { paths?: string[]; yieldBudgetMs?: number } = {}): Promise<DocReconcileResult> {
  const result: DocReconcileResult = { indexed: 0, removed: 0, oversize: 0, unchanged: 0, skipped: 0 };
  if (!store.available()) return result;
  const overrides = loadExtensionOverrides(rootDir);
  const scope = buildScopeIgnore(rootDir);
  const accept = (rel: string) => isDocumentFile(rel, overrides, rootDir) && !scope.ignores(rel);
  const known = new Map(store.listFiles().map((f) => [f.path, f]));

  const remove = (rel: string) => {
    if (known.has(rel)) { store.deleteFile(rel); result.removed++; }
  };

  let candidates: string[];
  if (opts.paths) {
    candidates = [];
    for (const raw of opts.paths) {
      const rel = raw.replace(/\\/g, '/');
      // A path that is no longer a document (a rename into a secret's name, a
      // codegraph.json override) leaves the doc index too.
      if (!isDocumentFile(rel, overrides, rootDir)) { remove(rel); continue; }
      if (accept(rel) && fs.existsSync(path.join(rootDir, rel))) candidates.push(rel);
      else remove(rel);
    }
  } else {
    candidates = scanProjectFiles(rootDir, accept);
    const seen = new Set(candidates);
    for (const rel of known.keys()) if (!seen.has(rel)) remove(rel);
  }

  // A long first fill (an index migrated to the doc tables) must not hold a
  // served project's event loop: give it back every few milliseconds.
  const maybeYield = createYielder(opts.yieldBudgetMs);
  for (const rel of candidates) {
    const pause = maybeYield();
    if (pause) await pause;
    // Never through a link that leaves the project (#527): its text would be
    // searchable and shown.
    const full = validatePathWithinRoot(rootDir, rel);
    if (!full) { remove(rel); continue; }
    let stat: fs.Stats;
    try { stat = fs.statSync(full); } catch { remove(rel); continue; }
    if (!stat.isFile()) { remove(rel); continue; }
    if (stat.size > DOC_MAX_BYTES) { result.oversize++; remove(rel); continue; }
    const mtimeMs = Math.floor(stat.mtimeMs);
    const prior = known.get(rel);
    if (prior && prior.size === stat.size && prior.mtimeMs === mtimeMs) { result.unchanged++; continue; }
    let buf: Buffer;
    try { buf = readRegularFileSync(full); } catch { continue; }
    if (looksBinary(buf)) { remove(rel); continue; }
    const text = buf.toString('utf8');
    const contentHash = hashContent(text);
    const kind = classifyDocFile(rel, overrides, rootDir);
    if (kind === null) { remove(rel); continue; }
    const file = { path: rel, contentHash, kind, size: stat.size, mtimeMs };
    if (prior && prior.contentHash === contentHash) {
      store.touchFile(file);
      result.unchanged++;
      continue;
    }
    let sections: DocSection[];
    let bodies: string[];
    if (kind === 'config') {
      // Key names only: the searchable text of a section is its key paths, and
      // a file the reader cannot follow indexes nothing (no value is ever stored).
      const format = configFormatOf(rel);
      const keyed = format ? splitConfigKeys(text, format) : null;
      if (!keyed) { remove(rel); result.skipped++; continue; }
      sections = keyed;
      bodies = keyed.map((s) => s.mentions.join(' '));
    } else {
      if (kind === 'other' && (looksKeyValue(text) || detectGeneratedFile(rel, text))) { remove(rel); result.skipped++; continue; }
      sections = splitDocSections(text, kind === 'other' ? 'text' : kind);
      const lines = text.split(/\r?\n/);
      bodies = sections.map((s) => lines.slice(s.startLine - 1, s.endLine).join('\n'));
    }
    store.replaceFile(file, sections, bodies);
    result.indexed++;
  }
  return result;
}
