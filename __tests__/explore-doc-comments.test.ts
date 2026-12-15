import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { ToolHandler, NODE_DOCSTRING_MAX_CHARS } from '../src/mcp/tools';

let dir: string;
let cg: ProjectMap;

async function explore(query: string): Promise<string> {
  const res = await new ToolHandler(cg).execute('projectmap_explore', { query });
  return res.content?.[0]?.text ?? '';
}

function lineOf(file: string, needle: string): number {
  const lines = fs.readFileSync(path.join(dir, file), 'utf-8').split(/\r?\n/);
  return lines.findIndex((l) => l.includes(needle)) + 1;
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-doccomments-'));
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
  cg = ProjectMap.initSync(dir);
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
  const prev = process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS;
  if (docComments) delete process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS;
  else process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS = '0';
  try {
    const g = ProjectMap.openSync(fixtureDir);
    try {
      const res = await new ToolHandler(g).execute('projectmap_explore', { query });
      return res.content?.[0]?.text ?? '';
    } finally {
      g.close();
    }
  } finally {
    if (prev === undefined) delete process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS;
    else process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS = prev;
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
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-docsuperset-'));
      dirs.push(d);
      fs.cpSync(path.join(__dirname, 'fixtures', fixture), d, { recursive: true });
      fs.rmSync(path.join(d, '.projectmap'), { recursive: true, force: true });
      const g = ProjectMap.initSync(d);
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

describe('projectmap_node shows the full docstring', () => {
  let d: string;
  let g: ProjectMap;
  const sentence = (n: number) => Array.from({ length: n }, (_, i) => `Reason number ${i} for this design.`).join(' ');
  const medium = sentence(18) + ' MEDIUM_END_SENTENCE.';
  const long = sentence(95) + ' LONG_END_SENTENCE.';
  const node = async (symbol: string) =>
    (await new ToolHandler(g).execute('projectmap_node', { symbol })).content?.[0]?.text ?? '';

  beforeAll(async () => {
    d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-nodedoc-'));
    fs.mkdirSync(path.join(d, 'src'), { recursive: true });
    fs.writeFileSync(path.join(d, 'src', 'long-doc.ts'), [
      '/**', ` * ${medium}`, ' */', 'export function mediumDoc() {', '  return 1;', '}', '',
      '/**', ` * ${long}`, ' */', 'export function longDoc() {', '  return 2;', '}', '',
    ].join('\n'));
    g = ProjectMap.initSync(d);
    await g.indexAll();
  }, 180_000);
  afterAll(() => {
    g?.close();
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('shows a 600-char docstring whole', async () => {
    expect(medium.length).toBeGreaterThan(500);
    expect(await node('mediumDoc')).toContain('MEDIUM_END_SENTENCE.');
  });

  it('caps a 3000-char docstring at 2000 chars with an ellipsis', async () => {
    expect(NODE_DOCSTRING_MAX_CHARS).toBe(2000);
    expect(long.length).toBeGreaterThan(3000);
    const out = await node('longDoc');
    expect(out).toContain(long.slice(0, 100));
    expect(out).not.toContain('LONG_END_SENTENCE.');
    expect(out).toContain('…');
  });
});

describe('doc comments never cost a lower-ranked file its code (final review finding 1)', () => {
  let d: string;
  beforeAll(async () => {
    d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-docrank-'));
    fs.mkdirSync(path.join(d, 'src'));
    const doc = (n: string) => ['/**', ...Array.from({ length: 30 }, (_, i) => ` * Reason ${i} why ${n} exists, a long explanatory sentence about design.`), ' */'].join('\n');
    const filler = (p: string, k: number) => Array.from({ length: k }, (_, i) => `export function ${p}Filler${i}(x: number) {\n  const y = x + ${i};\n  return y * 2;\n}\n`).join('\n');
    const a = [filler('a', 80)];
    for (let i = 0; i < 6; i++) {
      a.push(doc(`processOrder${i}`));
      a.push(`export function processOrder${i}(o: number) {\n  const v = o + ${i};\n  return validateOrder${i}(v);\n}\n`);
    }
    a.push(filler('a2', 80));
    fs.writeFileSync(path.join(d, 'src', 'orders.ts'), a.join('\n'));
    const b = ["import { x } from './orders';", filler('b', 40)];
    for (let i = 0; i < 6; i++) {
      b.push(`export function validateOrder${i}(v: number) {\n${Array.from({ length: 40 }, (_, j) => `  const s${j} = v * ${j} + ${i}; // validate step ${j} of the order pipeline`).join('\n')}\n  return s1;\n}\n`);
    }
    b.push(filler('b2', 40));
    fs.writeFileSync(path.join(d, 'src', 'validate.ts'), b.join('\n'));
    for (let f = 0; f < 8; f++) {
      const c = ["import { x } from './orders';"];
      for (let i = 0; i < 5; i++) {
        c.push(`export function validateOrderStep${f}_${i}(v: number) {\n${Array.from({ length: 30 }, (_, j) => `  const s${j} = v * ${j} + ${i}; // validate order step ${j}`).join('\n')}\n  return validateOrder${i % 6}(s1);\n}\n`);
      }
      fs.writeFileSync(path.join(d, 'src', `vstep${f}.ts`), c.join('\n'));
    }
    for (let f = 0; f < 4; f++) {
      fs.writeFileSync(path.join(d, 'src', `other${f}.ts`), `${filler(`o${f}`, 60)}\nexport function orderHelper${f}(v:number){ return validateOrder0(v); }\n`);
    }
    const g = ProjectMap.initSync(d);
    await g.indexAll();
    g.close();
  }, 180_000);
  afterAll(() => fs.rmSync(d, { recursive: true, force: true }));

  for (const query of [
    'processOrder validateOrder pipeline steps',
    'how does order processing validate orders',
    'processOrder0 validateOrder0',
    'how is an order validated before processing',
    'order validate',
  ]) {
    it(`"${query}": every line shown without comments is still shown with them`, async () => {
      const off = shownLines(await exploreFixture(d, query, false));
      const on = shownLines(await exploreFixture(d, query, true));
      expect(off.size).toBeGreaterThan(0);
      expect([...off].filter((l) => !on.has(l))).toEqual([]);
    });
  }
});

describe('explore shows the whole comment that documents the symbol (final review finding 3)', () => {
  let p: string;
  beforeAll(async () => {
    p = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-docprobe-'));
    fs.mkdirSync(path.join(p, 'src'));
    const pyF = Array.from({ length: 120 }, (_, i) => `def pf_${i}(x):\n    y = x + ${i}\n    return y\n`).join('\n');
    fs.writeFileSync(path.join(p, 'src', 'jobs.py'), `${pyF}\n\n# old_total = compute_legacy(rows)  # disabled 2023\ndef settle_ledger(rows):\n    """Settle the ledger."""\n    total = 0\n    for r in rows:\n        total += r\n    return total\n\n${pyF.replace(/pf_/g, 'pg_')}`);
    const tsF = Array.from({ length: 120 }, (_, i) => `export function tf${i}(x: number) {\n  const y = x + ${i};\n  return y;\n}\n`).join('\n');
    fs.writeFileSync(path.join(p, 'src', 'blk.ts'), `${tsF}\n\n/*\n  Plain block comment explaining reconcileBatch.\n*/\nexport function reconcileBatch(n: number) {\n  const a = n + 1;\n  const b = a * 2;\n  return b;\n}\n\n${tsF.replace(/tf/g, 'tg')}`);
    const g = ProjectMap.initSync(p);
    await g.indexAll();
    g.close();
  }, 180_000);
  afterAll(() => fs.rmSync(p, { recursive: true, force: true }));

  it('shows a whole plain /* */ block above a function', async () => {
    const out = await exploreFixture(p, 'reconcileBatch', true);
    expect(out).toMatch(/^\d+\t {2}Plain block comment explaining reconcileBatch\.$/m);
  });
});
