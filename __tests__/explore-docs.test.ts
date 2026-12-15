/**
 * projectmap_explore shows the project's own documentation: sections that mention
 * the code a query names, or that match a plain-English question's words.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

let dir: string;
let cg: ProjectMap;
const BT = '`';

async function exploreRaw(query: string, env: Record<string, string> = {}) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    return await new ToolHandler(cg).execute('projectmap_explore', { query });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
async function explore(query: string, env: Record<string, string> = {}): Promise<string> {
  return (await exploreRaw(query, env)).content?.[0]?.text ?? '';
}
const off = { PROJECTMAP_EXPLORE_DOCS: '0' };

/** The Docs block of an answer: from its header to the next bold header line or the end. */
function docsBlock(out: string): string {
  const start = out.indexOf('**Docs');
  if (start < 0) return '';
  const rest = out.slice(start + 6);
  const next = rest.search(/\n\*\*[^\n]*\*\*\s*\n/);
  return out.slice(start, next < 0 ? undefined : start + 6 + next);
}

/** Every path:line rendered as source, as in explore-doc-comments.test.ts. */
function shownLines(response: string): Set<string> {
  const out = new Set<string>();
  let file = '';
  for (const line of response.split(/\r?\n/)) {
    const header = /^\*\*\`([^\`]+)\`\*\*/.exec(line);
    if (header) { file = header[1]!; continue; }
    const m = /^(\d+)\t/.exec(line);
    if (m && file) out.add(file + ':' + m[1]);
  }
  return out;
}

const README = [
  '# Shop',
  'A small shop.',
  '',
  '## Billing',
  'Money moves through ' + BT + 'chargeCustomer' + BT + ', which rounds to cents first.',
  'Refunds reuse the same path.',
  '',
  '## Deploy',
  'Ship it.',
  '',
  '## Commands',
  '- ' + BT + 'serve' + BT + ', ' + BT + 'daemon' + BT + ', ' + BT + 'status' + BT,
  '',
].join('\n');

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-explore-docs-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  const filler = (from: number) => Array.from({ length: 150 }, (_, i) =>
    'export function filler' + (from + i) + '(x: number) {\n  const y = x + ' + (from + i) + ';\n  return y * 2;\n}\n').join('\n');
  fs.writeFileSync(path.join(dir, 'src', 'billing.ts'), [
    filler(0),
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
    filler(1000),
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'README.md'), README);
  fs.writeFileSync(path.join(dir, 'docs', 'storage.md'), '# Storage\n\nThe built-in node:sqlite module is the only backend, so there is no native build step.\n');
  fs.writeFileSync(path.join(dir, 'docs', 'nodes.md'), '# Node backend\n\n' + 'A node backend stores each node; every node backend has a node id and node kind. '.repeat(10) + '\n');
  fs.writeFileSync(path.join(dir, 'docs', 'daemon.md'), '# Why a daemon\n\nWe keep a long-lived daemon so queries stay warm across sessions.\n');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), Array.from({ length: 20 }, (_, i) => '## 1.' + i + '\n- Fixed ' + BT + 'chargeCustomer' + BT + ' again.\n').join('\n'));
  cg = ProjectMap.initSync(dir);
  await cg.indexAll();
}, 180_000);

afterAll(() => {
  cg?.destroy();
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('Docs block', () => {
  it('a one-symbol answer shows the README section that mentions it, not the changelog', async () => {
    const out = await explore('chargeCustomer');
    const docs = docsBlock(out);
    expect(docs).toContain('README.md:4-');
    expect(docs).toContain('Billing');
    expect(docs).toContain('Money moves through');
    expect(out).not.toContain('CHANGELOG.md:');
  });

  it('an anchored answer shows it before the source and keeps every named definition', async () => {
    const out = await explore('chargeCustomer applyCharge');
    const docsAt = out.indexOf('**Docs');
    expect(docsAt).toBeGreaterThan(-1);
    const sourceAt = out.indexOf('**Source Code**');
    if (sourceAt >= 0) expect(docsAt).toBeLessThan(sourceAt);
    const flowAt = out.indexOf('**Flow');
    if (flowAt >= 0) expect(flowAt).toBeLessThan(docsAt);
    expect(out).toContain('export function chargeCustomer');
    expect(out).toContain('export function applyCharge');
  });

  it('a plain-English question finds the design doc, success-shaped', async () => {
    const res = await exploreRaw('why is there a daemon');
    const out = res.content?.[0]?.text ?? '';
    expect(res.isError).toBeFalsy();
    expect(docsBlock(out)).toContain('docs/daemon.md:1-');
    expect(docsBlock(out)).toContain('long-lived daemon');
  });

  it('a question in words ranks the doc about it above a list that names the word', async () => {
    const docs = docsBlock(await explore('why is there a daemon'));
    const first = docs.split('\n').find((l) => l.startsWith('- '));
    expect(first).toContain('docs/daemon.md:1-');
  });

  it('a question in words ranks the section holding all its words first', async () => {
    const docs = docsBlock(await explore('why is node:sqlite the only backend'));
    const first = docs.split('\n').find((l) => l.startsWith('- '));
    expect(first).toContain('docs/storage.md:1-');
  });

  it('never tells the agent to Read', async () => {
    for (const q of ['chargeCustomer', 'why is there a daemon', 'chargeCustomer applyCharge']) {
      const out = await explore(q);
      expect(out).not.toMatch(/use (the )?Read|Read tool to/i);
    }
  });

  it('stays within the lean frame: at most two entries, at most 3,000 characters', async () => {
    const docs = docsBlock(await explore('chargeCustomer'));
    expect(docs.match(/^- /gm)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(docs.length).toBeLessThanOrEqual(3000);
  });

  it('a capped answer stays under its hard ceiling', async () => {
    for (const q of ['chargeCustomer applyCharge refund', 'why is there a daemon']) {
      const out = await explore(q, { PROJECTMAP_EXPLORE_MAX_CHARS: '6000' });
      expect(out.length).toBeLessThanOrEqual(9000);
    }
  });
});

describe('code is never displaced', () => {
  for (const q of ['chargeCustomer', 'chargeCustomer applyCharge', 'chargeCustomer applyCharge refund', 'refund applyCharge', 'how does billing charge a customer', 'why is there a daemon']) {
    it('every code line of "' + q + '" without docs is still shown with docs', async () => {
      const without = shownLines(await explore(q, off));
      const withDocs = shownLines(await explore(q));
      for (const l of without) expect(withDocs.has(l), l).toBe(true);
    });
  }

  it('the switch turns the block off', async () => {
    for (const q of ['chargeCustomer', 'why is there a daemon']) {
      expect(await explore(q, off)).not.toContain('**Docs');
    }
  });
});

describe('a doc edited since the last sync', () => {
  afterEach(() => { fs.writeFileSync(path.join(dir, 'README.md'), README); });

  it('shows the current text at its current lines', async () => {
    fs.writeFileSync(path.join(dir, 'README.md'), README.replace('## Billing', 'one\ntwo\nthree\nfour\nfive\n## Billing'));
    const docs = docsBlock(await explore('chargeCustomer'));
    expect(docs).toContain('README.md:9-');
    expect(docs).toContain('Money moves through');
  });

  it('drops a section that is gone', async () => {
    fs.writeFileSync(path.join(dir, 'README.md'), '# Shop\nNothing here now.\n');
    expect(docsBlock(await explore('chargeCustomer'))).not.toContain('README.md');
  });
});

describe('an index without the doc tables', () => {
  it('answers exactly as with the switch off', async () => {
    const queries = ['chargeCustomer', 'chargeCustomer applyCharge', 'why is there a daemon'];
    const before = await Promise.all(queries.map((q) => explore(q, off)));
    const db = (cg as any).db.getDb();
    db.exec('DROP TRIGGER doc_sections_ad; DROP TABLE doc_sections_fts; DROP TABLE doc_mentions; DROP TABLE doc_sections; DROP TABLE doc_files;');
    for (let i = 0; i < queries.length; i++) {
      const res = await exploreRaw(queries[i]!);
      expect(res.isError).toBeFalsy();
      expect(res.content?.[0]?.text).toBe(before[i]);
    }
  });
});
