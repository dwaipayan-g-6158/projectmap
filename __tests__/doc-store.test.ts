import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { DatabaseConnection } from '../src/db';
import { CURRENT_SCHEMA_VERSION, getCurrentVersion, runMigrations } from '../src/db/migrations';
import { DocStore } from '../src/docs/doc-store';
import type { DocSection } from '../src/docs/doc-sections';

let dir: string;
let db: DatabaseConnection;
const file = (p: string, hash = 'h1') => ({ path: p, contentHash: hash, kind: 'markdown' as const, size: 10, mtimeMs: 1 });
const sec = (headingPath: string, startLine: number, endLine: number, mentions: string[] = []): DocSection => ({ headingPath, startLine, endLine, mentions });
const count = (sql: string) => (db.getDb().prepare(sql).get() as { c: number }).c;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-docstore-'));
  db = DatabaseConnection.initialize(path.join(dir, 'projectmap.db'));
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('schema v18', () => {
  it('a fresh database has the doc tables at the current version', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(18);
    expect(getCurrentVersion(db.getDb())).toBe(18);
    const names = (db.getDb().prepare("SELECT name FROM sqlite_master WHERE name LIKE 'doc_%' AND type IN ('table','trigger')").all() as Array<{ name: string }>).map((r) => r.name);
    for (const t of ['doc_files', 'doc_sections', 'doc_mentions', 'doc_sections_fts', 'doc_sections_ad']) expect(names).toContain(t);
  });

  it('a v17 database migrates to v18, and again changes nothing', () => {
    db.getDb().exec(`DROP TRIGGER doc_sections_ad; DROP TABLE doc_sections_fts; DROP TABLE doc_mentions; DROP TABLE doc_sections; DROP TABLE doc_files;
      DELETE FROM schema_versions WHERE version >= 18;
      INSERT OR IGNORE INTO schema_versions(version, applied_at, description) VALUES (17, 0, 'legacy');`);
    expect(new DocStore(db.getDb()).available()).toBe(false);
    runMigrations(db.getDb(), 17);
    expect(getCurrentVersion(db.getDb())).toBe(18);
    const store = new DocStore(db.getDb());
    expect(store.available()).toBe(true);
    expect(store.ftsAvailable()).toBe(true);
    db.getDb().exec('DELETE FROM schema_versions WHERE version >= 18');
    runMigrations(db.getDb(), 17);
    expect(getCurrentVersion(db.getDb())).toBe(18);
  });
});

describe('DocStore', () => {
  it('stores a file and finds its sections by word and by mention', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('README.md'), [sec('Intro', 1, 3, []), sec('Intro > Billing', 4, 9, ['Billing.refund', 'chargeCustomer'])],
      ['Intro\nWe run a daemon so queries stay warm.', 'Billing\nCall chargeCustomer then Billing.refund.']);
    expect(s.searchSections(['daemon'], 10).map((r) => r.headingPath)).toEqual(['Intro']);
    expect(s.sectionsMentioning([], ['refund'], 10).map((r) => r.headingPath)).toEqual(['Intro > Billing']);
    expect(s.sectionsMentioning(['chargeCustomer'], [], 10)[0]).toMatchObject({ filePath: 'README.md', startLine: 4, endLine: 9, kind: 'markdown', contentHash: 'h1' });
    expect(s.counts()).toEqual({ files: 1, sections: 2 });
    expect(s.listFiles()).toEqual([file('README.md')]);
    expect(s.fileByPath('README.md')).toMatchObject({ path: 'README.md' });
    expect(s.filesByBasename('README.md').map((f) => f.path)).toEqual(['README.md']);
    expect(s.sectionsOf('README.md').map((r) => r.headingPath)).toEqual(['Intro', 'Intro > Billing']);
  });

  it('ranks sections by how many of the names they mention', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('a.md'), [sec('One', 1, 2, ['foo']), sec('Two', 3, 4, ['foo', 'bar'])], ['x', 'y']);
    expect(s.sectionsMentioning(['foo', 'bar'], [], 10).map((r) => r.headingPath)).toEqual(['Two', 'One']);
  });

  it('deleting a file leaves no sections, mentions or text matches', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('README.md'), [sec('A', 1, 2, ['foo'])], ['daemon text']);
    s.deleteFile('README.md');
    expect(count('SELECT count(*) AS c FROM doc_sections')).toBe(0);
    expect(count('SELECT count(*) AS c FROM doc_mentions')).toBe(0);
    expect(count("SELECT count(*) AS c FROM doc_sections_fts WHERE doc_sections_fts MATCH 'daemon'")).toBe(0);
    expect(s.searchSections(['daemon'], 10)).toEqual([]);
  });

  it('replacing a file keeps only the new version', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('README.md'), [sec('Old', 1, 2, ['foo'])], ['old daemon words']);
    s.replaceFile(file('README.md', 'h2'), [sec('New', 1, 2, ['bar'])], ['new words']);
    expect(s.sectionsOf('README.md').map((r) => r.headingPath)).toEqual(['New']);
    expect(s.searchSections(['daemon'], 10)).toEqual([]);
    expect(s.sectionsMentioning(['foo'], ['foo'], 10)).toEqual([]);
    expect(s.listFiles()[0]!.contentHash).toBe('h2');
  });

  it('skips excluded files before the limit', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('CHANGELOG.md'), Array.from({ length: 30 }, (_, i) => sec('v' + i, i * 2 + 1, i * 2 + 2, ['foo'])), Array.from({ length: 30 }, () => 'daemon foo'));
    s.replaceFile(file('README.md'), [sec('Usage', 1, 2, ['foo'])], ['daemon foo']);
    const notLog = (p: string) => p === 'CHANGELOG.md';
    expect(s.sectionsMentioning(['foo'], [], 5, notLog).map((r) => r.filePath)).toEqual(['README.md']);
    expect(s.searchSections(['daemon'], 5, notLog).map((r) => r.filePath)).toEqual(['README.md']);
  });

  it('ranks sections holding every word above those repeating one', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('a.md'), [sec('Noise', 1, 2)], ['node backend node backend node node node backend node']);
    s.replaceFile(file('b.md'), [sec('Storage', 1, 2)], ['node:sqlite is the only backend']);
    expect(s.searchSections(['node', 'sqlite', 'backend'], 5).map((r) => r.filePath)).toEqual(['b.md', 'a.md']);
  });

  it('handles many names in one lookup', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('a.md'), [sec('A', 1, 2, ['n1499'])], ['x']);
    const names = Array.from({ length: 1500 }, (_, i) => 'n' + i);
    expect(s.sectionsMentioning(names, names, 10).map((r) => r.headingPath)).toEqual(['A']);
  });

  it('answers empty without the doc tables', () => {
    db.getDb().exec('DROP TRIGGER doc_sections_ad; DROP TABLE doc_sections_fts; DROP TABLE doc_mentions; DROP TABLE doc_sections; DROP TABLE doc_files;');
    const s = new DocStore(db.getDb());
    expect(s.available()).toBe(false);
    expect(s.ftsAvailable()).toBe(false);
    expect(s.listFiles()).toEqual([]);
    expect(s.searchSections(['x'], 5)).toEqual([]);
    expect(s.sectionsMentioning(['x'], ['x'], 5)).toEqual([]);
    expect(s.fileByPath('README.md')).toBeNull();
    expect(s.filesByBasename('README.md')).toEqual([]);
    expect(s.sectionsOf('README.md')).toEqual([]);
    expect(s.counts()).toEqual({ files: 0, sections: 0 });
  });

  it('without the text index, mentions still work and word search is empty', () => {
    db.getDb().exec('DROP TRIGGER doc_sections_ad; DROP TABLE doc_sections_fts;');
    const s = new DocStore(db.getDb());
    expect(s.ftsAvailable()).toBe(false);
    s.replaceFile(file('a.md'), [sec('A', 1, 2, ['foo'])], ['daemon']);
    expect(s.searchSections(['daemon'], 5)).toEqual([]);
    expect(s.sectionsMentioning(['foo'], [], 5).map((r) => r.headingPath)).toEqual(['A']);
    s.deleteFile('a.md');
    expect(s.counts()).toEqual({ files: 0, sections: 0 });
  });

  it('word search ignores FTS syntax in words', () => {
    const s = new DocStore(db.getDb());
    s.replaceFile(file('a.md'), [sec('A', 1, 2)], ['why "quoted" NEAR stuff']);
    expect(() => s.searchSections(['"quoted"', 'NEAR', 'a*b', '('], 5)).not.toThrow();
  });
});
