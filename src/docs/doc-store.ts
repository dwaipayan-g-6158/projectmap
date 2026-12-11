/**
 * Reads and writes the doc index (schema v18): prose files, their sections, the
 * code-like names each section mentions, and a text index over the sections.
 * Light: explore reads through it. Every read answers empty on a database
 * built before v18, so an old index answers as it did.
 */
import type { SqliteDatabase } from '../db/sqlite-adapter';
import type { DocKind } from './doc-files';
import { mentionTail, type DocSection } from './doc-sections';

/**
 * What the doc index holds, by version: 1 read prose only; 2 reads config keys
 * and every other text file. An index stamped with another version is rebuilt
 * once on its next index or sync (the code graph is left alone).
 */
export const DOC_INDEX_VERSION = 2;

export interface DocFileRow { path: string; contentHash: string; kind: DocKind; size: number; mtimeMs: number }
export interface DocSectionRow {
  id: number; filePath: string; headingPath: string; startLine: number; endLine: number; kind: DocKind; contentHash: string;
  /** A config section's key paths, attached for rendering: its file is never opened to answer. */
  keys?: string[];
}

const BATCH = 500;
const SECTION_COLUMNS = 's.id AS id, s.file_path AS filePath, s.heading_path AS headingPath, s.start_line AS startLine, s.end_line AS endLine, d.kind AS kind, d.content_hash AS contentHash';
const FTS_WORD = /[\p{L}\p{N}_]+/gu;

export class DocStore {
  constructor(private readonly db: SqliteDatabase) {}

  private has(name: string): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = ? AND type = 'table'").get(name) !== undefined;
  }

  available(): boolean { return this.has('doc_files'); }
  ftsAvailable(): boolean { return this.has('doc_sections_fts'); }

  listFiles(): DocFileRow[] {
    if (!this.available()) return [];
    return this.db.prepare('SELECT path, content_hash AS contentHash, kind, size, mtime_ms AS mtimeMs FROM doc_files ORDER BY path').all() as unknown as DocFileRow[];
  }

  fileByPath(path: string): DocFileRow | null {
    if (!this.available()) return null;
    return (this.db.prepare('SELECT path, content_hash AS contentHash, kind, size, mtime_ms AS mtimeMs FROM doc_files WHERE path = ?').get(path) as DocFileRow | undefined) ?? null;
  }

  filesByBasename(name: string): DocFileRow[] {
    const lower = name.toLowerCase();
    return this.listFiles().filter((f) => f.path.slice(f.path.lastIndexOf('/') + 1).toLowerCase() === lower);
  }

  sectionsOf(path: string): DocSectionRow[] {
    if (!this.available()) return [];
    return this.db.prepare(`SELECT ${SECTION_COLUMNS} FROM doc_sections s JOIN doc_files d ON d.path = s.file_path WHERE s.file_path = ? ORDER BY s.start_line`).all(path) as unknown as DocSectionRow[];
  }

  counts(): { files: number; sections: number } {
    if (!this.available()) return { files: 0, sections: 0 };
    const files = (this.db.prepare('SELECT count(*) AS c FROM doc_files').get() as { c: number }).c;
    const sections = (this.db.prepare('SELECT count(*) AS c FROM doc_sections').get() as { c: number }).c;
    return { files, sections };
  }

  /** Replace everything stored for one file, in one transaction. `bodies[i]` is section i's text. */
  replaceFile(file: DocFileRow, sections: DocSection[], bodies: string[]): void {
    const fts = this.ftsAvailable();
    this.db.transaction(() => {
      this.deleteRows(file.path);
      this.db.prepare('INSERT INTO doc_files (path, content_hash, kind, size, mtime_ms, indexed_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(file.path, file.contentHash, file.kind, file.size, file.mtimeMs, Date.now());
      const addSection = this.db.prepare('INSERT INTO doc_sections (file_path, heading_path, start_line, end_line) VALUES (?, ?, ?, ?)');
      const addText = fts ? this.db.prepare('INSERT INTO doc_sections_fts (rowid, heading_path, body) VALUES (?, ?, ?)') : null;
      const addMention = this.db.prepare('INSERT INTO doc_mentions (section_id, token, tail) VALUES (?, ?, ?)');
      sections.forEach((s, i) => {
        const id = Number(addSection.run(file.path, s.headingPath, s.startLine, s.endLine).lastInsertRowid);
        addText?.run(id, s.headingPath, bodies[i] ?? '');
        for (const token of s.mentions) addMention.run(id, token, mentionTail(token));
      });
    })();
  }

  /** Record a new size and mtime for a file whose content did not change. */
  touchFile(file: DocFileRow): void {
    if (!this.available()) return;
    this.db.prepare('UPDATE doc_files SET size = ?, mtime_ms = ? WHERE path = ?').run(file.size, file.mtimeMs, file.path);
  }

  deleteFile(path: string): void {
    if (!this.available()) return;
    this.db.transaction(() => this.deleteRows(path))();
  }

  /** A section's stored mentions (a config section's key paths), sorted. */
  mentionsOf(sectionId: number): string[] {
    if (!this.available()) return [];
    const rows = this.db.prepare('SELECT DISTINCT token FROM doc_mentions WHERE section_id = ? ORDER BY token').all(sectionId) as Array<{ token: string }>;
    return rows.map((r) => r.token);
  }

  /** Every doc row, for a doc index rebuilt from scratch (a new doc index version). */
  clearAll(): void {
    if (!this.available()) return;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM doc_mentions').run();
      this.db.prepare('DELETE FROM doc_sections').run();
      this.db.prepare('DELETE FROM doc_files').run();
    })();
  }

  private deleteRows(path: string): void {
    // Explicit, not left to the cascade: the FTS rows go through the trigger on doc_sections.
    this.db.prepare('DELETE FROM doc_mentions WHERE section_id IN (SELECT id FROM doc_sections WHERE file_path = ?)').run(path);
    this.db.prepare('DELETE FROM doc_sections WHERE file_path = ?').run(path);
    this.db.prepare('DELETE FROM doc_files WHERE path = ?').run(path);
  }

  /** Sections mentioning any of `tokens` exactly, or a name whose tail is one of `tails`; most distinct matches first. */
  sectionsMentioning(tokens: string[], tails: string[], limit: number, exclude?: (filePath: string) => boolean): DocSectionRow[] {
    if (!this.available() || limit <= 0) return [];
    const matched = new Map<number, Set<string>>();
    const collect = (column: 'token' | 'tail', values: string[]) => {
      const unique = [...new Set(values)];
      for (let i = 0; i < unique.length; i += BATCH) {
        const chunk = unique.slice(i, i + BATCH);
        const rows = this.db.prepare(`SELECT section_id AS id, token FROM doc_mentions WHERE ${column} IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{ id: number; token: string }>;
        for (const r of rows) {
          let set = matched.get(r.id);
          if (!set) matched.set(r.id, (set = new Set()));
          set.add(r.token);
        }
      }
    };
    collect('token', tokens);
    collect('tail', tails);
    if (matched.size === 0) return [];
    const rows = this.rowsById([...matched.keys()]).filter((r) => !exclude?.(r.filePath));
    rows.sort((a, b) => matched.get(b.id)!.size - matched.get(a.id)!.size
      || (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0)
      || a.startLine - b.startLine);
    return rows.slice(0, limit);
  }

  private rowsById(ids: number[]): DocSectionRow[] {
    const out: DocSectionRow[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      out.push(...(this.db.prepare(`SELECT ${SECTION_COLUMNS} FROM doc_sections s JOIN doc_files d ON d.path = s.file_path WHERE s.id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as unknown as DocSectionRow[]));
    }
    return out;
  }

  /** Best text matches for any of `words`, heading matches weighted up. */
  searchSections(words: string[], limit: number, exclude?: (filePath: string) => boolean): DocSectionRow[] {
    if (limit <= 0 || !this.available() || !this.ftsAvailable()) return [];
    const terms = new Set<string>();
    for (const w of words) for (const m of w.matchAll(FTS_WORD)) terms.add(m[0].toLowerCase());
    if (terms.size === 0) return [];
    const quoted = [...terms].map((t) => `"${t}"`);
    try {
      // Read past excluded files: a changelog can hold every top hit.
      const stmt = this.db.prepare(`SELECT ${SECTION_COLUMNS} FROM doc_sections_fts f JOIN doc_sections s ON s.id = f.rowid JOIN doc_files d ON d.path = s.file_path WHERE doc_sections_fts MATCH ? ORDER BY bm25(doc_sections_fts, 5.0, 1.0)`);
      const out: DocSectionRow[] = [];
      const seen = new Set<number>();
      // Sections holding every word first, then any word: a section that
      // repeats one common word must not outrank the one about all of them.
      const passes = quoted.length > 1 ? [quoted.join(' AND '), quoted.join(' OR ')] : [quoted.join(' OR ')];
      for (const match of passes) {
        for (const row of stmt.iterate(match) as Iterable<DocSectionRow>) {
          if (seen.has(row.id) || exclude?.(row.filePath)) continue;
          seen.add(row.id);
          out.push(row);
          if (out.length >= limit) return out;
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}
