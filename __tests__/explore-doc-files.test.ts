/**
 * Naming a doc file in projectmap_explore (or projectmap_node's file) returns
 * its text, line-numbered like code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

let dir: string;
let cg: ProjectMap;

async function run(tool: string, args: Record<string, unknown>, env: Record<string, string> = {}) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    return await new ToolHandler(cg).execute(tool, args);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const explore = async (query: string, env: Record<string, string> = {}) => (await run('projectmap_explore', { query }, env)).content?.[0]?.text ?? '';

const README = ['# Shop', 'A small shop.', '', '## Billing', 'Money moves through chargeCustomer.', ''].join('\n');
const ARCH = Array.from({ length: 10 }, (_, i) => 'arch line ' + (i + 1)).join('\n') + '\n';

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-explore-docfiles-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'billing.ts'), 'export function chargeCustomer(id: string, cents: number) {\n  return Math.round(cents);\n}\n');
  fs.writeFileSync(path.join(dir, 'README.md'), README);
  fs.writeFileSync(path.join(dir, 'docs', 'arch.md'), ARCH);
  fs.writeFileSync(path.join(dir, 'docs', 'long.md'), Array.from({ length: 3000 }, (_, i) => 'long line number ' + (i + 1) + ' with some padding text').join('\n'));
  cg = ProjectMap.initSync(dir);
  await cg.indexAll();
}, 180_000);

afterAll(() => {
  cg?.destroy();
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a doc file named in explore', () => {
  it('returns its text, numbered', async () => {
    const out = await explore('README.md');
    expect(out).toContain('**`README.md`** (documentation)');
    expect(out).toContain('1\t# Shop');
    expect(out).toContain('5\tMoney moves through chargeCustomer.');
    expect(out).not.toContain('No indexed file uniquely matches');
    expect(out).not.toContain('No relevant code found');
  });

  it('honours a line range', async () => {
    const out = await explore('docs/arch.md:3-5');
    expect(out).toContain('3\tarch line 3');
    expect(out).toContain('5\tarch line 5');
    expect(out).not.toContain('2\tarch line 2');
    expect(out).not.toContain('6\tarch line 6');
  });

  it('cuts a long doc at a line, says where it continues, and stays under the ceiling', async () => {
    const out = await explore('docs/long.md');
    expect(out).toMatch(/File continues at line (\d+); ask projectmap_explore for "docs\/long\.md:\1-\d+" to see more\./);
    expect(out.length).toBeLessThanOrEqual(25000);
    expect(out).not.toMatch(/use (the )?Read|Read tool to/i);
  });

  it('shares the answer with code the query names', async () => {
    const out = await explore('README.md chargeCustomer');
    expect(out).toContain('1\t# Shop');
    expect(out).toContain('export function chargeCustomer');
  });

  it('is unchanged with the switch off', async () => {
    const out = await explore('README.md', { PROJECTMAP_EXPLORE_DOCS: '0' });
    expect(out).not.toContain('(documentation)');
  });
});

describe('a doc file that became a link out of the project', () => {
  it('is not printed by explore or node', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-docfiles-outside-'));
    const linkDir = path.join(dir, 'docs', 'linked');
    try {
      fs.mkdirSync(linkDir, { recursive: true });
      fs.writeFileSync(path.join(linkDir, 'notes.md'), '# Notes\nharmless\n');
      await cg.sync();
      fs.rmSync(linkDir, { recursive: true, force: true });
      fs.writeFileSync(path.join(outside, 'notes.md'), '# Notes\nTOPSECRET_VALUE\n');
      fs.symlinkSync(outside, linkDir, 'junction');
      for (const q of ['docs/linked/notes.md', 'notes harmless', 'why notes']) expect(await explore(q)).not.toContain('TOPSECRET_VALUE');
      const node = await run('projectmap_node', { file: 'docs/linked/notes.md' });
      expect(node.content?.[0]?.text ?? '').not.toContain('TOPSECRET_VALUE');
    } finally {
      fs.rmSync(linkDir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
      await cg.sync();
    }
  });
});

describe('cost', () => {
  it('an explore call reads the graph statistics once', async () => {
    let calls = 0;
    const original = cg.getStats.bind(cg);
    (cg as any).getStats = () => { calls++; return original(); };
    try {
      await explore('chargeCustomer');
      await explore('nothing matches zzqv');
    } finally {
      (cg as any).getStats = original;
    }
    expect(calls).toBe(2);
  });
});

describe('projectmap_node with a doc file', () => {
  it('returns the same numbered view, success-shaped', async () => {
    const res = await run('projectmap_node', { file: 'README.md' });
    const out = res.content?.[0]?.text ?? '';
    expect(res.isError).toBeFalsy();
    expect(out).toContain('**`README.md`** (documentation)');
    expect(out).toContain('4\t## Billing');
  });
});
