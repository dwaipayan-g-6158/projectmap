import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import CodeGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

let dir: string;
let cg: CodeGraph;

async function explore(query: string): Promise<string> {
  const res = await new ToolHandler(cg).execute('codegraph_explore', { query });
  return res.content?.[0]?.text ?? '';
}

function lineOf(file: string, needle: string): number {
  const lines = fs.readFileSync(path.join(dir, file), 'utf-8').split(/\r?\n/);
  return lines.findIndex((l) => l.includes(needle)) + 1;
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-doccomments-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  // Filler keeps each file far past one file's share of the answer, so explore
  // renders symbol ranges, not the whole file, and multi-line bodies keep the
  // one-symbol view off its pad-short-definitions path.
  const tsFiller = (from: number) => Array.from({ length: 150 }, (_, i) =>
    `export function filler${from + i}(x: number) {\n  const y = x + ${from + i};\n  return y * 2;\n}\n`).join('\n');
  fs.writeFileSync(path.join(dir, 'src', 'billing.ts'), [
    tsFiller(0),
    '/**',
    ' * Charges in cents because the payment API rejects fractional amounts.',
    ' * Rounding here once avoids drift across retries.',
    ' */',
    'export function chargeCustomer(id: string, cents: number) {',
    '  const amount = Math.round(cents);',
    '  return applyCharge(id, amount);',
    '}',
    '',
    'export function applyCharge(id: string, cents: number) {',
    '  const total = cents;',
    '  return total;',
    '}',
    '',
    'export function refund(id: string) {',
    '  const back = -1;',
    '  return applyCharge(id, back);',
    '}',
    '',
    tsFiller(1000),
  ].join('\n'));
  const pyFiller = (from: number) => Array.from({ length: 150 }, (_, i) =>
    `def filler_${from + i}(x):\n    y = x + ${from + i}\n    return y * 2\n`).join('\n');
  fs.writeFileSync(path.join(dir, 'app', 'jobs.py'), [
    pyFiller(0),
    '# Runs nightly; the warehouse locks tables during the day.',
    '# Retried by the scheduler, so it must stay idempotent.',
    'def sync_warehouse():',
    '    rows = 1',
    '    total = rows + 1',
    '    return total',
    '',
    pyFiller(1000),
  ].join('\n'));
  cg = CodeGraph.initSync(dir);
  await cg.indexAll();
}, 180_000);

afterAll(() => {
  cg?.destroy();
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('explore shows the doc comment above a symbol', () => {
  it('one-symbol answer shows the JSDoc', async () => {
    const out = await explore('chargeCustomer');
    const open = lineOf('src/billing.ts', '/**');
    expect(out).toContain(`${open}\t/**`);
    expect(out).toContain(`${open + 1}\t * Charges in cents because the payment API rejects fractional amounts.`);
  });

  it('anchored multi-symbol answer shows the JSDoc', async () => {
    const out = await explore('chargeCustomer applyCharge');
    const open = lineOf('src/billing.ts', '/**');
    expect(out).toContain(`${open}\t/**`);
    expect(out).toContain(`${open + 1}\t * Charges in cents`);
  });

  it('python # comment shown', async () => {
    const out = await explore('sync_warehouse');
    const first = lineOf('app/jobs.py', '# Runs nightly');
    expect(out).toContain(`${first}\t# Runs nightly; the warehouse locks tables during the day.`);
  });

  it('undocumented symbol renders exactly as before', async () => {
    const out = await explore('refund');
    const decl = lineOf('src/billing.ts', 'export function refund');
    expect(out).toContain(`${decl}\texport function refund`);
    // Nothing above the declaration is pulled in: refund has no doc comment.
    expect(out).not.toMatch(new RegExp(`^${decl - 1}\\t`, 'm'));
  });

  it('named definitions still shown', async () => {
    const out = await explore('chargeCustomer applyCharge refund');
    for (const needle of ['export function chargeCustomer', 'export function applyCharge', 'export function refund']) {
      expect(out).toContain(`${lineOf('src/billing.ts', needle)}\t${needle}`);
    }
  });
});

/** Every `path:line` the response rendered as source. */
function shownLines(response: string): Set<string> {
  const out = new Set<string>();
  let file = '';
  for (const line of response.split(/\r?\n/)) {
    const header = /^\*\*\`([^\`]+)\`\*\*/.exec(line);
    if (header) { file = header[1]!; continue; }
    const m = /^(\d+)\t/.exec(line);
    if (m && file) out.add(`${file}:${m[1]}`);
  }
  return out;
}

async function exploreFixture(fixtureDir: string, query: string, docComments: boolean): Promise<string> {
  const prev = process.env.CODEGRAPH_EXPLORE_DOC_COMMENTS;
  if (docComments) delete process.env.CODEGRAPH_EXPLORE_DOC_COMMENTS;
  else process.env.CODEGRAPH_EXPLORE_DOC_COMMENTS = '0';
  try {
    const g = CodeGraph.openSync(fixtureDir);
    try {
      const res = await new ToolHandler(g).execute('codegraph_explore', { query });
      return res.content?.[0]?.text ?? '';
    } finally {
      g.close();
    }
  } finally {
    if (prev === undefined) delete process.env.CODEGRAPH_EXPLORE_DOC_COMMENTS;
    else process.env.CODEGRAPH_EXPLORE_DOC_COMMENTS = prev;
  }
}

describe('doc comments never cost a line of code', () => {
  const cases: Array<[fixture: string, query: string]> = [
    ['starved-cluster-ts', 'how does a request travel from sendRequest to the socket'],
    ['dense-header-ts', 'how does perform create a URLRequest and start the task'],
    ['payroll-go', 'how does payroll cycle create and calculate payslips?'],
  ];
  const dirs: string[] = [];
  afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

  for (const [fixture, query] of cases) {
    it(`${fixture}: every line shown without comments is still shown with them`, async () => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-docsuperset-'));
      dirs.push(d);
      fs.cpSync(path.join(__dirname, 'fixtures', fixture), d, { recursive: true });
      fs.rmSync(path.join(d, '.codegraph'), { recursive: true, force: true });
      const g = CodeGraph.initSync(d);
      await g.indexAll();
      g.close();
      const off = shownLines(await exploreFixture(d, query, false));
      const on = shownLines(await exploreFixture(d, query, true));
      expect(off.size).toBeGreaterThan(0);
      expect([...off].filter((l) => !on.has(l))).toEqual([]);
    }, 180_000);
  }

  for (const query of ['chargeCustomer', 'chargeCustomer applyCharge', 'chargeCustomer applyCharge refund', 'sync_warehouse']) {
    it(`own fixture "${query}": every line shown without comments is still shown with them`, async () => {
      const off = shownLines(await exploreFixture(dir, query, false));
      const on = shownLines(await exploreFixture(dir, query, true));
      expect([...off].filter((l) => !on.has(l))).toEqual([]);
    });
  }
});
