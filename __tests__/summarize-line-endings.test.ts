/**
 * A line-ending flip (CRLF <-> LF) changes a file's hash and not its meaning:
 * `reconcileLineEndings` re-stamps the stored summary instead of paying for it again.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { SummaryStore, type SummaryRow } from '../src/summaries/summary-store';
import { reconcileLineEndings } from '../src/summaries/summarize';
import { sha256Hex } from '../src/summaries/fresh';
import { hashContent } from '../src/extraction';
import type { SummaryInput } from '../src/summaries/select';

const dirs: string[] = [];
const open: SummaryStore[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function store(): SummaryStore {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-line-endings-'));
  dirs.push(d);
  fs.mkdirSync(path.join(d, '.codegraph'));
  const s = SummaryStore.open(d, { readOnly: false })!;
  open.push(s);
  return s;
}

const LF = 'export const a = 1;\nexport const b = 2;\n';
const CRLF = LF.replace(/\n/g, '\r\n');
const real = (p: string, text: string, kind: SummaryInput['sourceKind'] = 'code'): SummaryInput =>
  ({ path: p, sourceKind: kind, sourceHash: sha256Hex(text), text, estTokens: 1 });
const row = (target: string, hash: string): SummaryRow =>
  ({ target, kind: 'file', text: 'Stored words.', sourceHash: hash, model: 'm', createdAt: 1 });

describe('reconcileLineEndings', () => {
  it('re-stamps a file that only changed from LF to CRLF', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex(LF)));
    const r = reconcileLineEndings([real('src/a.ts', CRLF)], s, { write: true });
    expect(r.files).toEqual(['src/a.ts']);
    expect(s.get('src/a.ts', 'file')).toMatchObject({ sourceHash: sha256Hex(CRLF), text: 'Stored words.', model: 'm', createdAt: 1 });
  });

  it('re-stamps the reverse flip, CRLF to LF', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex(CRLF)));
    const r = reconcileLineEndings([real('src/a.ts', LF)], s, { write: true });
    expect(r.files).toEqual(['src/a.ts']);
    expect(s.get('src/a.ts', 'file')?.sourceHash).toBe(sha256Hex(LF));
  });

  it('leaves a file that was really edited, even when it was also flipped', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex(LF)));
    const r = reconcileLineEndings([real('src/a.ts', CRLF.replace('1', '9'))], s, { write: true });
    expect(r.files).toEqual([]);
    expect(s.get('src/a.ts', 'file')?.sourceHash).toBe(sha256Hex(LF));
  });

  it('leaves a file whose index hash does not match its text', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex(LF)));
    const r = reconcileLineEndings([{ ...real('src/a.ts', CRLF), sourceHash: 'index-is-behind' }], s, { write: true });
    expect(r.files).toEqual([]);
    expect(s.get('src/a.ts', 'file')?.sourceHash).toBe(sha256Hex(LF));
  });

  it('leaves a file whose old text had mixed endings', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex('a\r\nb\n')));
    const r = reconcileLineEndings([real('src/a.ts', 'a\nb\n')], s, { write: true });
    expect(r.files).toEqual([]);
    expect(s.get('src/a.ts', 'file')?.sourceHash).toBe(sha256Hex('a\r\nb\n'));
  });

  it('re-stamps a file that starts with a BOM', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex('\uFEFF' + LF)));
    const r = reconcileLineEndings([real('src/a.ts', '\uFEFF' + CRLF)], s, { write: true });
    expect(r.files).toEqual(['src/a.ts']);
  });

  it('re-stamps prose, never config or outline', () => {
    const s = store();
    for (const p of ['docs/a.md', 'cfg/x.json', 'big/y.ts']) s.put(row(p, sha256Hex(LF)));
    const r = reconcileLineEndings(
      [real('docs/a.md', CRLF, 'prose'), real('cfg/x.json', CRLF, 'config'), real('big/y.ts', CRLF, 'outline')], s, { write: true });
    expect(r.files).toEqual(['docs/a.md']);
    expect(s.get('cfg/x.json', 'file')?.sourceHash).toBe(sha256Hex(LF));
    expect(s.get('big/y.ts', 'file')?.sourceHash).toBe(sha256Hex(LF));
  });

  it('with write: false it reports and changes nothing', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex(LF)));
    const before = s.get('src/a.ts', 'file');
    const r = reconcileLineEndings([real('src/a.ts', CRLF)], s, { write: false });
    expect(r.files).toEqual(['src/a.ts']);
    expect(s.get('src/a.ts', 'file')).toEqual(before);
  });

  it('a second call finds nothing', () => {
    const s = store();
    s.put(row('src/a.ts', sha256Hex(LF)));
    const inputs = [real('src/a.ts', CRLF)];
    expect(reconcileLineEndings(inputs, s, { write: true }).files).toEqual(['src/a.ts']);
    expect(reconcileLineEndings(inputs, s, { write: true }).files).toEqual([]);
  });
});

describe('sha256Hex', () => {
  it('equals the engine\'s hashContent', () => {
    for (const t of ['é\r\n日本\n', LF, CRLF, '']) expect(sha256Hex(t)).toBe(hashContent(t));
  });
});
