/**
 * The Docs block of a projectmap_explore answer: the project's own prose
 * sections that mention what the query names, or, failing that, that match its
 * words. Excerpts are re-read from disk; a doc edited since the last sync is
 * re-split in memory, so its lines are current.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { DOC_MAX_BYTES, isProseDocPath, isReferenceDoc, looksKeyValue } from '../docs/doc-files';
import { mentionTail, splitDocSections } from '../docs/doc-sections';
import type { DocSectionRow, DocStore } from '../docs/doc-store';
import { validatePathWithinRoot } from '../utils';
import { SUMMARY_LABEL, type SummaryView } from '../summaries/fresh';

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

/**
 * Sections that mention the query's names, else that match its words; never a
 * changelog or licence. A question in words has no names: a list that writes
 * one of its words in backticks is not what it asks about, so it goes
 * straight to the word search, which weights headings up.
 */
export function findDocEntries(store: DocStore, query: string, limit: number): DocSectionRow[] {
  const { tokens, tails, words } = docLookup(query);
  // An exact name (a backticked mention, a config key path) ranks every kind
  // of file alike: the config section that defines `database.host` is as
  // much the answer as the doc that names it.
  let rows = isProseQuery(query) ? [] : store.sectionsMentioning(tokens, tails, limit * 4, isReferenceDoc);
  if (rows.length === 0) {
    // A match on words alone puts prose first: config and other text files
    // (fixtures, CSV, SQL) fill the block only when no prose section matched.
    rows = store.searchSections(words, limit * 4, (p) => isReferenceDoc(p) || !isProseDocPath(p));
    if (rows.length === 0) rows = store.searchSections(words, limit * 4, isReferenceDoc);
  }
  const perFile = new Map<string, number>();
  const out: DocSectionRow[] = [];
  for (const r of rows) {
    const n = perFile.get(r.filePath) ?? 0;
    if (n >= PER_FILE) continue;
    perFile.set(r.filePath, n + 1);
    out.push(r.kind === 'config' ? { ...r, keys: store.mentionsOf(r.id) } : r);
    if (out.length >= limit) break;
  }
  return out;
}

interface CurrentSection { headingPath: string; startLine: number; endLine: number; lines: string[] }

/** The section as it is on disk now: as indexed, or found again by heading in an edited file. */
function currentSection(projectRoot: string, row: DocSectionRow): CurrentSection | null {
  // A config file is never opened to answer: its lines hold values.
  if (row.kind === 'config') return null;
  let text: string;
  try {
    // Never through a link that leaves the project (#527).
    const full = validatePathWithinRoot(projectRoot, row.filePath);
    if (!full) return null;
    if (fs.statSync(full).size > DOC_MAX_BYTES) return null;
    text = fs.readFileSync(full, 'utf8');
  } catch {
    return null;
  }
  // A text file edited into key = value lines since it was indexed is not quoted.
  if (row.kind === 'other' && looksKeyValue(text)) return null;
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
export function renderDocsBlock(entries: DocSectionRow[], projectRoot: string, room: number, maxEntries: number, summaries: SummaryView | null = null): string {
  const parts: string[] = [];
  const summarized = new Set<string>();
  let used = DOCS_HEADER.length + 3;
  // A file's AI-written summary, labelled, on its first entry only, while it matches the file.
  const summaryOf = (row: DocSectionRow): string | null => {
    if (!summaries || summarized.has(row.filePath)) return null;
    const text = summaries.file(row.filePath, row.contentHash);
    return text ? '  ' + SUMMARY_LABEL + ' ' + text : null;
  };
  for (const row of entries) {
    if (parts.length >= maxEntries) break;
    if (row.kind === 'config') {
      const plain = configEntry(row);
      const summary = summaryOf(row);
      const nl = plain.indexOf('\n');
      const withSummary = summary ? (nl < 0 ? plain + '\n' + summary : plain.slice(0, nl) + '\n' + summary + plain.slice(nl)) : plain;
      const entry = used + withSummary.length + 1 <= room ? withSummary : plain;
      if (used + entry.length + 1 > room) break;
      if (entry !== plain) summarized.add(row.filePath);
      parts.push(entry);
      used += entry.length + 1;
      continue;
    }
    const sec = currentSection(projectRoot, row);
    if (!sec) continue;
    const label = sec.headingPath || path.posix.basename(row.filePath);
    const head = '- `' + label + '` — `' + row.filePath + ':' + sec.startLine + '-' + sec.endLine + '`';
    let summary = summaryOf(row);
    let excerpt = excerptOf(sec);
    const build = () => [head, ...(summary ? [summary] : []), ...excerpt].join('\n');
    let entry = build();
    // Over the room, the summary goes before any line of the section's own text.
    while (used + entry.length + 1 > room && (summary || excerpt.length > 0)) {
      if (summary) summary = null;
      else excerpt = excerpt.slice(0, -1);
      entry = build();
    }
    if (used + entry.length + 1 > room) break;
    if (summary) summarized.add(row.filePath);
    parts.push(entry);
    used += entry.length + 1;
  }
  return parts.length === 0 ? '' : [DOCS_HEADER, '', ...parts, ''].join('\n');
}

/** A config section from its stored key paths: the file is never opened, so no value can be shown. */
function configEntry(row: DocSectionRow): string {
  const label = row.headingPath || path.posix.basename(row.filePath);
  const head = '- `' + label + '` — `' + row.filePath + ':' + row.startLine + '-' + row.endLine + '`';
  const keys: string[] = [];
  let chars = 0;
  for (const k of row.keys ?? []) {
    if (chars + k.length > EXCERPT_CHARS) break;
    keys.push(k);
    chars += k.length + 2;
  }
  const more = (row.keys?.length ?? 0) - keys.length;
  return keys.length === 0 ? head : head + '\n  keys: ' + keys.join(', ') + (more > 0 ? ', …and ' + more + ' more' : '');
}

export interface NamedDocFile { path: string; start?: number; end?: number }

const FILE_KNOWN_UPPER = /^[A-Z][A-Z0-9_-]*$/;

/**
 * Doc files a query names: a token equal to an indexed doc path (optionally
 * `:N` or `:N-M`), or a file name that matches one doc file (or the one at the
 * project root). The rest of the query is handed back for the code search.
 */
export function extractDocFileMentions(
  rawQuery: string,
  store: DocStore,
  hasCodeFile: (p: string) => boolean = () => false,
): { files: NamedDocFile[]; strippedQuery: string } {
  const files: NamedDocFile[] = [];
  const kept: string[] = [];
  for (const tok of rawQuery.split(/\s+/)) {
    if (!tok) continue;
    const clean = tok.replace(/^[`'"(\[]+|[`'"),\];?!]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
    const m = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/.exec(clean);
    const want = m?.[1] ?? '';
    const looksLikeFile = want.includes('.') || want.includes('/') || FILE_KNOWN_UPPER.test(want);
    let found: string | undefined;
    if (want && looksLikeFile) {
      found = store.fileByPath(want)?.path;
      if (!found && !want.includes('/')) {
        const byName = store.filesByBasename(want);
        found = byName.length === 1 ? byName[0]!.path : byName.find((f) => !f.path.includes('/'))?.path;
      }
    }
    // A file the code index has (YAML) is the code index's to answer.
    if (found && hasCodeFile(found)) found = undefined;
    if (found && !files.some((f) => f.path === found)) {
      const start = m?.[2] ? Number(m[2]) : undefined;
      const end = m?.[3] ? Number(m[3]) : start;
      files.push({ path: found, start, end: m?.[2] ? end : undefined });
    } else if (!found) {
      kept.push(tok);
    }
  }
  return { files, strippedQuery: kept.join(' ').trim() };
}

const FENCE_LANG: Record<string, string> = { markdown: 'markdown', rst: 'rst', adoc: 'asciidoc', text: 'text' };

/**
 * A doc file's text, line-numbered like code, in at most `room` characters.
 * Cut at a line, with where it continues; '' when not even its header fits.
 */
export function renderDocFile(projectRoot: string, file: NamedDocFile, kind: string, room: number, store?: DocStore): string {
  // A config file is never opened to answer: its lines hold values. Its
  // outline comes from the stored key paths.
  if (kind === 'config') return store ? renderConfigOutline(store, file, room) : '';
  let text: string;
  try {
    // Never through a link that leaves the project (#527).
    const full = validatePathWithinRoot(projectRoot, file.path);
    if (!full) return '';
    if (fs.statSync(full).size > DOC_MAX_BYTES) return '';
    text = fs.readFileSync(full, 'utf8');
  } catch {
    return '';
  }
  if (kind === 'other' && looksKeyValue(text)) return '';
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const first = Math.min(Math.max(file.start ?? 1, 1), lines.length);
  const last = Math.min(Math.max(file.end ?? lines.length, first), lines.length);
  const head = ['**`' + file.path + '`** (documentation)', '', '```' + (FENCE_LANG[kind] ?? 'text')];
  const NOTE_ROOM = 160;
  let used = head.join('\n').length + 5;
  const body: string[] = [];
  let ln = first;
  for (; ln <= last; ln++) {
    const line = ln + '\t' + (lines[ln - 1] ?? '');
    if (used + line.length + 1 + (ln < last ? NOTE_ROOM : 0) > room) break;
    body.push(line);
    used += line.length + 1;
  }
  if (body.length === 0) return '';
  const out = [...head, ...body, '```'];
  if (ln <= last) {
    out.push('', 'File continues at line ' + ln + '; ask projectmap_explore for "' + file.path + ':' + ln + '-' + Math.min(last, ln + body.length - 1) + '" to see more.');
  }
  return out.join('\n');
}

/** A config file as its key outline, from the doc index alone: `line\tsection: key paths`. */
function renderConfigOutline(store: DocStore, file: NamedDocFile, room: number): string {
  const first = file.start ?? 1;
  const last = file.end ?? Number.MAX_SAFE_INTEGER;
  const head = ['**`' + file.path + '`** (config: key names only)', ''];
  let used = head.join('\n').length;
  const body: string[] = [];
  for (const s of store.sectionsOf(file.path)) {
    if (s.endLine < first || s.startLine > last) continue;
    const keys = store.mentionsOf(s.id).filter((k) => k !== s.headingPath);
    const label = s.headingPath || path.posix.basename(file.path);
    const line = s.startLine + '\t' + label + (keys.length > 0 ? ': ' + keys.join(', ') : '');
    if (used + line.length + 1 > room) break;
    body.push(line);
    used += line.length + 1;
  }
  return body.length === 0 ? '' : [...head, ...body].join('\n');
}
