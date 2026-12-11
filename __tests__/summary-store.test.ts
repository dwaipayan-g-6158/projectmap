/**
 * The summaries file: its own SQLite file beside projectmap.db, so a full
 * re-index (which deletes projectmap.db) never throws paid-for summaries away.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { getProjectMapDir } from '../src/directory';
import { SummaryStore, SUMMARIES_FILE, type SummaryRow } from '../src/summaries/summary-store';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summary-store-'));
  dirs.push(d);
  return d;
}
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const row = (target: string, over: Partial<SummaryRow> = {}): SummaryRow => ({
  target, kind: 'file', text: 'Does ' + target, sourceHash: 'h-' + target, model: 'claude-haiku-5-5', createdAt: 1, ...over,
});

describe('SummaryStore', () => {
  it('round-trips a row', () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.projectmap'));
    const s = SummaryStore.open(root, { readOnly: false })!;
    s.put(row('src/a.ts'));
    expect(s.get('src/a.ts', 'file')).toEqual(row('src/a.ts'));
    expect(s.get('src/a.ts', 'dir')).toBeNull();
    s.put(row('src/a.ts', { text: 'new' }));
    expect(s.all('file').map((r) => r.text)).toEqual(['new']);
    s.close();
  });

  it('opens read-only as null when the file is missing, and creates nothing', () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.projectmap'));
    expect(SummaryStore.open(root, { readOnly: true })).toBeNull();
    expect(fs.existsSync(path.join(root, '.projectmap', SUMMARIES_FILE))).toBe(false);
  });

  it('deleteExcept removes only the rows not kept, of that kind', () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.projectmap'));
    const s = SummaryStore.open(root, { readOnly: false })!;
    s.put(row('a')); s.put(row('b')); s.put(row('c')); s.put(row('src', { kind: 'dir' }));
    expect(s.deleteExcept('file', new Set(['b']))).toBe(2);
    expect(s.all().map((r) => r.target + ':' + r.kind).sort()).toEqual(['b:file', 'src:dir']);
    expect(s.version()).toBeGreaterThan(0);
    s.close();
  });

  it('survives a full rebuild of the index', async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export function a() { return 1; }\n');
    const cg = ProjectMap.initSync(root);
    await cg.indexAll();
    cg.close();
    const s = SummaryStore.open(root, { readOnly: false })!;
    s.put(row('src/a.ts'));
    s.close();
    const rebuilt = await ProjectMap.recreate(root);
    await rebuilt.indexAll();
    rebuilt.close();
    expect(fs.existsSync(path.join(getProjectMapDir(root), SUMMARIES_FILE))).toBe(true);
    const again = SummaryStore.open(root, { readOnly: true })!;
    expect(again.get('src/a.ts', 'file')?.text).toBe('Does src/a.ts');
    again.close();
  }, 120_000);
});
