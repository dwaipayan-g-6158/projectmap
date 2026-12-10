/**
 * The Docs block of a codegraph_explore answer: the project's own prose
 * sections that mention what the query names, or, failing that, that match its
 * words. Excerpts are re-read from disk; a doc edited since the last sync is
 * re-split in memory, so its lines are current.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { DOC_MAX_BYTES, isReferenceDoc } from '../docs/doc-files';
import { mentionTail, splitDocSections } from '../docs/doc-sections';
import type { DocSectionRow, DocStore } from '../docs/doc-store';

export const DOCS_HEADER = '**Docs (project documentation that mentions what you asked about)**';
/** Most entries in a full answer; a lean answer (under 18,000 characters) takes two. */
export const DOCS_MAX_ENTRIES = 5;
export const DOCS_LEAN_MAX_ENTRIES = 2;
const DOCS_MAX_CHARS = 3000;
const DOCS_SHARE = 0.15;
const EXCERPT_CHARS = 600;
const EXCERPT_LINES = 12;
const PER_FILE = 2;

/** What the Docs block may spend of an answer built to `maxOutputChars`. */
export function docsCap(maxOutputChars: number): number {
  return Math.min(Math.round(DOCS_SHARE * maxOutputChars), DOCS_MAX_CHARS);
}

const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'not', 'no', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'into', 'as',
  'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'has', 'have', 'had', 'it', 'its', 'this', 'that',
  'these', 'those', 'there', 'here', 'we', 'you', 'they', 'i', 'my', 'our', 'your', 'their', 'what', 'why', 'how',
  'when', 'where', 'which', 'who', 'whom', 'whose', 'can', 'could', 'should', 'would', 'will', 'may', 'might', 'must',
  'use', 'uses', 'used', 'using', 'get', 'set', 'about', 'only', 'all', 'any', 'some', 'there', 'than', 'then',
  'so', 'if', 'else', 'but', 'also', 'does', 'work', 'works', 'code', 'file', 'files',
]);

const TOKEN = /[A-Za-z_$][\w$]*(?:(?:\.|::|#)[A-Za-z_$][\w$]*)*(?:\(\))?|[\w.@-]+(?:\/[\w.@\[\]+-]+)+/g;

/** A token written like code: a capital after its first letter, a digit, `_`, `.`, `::`, `#` or `/`. */
function isCodeLike(token: string): boolean {
  return /[0-9_.#/]|::/.test(token) || /[A-Z]/.test(token.slice(1));
}

/** True when the query has nothing written like code: a question in words. */
export function isProseQuery(query: string): boolean {
  if (query.includes('`')) return false;
  for (const m of query.matchAll(TOKEN)) if (isCodeLike(m[0])) return false;
  return true;
}

export function docLookup(query: string): { tokens: string[]; tails: string[]; words: string[] } {
  const tokens = new Set<string>();
  const tails = new Set<string>();
  const words = new Set<string>();
  for (const m of query.matchAll(TOKEN)) {
    const t = m[0].endsWith('()') ? m[0].slice(0, -2) : m[0];
    if (STOP.has(t.toLowerCase())) continue;
    tokens.add(t);
    if (isCodeLike(t)) tails.add(mentionTail(t));
  }
  for (const m of query.toLowerCase().matchAll(/[\p{L}\p{N}_]+/gu)) {
    if (m[0].length >= 3 && !STOP.has(m[0])) words.add(m[0]);
  }
  return { tokens: [...tokens], tails: [...tails], words: [...words] };
}

/** Sections that mention the query's names, else that match its words; never a changelog or licence. */
export function findDocEntries(store: DocStore, query: string, limit: number): DocSectionRow[] {
  const { tokens, tails, words } = docLookup(query);
  let rows = store.sectionsMentioning(tokens, tails, limit * 4, isReferenceDoc);
  if (rows.length === 0) rows = store.searchSections(words, limit * 4, isReferenceDoc);
  const perFile = new Map<string, number>();
  const out: DocSectionRow[] = [];
  for (const r of rows) {
    const n = perFile.get(r.filePath) ?? 0;
    if (n >= PER_FILE) continue;
    perFile.set(r.filePath, n + 1);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

interface CurrentSection { headingPath: string; startLine: number; endLine: number; lines: string[] }

/** The section as it is on disk now: as indexed, or found again by heading in an edited file. */
function currentSection(projectRoot: string, row: DocSectionRow): CurrentSection | null {
  let text: string;
  try {
    const full = path.join(projectRoot, row.filePath);
    if (fs.statSync(full).size > DOC_MAX_BYTES) return null;
    text = fs.readFileSync(full, 'utf8');
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  if (createHash('sha256').update(text).digest('hex') === row.contentHash) {
    return { headingPath: row.headingPath, startLine: row.startLine, endLine: row.endLine, lines };
  }
  let best: CurrentSection | null = null;
  for (const s of splitDocSections(text, row.kind)) {
    if (s.headingPath !== row.headingPath) continue;
    if (!best || Math.abs(s.startLine - row.startLine) < Math.abs(best.startLine - row.startLine)) {
      best = { headingPath: s.headingPath, startLine: s.startLine, endLine: s.endLine, lines };
    }
  }
  return best;
}

function excerptOf(sec: CurrentSection): string[] {
  const out: string[] = [];
  let chars = 0;
  // A section's first line is its heading, already in the entry's label.
  const from = sec.headingPath === '' ? sec.startLine : sec.startLine + 1;
  for (let ln = from; ln <= sec.endLine && out.length < EXCERPT_LINES; ln++) {
    const line = (sec.lines[ln - 1] ?? '').trimEnd();
    if (line.trim() === '' || /^[=\-~^`'"*+#:.]{3,}\s*$/.test(line)) continue;
    if (chars + line.length > EXCERPT_CHARS && out.length > 0) break;
    out.push('  > ' + line.slice(0, EXCERPT_CHARS));
    chars += line.length;
  }
  return out;
}

/** The Docs block, at most `room` characters and `maxEntries` entries; '' when nothing fits. */
export function renderDocsBlock(entries: DocSectionRow[], projectRoot: string, room: number, maxEntries: number): string {
  const parts: string[] = [];
  let used = DOCS_HEADER.length + 3;
  for (const row of entries) {
    if (parts.length >= maxEntries) break;
    const sec = currentSection(projectRoot, row);
    if (!sec) continue;
    const label = sec.headingPath || path.posix.basename(row.filePath);
    const head = '- `' + label + '` — `' + row.filePath + ':' + sec.startLine + '-' + sec.endLine + '`';
    let excerpt = excerptOf(sec);
    let entry = [head, ...excerpt].join('\n');
    while (used + entry.length + 1 > room && excerpt.length > 0) {
      excerpt = excerpt.slice(0, -1);
      entry = [head, ...excerpt].join('\n');
    }
    if (used + entry.length + 1 > room) break;
    parts.push(entry);
    used += entry.length + 1;
  }
  return parts.length === 0 ? '' : [DOCS_HEADER, '', ...parts, ''].join('\n');
}
