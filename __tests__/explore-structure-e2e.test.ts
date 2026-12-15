/**
 * A question about how the project is laid out opens with its structure, and
 * every other query is answered exactly as before.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { ToolHandler, getExploreOutputBudget } from '../src/mcp/tools';
import { resetStructureCache } from '../src/mcp/explore-structure';

const OFF = { PROJECTMAP_EXPLORE_STRUCTURE: '0' };

async function explore(cg: ProjectMap, query: string, env: Record<string, string> = {}): Promise<string> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    const res = await new ToolHandler(cg).execute('projectmap_explore', { query });
    expect(res.isError).toBeFalsy();
    return res.content?.[0]?.text ?? '';
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-structure-e2e-'));
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}

function layered(perDir: number): Record<string, string> {
  const files: Record<string, string> = {};
  const dirs = ['api', 'core', 'db', 'util'];
  for (const d of dirs) {
    for (let i = 0; i < perDir; i++) {
      const below = d === 'api' ? "import { coreStep0 } from '../core/f0';\n" : d === 'core' ? "import { dbStep0 } from '../db/f0';\n" : '';
      const call = d === 'api' ? 'coreStep0();' : d === 'core' ? 'dbStep0();' : '';
      files[`src/${d}/f${i}.ts`] = `${below}/** The ${d} layer, part ${i}: architecture overview notes. */\nexport function ${d}Step${i}(): number {\n  ${call}\n  return ${i};\n}\n`;
    }
  }
  files['src/core/router.ts'] = 'export class Router { route(): number { return 1; } }\n';
  files['src/core/engine.ts'] = "import { Router } from './router';\nexport class Engine { run(): number { return new Router().route(); } }\n";
  files['src/parseConfig.ts'] = 'export function parseConfig(): number { return 1; }\n';
  files['src/loadEnv.ts'] = "import { parseConfig } from './parseConfig';\nexport function loadEnv(): number { return parseConfig(); }\n";
  files['src/main.ts'] = "import { apiStep0 } from './api/f0';\napiStep0();\napiStep0();\n";
  files['README.md'] = '# Layers\n\nWhy there is a daemon: the daemon shares one index.\n';
  return files;
}

function ceilingFor(cg: ProjectMap): number {
  const budget = getExploreOutputBudget(cg.getStats().fileCount).maxOutputChars;
  return Math.min(Math.round(budget * 1.5), 25000);
}

describe('a structure query on a small project', () => {
  let dir: string;
  let cg: ProjectMap;
  beforeAll(async () => {
    resetStructureCache();
    dir = project(layered(7));
    cg = await ProjectMap.init(dir, { index: true });
  });
  afterAll(() => {
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('opens with the Project structure section and stays under the ceiling', async () => {
    const out = await explore(cg, 'architecture overview');
    const lines = out.split('\n');
    const at = lines.findIndex((l) => l === '**Project structure**');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThanOrEqual(2);
    expect(out.length).toBeLessThanOrEqual(ceilingFor(cg));
    const depends = lines.find((l) => l.startsWith('Depends on:')) ?? '';
    for (const m of depends.matchAll(/`([^`]+)\/`/g)) {
      expect(fs.existsSync(path.join(dir, m[1]!))).toBe(true);
    }
    expect(out).not.toMatch(/use Read/i);
  });

  it('answers a question that starts with a capital, such as Where do I start', async () => {
    expect(await explore(cg, 'Where do I start')).toContain('**Project structure**');
  });

  it('is off with PROJECTMAP_EXPLORE_STRUCTURE=0', async () => {
    expect(await explore(cg, 'architecture overview', OFF)).not.toContain('**Project structure**');
  });

  it.each([
    'coreStep3',
    'overview of parseConfig and loadEnv',
    'src/core/f1.ts',
    'README.md',
    'why is there a daemon',
    'how does the core layer work',
    'Router Engine architecture',
    'overview of Engine',
    'Engine overview',
  ])('answers %s exactly as with the switch off', async (query) => {
    const off = await explore(cg, query, OFF);
    const on = await explore(cg, query);
    expect(on).toBe(off);
  });

  it('reads the graph statistics once per structure query', async () => {
    let calls = 0;
    const original = cg.getStats.bind(cg);
    (cg as any).getStats = () => { calls++; return original(); };
    try {
      await explore(cg, 'how is this project structured');
    } finally {
      (cg as any).getStats = original;
    }
    expect(calls).toBe(1);
  });
});

describe('a structure query on a project past the first tier', () => {
  let dir: string;
  let cg: ProjectMap;
  beforeAll(async () => {
    resetStructureCache();
    dir = project(layered(150));
    cg = await ProjectMap.init(dir, { index: true });
  }, 240_000);
  afterAll(() => {
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('still shows the section when the code would fill the budget', async () => {
    expect(cg.getStats().fileCount).toBeGreaterThanOrEqual(500);
    const out = await explore(cg, 'architecture overview');
    expect(out).toContain('**Project structure**');
    expect(out.length).toBeLessThanOrEqual(ceilingFor(cg));
  });
});

describe('a structure query whose words match no code', () => {
  let dir: string;
  let cg: ProjectMap;
  beforeAll(async () => {
    resetStructureCache();
    dir = project({
      'src/api/handler.ts': "import { readRow } from '../db/store';\nexport function handle() { return readRow(); }\n",
      'src/db/store.ts': 'export function readRow() { return 1; }\n',
      'README.md': '# Shop\n\n## Where to start\nStart with the handler, then the store.\n',
    });
    cg = await ProjectMap.init(dir, { index: true });
  });
  afterAll(() => {
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('answers with the section, not with No relevant code found, and keeps the Docs block', async () => {
    const off = await explore(cg, 'where do I start', OFF);
    expect(off).toContain('No relevant code found');
    const out = await explore(cg, 'where do I start');
    expect(out).toContain('**Project structure**');
    expect(out).not.toContain('No relevant code found');
    expect(out).toContain('README.md');
  });
});
