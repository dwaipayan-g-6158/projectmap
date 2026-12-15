/**
 * AI-written summaries, in their own file beside projectmap.db
 * (`.projectmap/summaries.db`). A full `projectmap index` deletes and
 * recreates projectmap.db, so summaries kept there would be paid for again on
 * every rebuild. Light: explore opens it read-only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createDatabase, type SqliteDatabase } from '../db/sqlite-adapter';
import { getProjectMapDir } from '../directory';

export const SUMMARIES_FILE = 'summaries.db';

export type SummaryKind = 'file' | 'dir';

export interface SummaryRow { target: string; kind: SummaryKind; text: string; sourceHash: string; model: string; createdAt: number }

const COLUMNS = 'target, kind, text, source_hash AS sourceHash, model, created_at AS createdAt';

export class SummaryStore {
  private constructor(private readonly db: SqliteDatabase, private readonly writable: boolean) {}

  /** Read-only answers null when there is no summaries file (nothing is created). */
  static open(root: string, opts: { readOnly: boolean }): SummaryStore | null {
    const dir = getProjectMapDir(root);
    const file = path.join(dir, SUMMARIES_FILE);
    if (opts.readOnly) {
      if (!fs.existsSync(file)) return null;
      try {
        const store = new SummaryStore(createDatabase(file, { readOnly: true }).db, false);
        return store.hasTable() ? store : (store.close(), null);
      } catch {
        return null;
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    const db = createDatabase(file).db;
    db.exec(`CREATE TABLE IF NOT EXISTS summaries (
      target TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, source_hash TEXT NOT NULL,
      model TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (target, kind));
      CREATE TABLE IF NOT EXISTS summaries_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);`);
    return new SummaryStore(db, true);
  }

  private hasTable(): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'summaries' AND type = 'table'").get() !== undefined;
  }

  get(target: string, kind: SummaryKind): SummaryRow | null {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM summaries WHERE target = ? AND kind = ?`).get(target, kind) as SummaryRow | undefined) ?? null;
  }

  put(row: SummaryRow): void {
    this.db.prepare(`INSERT INTO summaries (target, kind, text, source_hash, model, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(target, kind) DO UPDATE SET text = excluded.text, source_hash = excluded.source_hash, model = excluded.model, created_at = excluded.created_at`)
      .run(row.target, row.kind, row.text, row.sourceHash, row.model, row.createdAt);
    this.bump();
  }

  all(kind?: SummaryKind): SummaryRow[] {
    const rows = kind
      ? this.db.prepare(`SELECT ${COLUMNS} FROM summaries WHERE kind = ? ORDER BY target`).all(kind)
      : this.db.prepare(`SELECT ${COLUMNS} FROM summaries ORDER BY kind, target`).all();
    return rows as unknown as SummaryRow[];
  }

  /** Delete the rows of `kind` whose target is not in `keep`; returns how many went. */
  deleteExcept(kind: SummaryKind, keep: Set<string>): number {
    const gone = this.all(kind).filter((r) => !keep.has(r.target));
    const del = this.db.prepare('DELETE FROM summaries WHERE target = ? AND kind = ?');
    for (const r of gone) del.run(r.target, kind);
    if (gone.length) this.bump();
    return gone.length;
  }

  /**
   * Changes with every write, for cache keys. A counter kept in the file, not
   * its mtime: SQLite may write to a sidecar and leave the main file's mtime alone.
   */
  version(): number {
    try {
      const r = this.db.prepare("SELECT v FROM summaries_meta WHERE k = 'version'").get() as { v: number } | undefined;
      return r?.v ?? 0;
    } catch {
      return 0;
    }
  }

  private bump(): void {
    if (!this.writable) return;
    this.db.prepare("INSERT INTO summaries_meta (k, v) VALUES ('version', 1) ON CONFLICT(k) DO UPDATE SET v = v + 1").run();
  }

  /** Run `work` as one commit: every write in it lands, or none does. */
  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  close(): void { this.db.close(); }
}
