/**
 * A line-ending flip (CRLF <-> LF) changes a file's hash and not its meaning:
 * `reconcileLineEndings` re-stamps the stored summary instead of paying for it again.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { SummaryStore, type SummaryRow } from '../src/summaries/summary-store';
import { reconcileLineEndings, runSummaries, type SummaryClient, type SummarizeOptions } from '../src/summaries/summarize';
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
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-line-endings-'));
  dirs.push(d);
  fs.mkdirSync(path.join(d, '.projectmap'));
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

function fake() {
  const calls: string[] = [];
  const client: SummaryClient = {
    async summarize({ user }) {
      calls.push(user);
      return { text: 'It does things.', stopReason: 'end_turn', inputTokens: 10, outputTokens: 5 };
    },
  };
  return { client, calls };
}
const OPTS: SummarizeOptions = { model: 'claude-haiku-5-5', dryRun: false, force: false, concurrency: 1 };
const firstLines = (calls: string[]) => calls.map((u) => u.split('\n')[0]);

const TEXTS: Record<string, string> = { 'src/a.ts': LF, 'src/lib/b.ts': LF + 'export const c = 3;\n', 'README.md': '# Demo\nA demo.\n' };
const inputsOf = (texts: Record<string, string>, crlf: boolean) =>
  Object.entries(texts).map(([p, t]) => real(p, crlf ? t.replace(/\n/g, '\r\n') : t, p.endsWith('.md') ? 'prose' : 'code'));
/** A store holding the six rows a first run writes for TEXTS, with LF endings. */
async function firstRun(): Promise<SummaryStore> {
  const s = store();
  await runSummaries(inputsOf(TEXTS, false), [], s, fake().client, OPTS);
  return s;
}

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

describe('reconcileLineEndings and the directories above', () => {
  it('re-stamps the directories above flipped files, and the next run makes no call', async () => {
    const s = await firstRun();
    const texts = s.all().map((r) => r.text);
    const flipped = inputsOf(TEXTS, true);
    const r = reconcileLineEndings(flipped, s, { write: true });
    expect(r.files).toHaveLength(3);
    expect(r.dirs).toEqual(['src/lib', 'src', '.']);
    const again = fake();
    await runSummaries(flipped, [], s, again.client, OPTS);
    expect(again.calls).toHaveLength(0);
    expect(s.all().map((x) => x.text)).toEqual(texts);
  });

  it('a directory already stale before the flip is still summarized', async () => {
    const s = await firstRun();
    s.put({ ...s.get('src/lib', 'dir')!, sourceHash: 'old' });
    const flipped = inputsOf(TEXTS, true);
    // src/lib and src stay as they were; '.' was fresh against its children's rows as stored, and the run rewrites it anyway.
    expect(reconcileLineEndings(flipped, s, { write: true }).dirs).toEqual(['.']);
    const next = fake();
    await runSummaries(flipped, [], s, next.client, OPTS);
    expect(firstLines(next.calls)).toEqual(['Directory: src/lib', 'Directory: src', 'Directory: .']);
  });

  it('a really changed file keeps its directories to be summarized', async () => {
    const s = await firstRun();
    const flipped = inputsOf({ ...TEXTS, 'src/lib/b.ts': TEXTS['src/lib/b.ts'] + 'export const d = 4;\n' }, true);
    const r = reconcileLineEndings(flipped, s, { write: true });
    expect(r.files).toEqual(['src/a.ts', 'README.md']);
    // src/lib holds only the edited file, so it is left alone; src and '.' follow the flipped files and are stamped here...
    expect(r.dirs).toEqual(['src', '.']);
    const next = fake();
    await runSummaries(flipped, [], s, next.client, OPTS);
    // ...and the run rewrites all three anyway, because a child of each really changed.
    expect(firstLines(next.calls)).toEqual(['Path: src/lib/b.ts', 'Directory: src/lib', 'Directory: src', 'Directory: .']);
  });

  it('a stored row for a file no longer in the run does not block its directory', async () => {
    const s = await firstRun();
    const gone = row('src/gone.ts', 'x');
    s.put(gone);
    const r = reconcileLineEndings(inputsOf(TEXTS, true), s, { write: true });
    expect(r.dirs).toContain('src');
    expect(s.get('src/gone.ts', 'file')).toEqual(gone);
  });

  it('writes all or nothing: an interrupted re-stamp leaves every row as it was', async () => {
    const s = await firstRun();
    const before = s.all();
    const put = s.put.bind(s);
    let writes = 0;
    s.put = (r) => { if (++writes === 3) throw new Error('interrupted'); put(r); };
    expect(() => reconcileLineEndings(inputsOf(TEXTS, true), s, { write: true })).toThrow('interrupted');
    s.put = put;
    expect(s.all()).toEqual(before);
  });

  it('with write: false the directories are reported and no row changes', async () => {
    const s = await firstRun();
    const before = s.all();
    const r = reconcileLineEndings(inputsOf(TEXTS, true), s, { write: false });
    expect(r.files).toHaveLength(3);
    expect(r.dirs).toEqual(['src/lib', 'src', '.']);
    expect(s.all()).toEqual(before);
  });
});

describe('sha256Hex', () => {
  it('equals the engine\'s hashContent', () => {
    for (const t of ['é\r\n日本\n', LF, CRLF, '']) expect(sha256Hex(t)).toBe(hashContent(t));
  });
});
