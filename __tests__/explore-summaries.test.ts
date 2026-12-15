/**
 * AI-written summaries in projectmap_explore: labelled, in Project structure
 * and Docs only, hidden once stale, never in an anchored code answer, and no
 * change at all without a summaries file.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import { SummaryStore, SUMMARIES_FILE } from '../src/summaries/summary-store';
import { dirSourceHash, reconcileLineEndings } from '../src/summaries/summarize';
import { selectSummaryInputs } from '../src/summaries/select';
import { getProjectMapDir } from '../src/directory';

let dir: string;
let cg: ProjectMap;
const LABEL = 'Summary (AI-generated, may be wrong):';
const STRUCTURE_Q = 'architecture overview of the project structure';
const DOCS_Q = 'how does billing work';

const explore = async (query: string) => (await new ToolHandler(cg).execute('projectmap_explore', { query })).content?.[0]?.text ?? '';
const hashOf = (p: string) => cg.getFiles().find((f) => f.path === p)?.contentHash ?? cg.getDocStore().fileByPath(p)!.contentHash;
function withStore(fn: (s: SummaryStore) => void) {
  const s = SummaryStore.open(dir, { readOnly: false })!;
  try { fn(s); } finally { s.close(); }
}
const fileRow = (p: string, text: string) => ({ target: p, kind: 'file' as const, text, sourceHash: hashOf(p), model: 'm', createdAt: 1 });

let baseStructure = '';
let baseDocs = '';
let baseAnchored = '';
const ANCHORED_Q = 'chargeCustomer placeOrder';

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-explore-summaries-'));
  const put = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  put('src/billing/charge.ts', 'export function chargeCustomer(id: string, cents: number) {\n  return Math.round(cents);\n}\n');
  put('src/billing/refund.ts', 'import { chargeCustomer } from "./charge";\nexport function refund(id: string) { return chargeCustomer(id, -1); }\n');
  put('src/shop/order.ts', 'import { chargeCustomer } from "../billing/charge";\nexport function placeOrder(id: string) { return chargeCustomer(id, 100); }\n');
  put('src/shop/cart.ts', 'export function addToCart(id: string) { return id; }\n');
  put('README.md', '# Shop\nA small shop.\n\n## Billing\nHow billing works: money moves through chargeCustomer when an order is placed.\n');
  cg = ProjectMap.initSync(dir);
  await cg.indexAll();
  baseStructure = await explore(STRUCTURE_Q);
  baseDocs = await explore(DOCS_Q);
  baseAnchored = await explore(ANCHORED_Q);
}, 180_000);

afterAll(() => {
  cg?.destroy();
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('summaries in explore', () => {
  it('the fixture has a structure section and a docs entry to annotate', () => {
    expect(baseStructure).toContain('src/billing');
    expect(baseDocs).toContain('README.md');
    expect(baseStructure + baseDocs).not.toContain(LABEL);
  });

  it('a stale or missing summary leaves every answer byte for byte as before', async () => {
    withStore((s) => s.put({ target: 'README.md', kind: 'file', text: 'Old words.', sourceHash: 'not-the-hash', model: 'm', createdAt: 1 }));
    expect(await explore(STRUCTURE_Q)).toBe(baseStructure);
    expect(await explore(DOCS_Q)).toBe(baseDocs);
  });

  it('shows a fresh directory summary under its module, without a re-index', async () => {
    withStore((s) => {
      s.put(fileRow('src/billing/charge.ts', 'Charges a customer.'));
      s.put(fileRow('src/billing/refund.ts', 'Refunds a charge.'));
    });
    expect(await explore(STRUCTURE_Q)).toBe(baseStructure);
    withStore((s) => {
      const kids = s.all('file').filter((r) => r.target.startsWith('src/billing/'));
      const hash = dirSourceHash(kids.map((r) => ({ name: path.posix.basename(r.target), hash: r.sourceHash })));
      s.put({ target: 'src/billing', kind: 'dir', text: 'Takes and returns customer money.', sourceHash: hash, model: 'm', createdAt: 1 });
    });
    const out = await explore(STRUCTURE_Q);
    const line = out.split('\n').findIndex((l) => l.startsWith('- ') && l.includes('billing'));
    expect(line).toBeGreaterThanOrEqual(0);
    expect(out.split('\n')[line + 1]).toBe('  ' + LABEL + ' Takes and returns customer money.');
  });

  it("shows a fresh file summary in a Docs entry", async () => {
    withStore((s) => s.put(fileRow('README.md', 'Explains what the shop does.')));
    const out = await explore(DOCS_Q);
    expect(out).toContain(LABEL + ' Explains what the shop does.');
  });

  it('never shows a summary in an anchored code answer', async () => {
    const out = await explore(ANCHORED_Q);
    expect(out).not.toContain('AI-generated');
    expect(out).toBe(baseAnchored);
  });

  it('after a line-ending flip and a re-stamp, the summaries show again', async () => {
    for (const rel of ['README.md', 'src/billing/charge.ts']) {
      const f = path.join(dir, rel);
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r?\n/g, '\r\n'));
    }
    await cg.sync();
    expect(await explore(DOCS_Q)).not.toContain('Explains what the shop does.');
    expect(await explore(STRUCTURE_Q)).not.toContain('Takes and returns customer money.');
    withStore((s) => { reconcileLineEndings(selectSummaryInputs(cg, cg.getDocStore(), dir).inputs, s, { write: true }); });
    expect(await explore(DOCS_Q)).toContain(LABEL + ' Explains what the shop does.');
    expect(await explore(STRUCTURE_Q)).toContain('Takes and returns customer money.');
  });

  it('hides a summary once its file changes', async () => {
    fs.appendFileSync(path.join(dir, 'README.md'), '\nMore about billing and chargeCustomer.\n');
    fs.appendFileSync(path.join(dir, 'src/billing/refund.ts'), 'export const REFUND_LIMIT = 3;\n');
    await cg.sync();
    const docs = await explore(DOCS_Q);
    expect(docs).toContain('README.md');
    expect(docs).not.toContain('Explains what the shop does.');
    expect(await explore(STRUCTURE_Q)).not.toContain('Takes and returns customer money.');
  });

  it('without a summaries file, answers are as before', async () => {
    const [docs, structure] = [await explore(DOCS_Q), await explore(STRUCTURE_Q)];
    fs.rmSync(path.join(getProjectMapDir(dir), SUMMARIES_FILE), { force: true });
    expect(await explore(DOCS_Q)).toBe(docs);
    expect(await explore(STRUCTURE_Q)).toBe(structure);
    expect(structure).not.toContain(LABEL);
  });
});
