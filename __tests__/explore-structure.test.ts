/**
 * The Project structure section and the queries that get it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ProjectMap from '../src/index';
import {
  STRUCTURE_HEADER,
  STRUCTURE_MAX_CHARS,
  buildStructureSection,
  isStructureQuery,
  readContainedText,
  resetStructureCache,
} from '../src/mcp/explore-structure';

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-structure-'));
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}

const LAYERED = {
  'src/db/store.ts': 'export function openStore() { return 1; }\nexport function readRow() { return openStore(); }\n',
  'src/db/schema.ts': 'export const TABLES = 3;\n',
  'src/api/handler.ts': "import { readRow } from '../db/store';\nexport function handle() { return readRow(); }\n",
  'src/api/routes.ts': "import { handle } from './handler';\nexport function routes() { return handle(); }\n",
  'src/api/README.md': '# HTTP handlers\n\nRequests come in here.\n',
  'src/main.ts': "import { routes } from './api/routes';\nimport { openStore } from './db/store';\nopenStore();\nroutes();\nroutes();\n",
};

function section(cg: ProjectMap): string | null {
  const stats = cg.getStats();
  return buildStructureSection(cg, cg.getProjectRoot(), cg.getDocStore(), stats);
}

describe('isStructureQuery', () => {
  it.each(['how is this project structured', 'architecture overview', 'where do I start', 'give me the big picture'])(
    'is true for %s',
    (q) => expect(isStructureQuery(q)).toBe(true)
  );
  it.each(['how is this project structured', 'project layout', 'entry points of the app', 'what is the structure of this codebase'])(
    'is true for a structure word about the whole project: %s',
    (q) => expect(isStructureQuery(q)).toBe(true)
  );
  it.each(['structure of the config file', 'how is the layout of the request structured', 'what is the entry point for the request handler'])(
    'is false for a structure word about one thing: %s',
    (q) => expect(isStructureQuery(q)).toBe(false)
  );
  it.each(['why is there a daemon', 'overview of parseConfig and loadEnv', 'README.md overview', 'src/app.ts layout', 'how does indexing work'])(
    'is false for %s',
    (q) => expect(isStructureQuery(q)).toBe(false)
  );
});

describe('buildStructureSection', () => {
  let dir: string;
  let cg: ProjectMap;
  beforeAll(async () => {
    resetStructureCache();
    dir = project(LAYERED);
    cg = await ProjectMap.init(dir, { index: true });
  });
  afterAll(() => {
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('names the directories, their README role, the dependency direction and the entry point', () => {
    const text = section(cg)!;
    expect(text.startsWith(STRUCTURE_HEADER)).toBe(true);
    expect(text).toContain('`src/api/`');
    expect(text).toContain('HTTP handlers');
    expect(text).toMatch(/Depends on: .*`src\/api\/` → `src\/db\/`/);
    expect(text).toMatch(/Entry points: .*`src\/main\.ts`/);
    expect(text.length).toBeLessThanOrEqual(STRUCTURE_MAX_CHARS);
    expect(text).not.toMatch(/use Read/i);
  });

  it('is the same text on a second call', () => {
    const a = section(cg);
    resetStructureCache();
    expect(section(cg)).toBe(a);
  });
});

describe('buildStructureSection edge cases', () => {
  const made: Array<{ dir: string; cg: ProjectMap }> = [];
  afterAll(() => {
    for (const m of made) {
      m.cg.close();
      fs.rmSync(m.dir, { recursive: true, force: true });
    }
  });
  async function open(files: Record<string, string>): Promise<ProjectMap> {
    resetStructureCache();
    const dir = project(files);
    const cg = await ProjectMap.init(dir, { index: true });
    made.push({ dir, cg });
    return cg;
  }

  it('reports circular imports', async () => {
    const cg = await open({
      'src/a/x.ts': "import { y } from '../b/y';\nexport function x() { return y(); }\n",
      'src/b/y.ts': "import { x } from '../a/x';\nexport function y() { return x(); }\n",
      'src/c/z.ts': 'export const z = 1;\n',
    });
    expect(section(cg)).toMatch(/Circular imports: 1 group/);
  });

  it('says nothing for a project that is one directory', async () => {
    const cg = await open({ 'lib/a.ts': 'export const a = 1;\n', 'lib/b.ts': 'export const b = 2;\n' });
    expect(section(cg)).toBeNull();
  });

  it('leaves the role out when the doc tables are gone, and does not throw', async () => {
    const cg = await open(LAYERED);
    (cg as any).db.getDb().exec('DROP TRIGGER IF EXISTS doc_sections_ad; DROP TABLE IF EXISTS doc_sections_fts; DROP TABLE doc_mentions; DROP TABLE doc_sections; DROP TABLE doc_files;');
    const text = section(cg)!;
    expect(text).toContain('`src/api/`');
    expect(text).not.toContain('HTTP handlers');
  });
});

describe('readContainedText', () => {
  it('reads a file under the limit and refuses one over it, as the viewer does', () => {
    const dir = project({ 'small.swift': 'let a = 1\n', 'big.swift': 'x'.repeat(4096) });
    try {
      expect(readContainedText(dir, 'small.swift', 1024)).toBe('let a = 1\n');
      expect(readContainedText(dir, 'big.swift', 1024)).toBeNull();
      expect(readContainedText(dir, 'missing.swift', 1024)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
