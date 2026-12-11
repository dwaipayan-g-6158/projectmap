/**
 * Prose files are indexed into the doc tables by a full index and kept current
 * by sync, without touching the code graph.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import CodeGraph from '../src/index';
import { DatabaseConnection } from '../src/db';
import { DocStore } from '../src/docs/doc-store';
import { EXTRACTION_VERSION } from '../src/extraction/extraction-version';

let dir: string;
const put = (rel: string, body: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};
const BT = '`';
function withStore<T>(fn: (s: DocStore, db: DatabaseConnection) => T): T {
  const db = DatabaseConnection.open(path.join(dir, '.codegraph', 'codegraph.db'));
  try { return fn(new DocStore(db.getDb()), db); } finally { db.close(); }
}
const docPaths = () => withStore((s) => s.listFiles().map((f) => f.path));
const headings = (p: string) => withStore((s) => s.sectionsOf(p).map((r) => r.headingPath));

function baseProject(): void {
  put('src/a.ts', 'export function alpha() { return 1; }\n');
  put('README.md', '# Project\nIntro.\n## Usage\nCall ' + BT + 'alpha' + BT + ' first.\n');
  put('docs/arch.md', '# Architecture\nWhy a daemon.\n');
}

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-docidx-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('full index', () => {
  it('indexes prose files and leaves the code graph as it was', async () => {
    baseProject();
    let cg = await CodeGraph.init(dir, { index: true });
    const withDocs = cg.getStats();
    expect(cg.getDocStats()).toMatchObject({ files: 2, sections: 3, oversize: 0 });
    cg.close();
    expect(docPaths()).toEqual(['README.md', 'docs/arch.md']);
    expect(headings('README.md')).toEqual(['Project', 'Project > Usage']);

    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-docidx-nodocs-'));
    try {
      fs.mkdirSync(path.join(other, 'src'));
      fs.writeFileSync(path.join(other, 'src/a.ts'), 'export function alpha() { return 1; }\n');
      cg = await CodeGraph.init(other, { index: true });
      const without = cg.getStats();
      cg.close();
      expect(withDocs.fileCount).toBe(without.fileCount);
      expect(withDocs.nodeCount).toBe(without.nodeCount);
      expect(withDocs.edgeCount).toBe(without.edgeCount);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('stamps the new extraction version', async () => {
    baseProject();
    const cg = await CodeGraph.init(dir, { index: true });
    cg.close();
    expect(EXTRACTION_VERSION).toBe(32);
    withStore((_s, db) => {
      const row = db.getDb().prepare("SELECT value FROM project_metadata WHERE key = 'indexed_with_extraction_version'").get() as { value: string };
      expect(row.value).toBe('32');
    });
  });

  for (const git of [false, true]) {
    it('skips ignored, oversize, binary and secret-shaped files' + (git ? ' (git repo)' : ''), async () => {
      baseProject();
      put('node_modules/x/README.md', '# Dep\n');
      put('.gitignore', 'out/\n');
      put('out/notes.md', '# Built\n');
      put('credentials.txt', 'user: x\n');
      put('big.md', Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
      put('bin.txt', Buffer.from('abc\0def'));
      if (git) execFileSync('git', ['init', '-q'], { cwd: dir });
      const cg = await CodeGraph.init(dir, { index: true });
      expect(cg.getDocStats().oversize).toBe(1);
      cg.close();
      expect(docPaths()).toEqual(['README.md', 'docs/arch.md']);
    });
  }
});

describe('containment', () => {
  it('never indexes a doc reached through a link that leaves the project', async () => {
    baseProject();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-docidx-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'notes.md'), '# Keys\nTOPSECRET_VALUE\n');
      fs.symlinkSync(outside, path.join(dir, 'docs', 'outside'), 'junction');
      const cg = await CodeGraph.init(dir, { index: true });
      cg.close();
      expect(docPaths()).toEqual(['README.md', 'docs/arch.md']);
      withStore((s) => expect(s.searchSections(['TOPSECRET_VALUE'], 5)).toEqual([]));
    } finally {
      fs.rmSync(path.join(dir, 'docs', 'outside'), { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('reconcileDocs', () => {
  it('yields to the event loop while it reads many files', async () => {
    const { reconcileDocs } = await import('../src/docs/doc-indexer');
    for (let i = 0; i < 400; i++) put('docs/n' + i + '.md', '# Note ' + i + '\n' + 'text '.repeat(400) + '\n');
    const cg = await CodeGraph.init(dir, { index: false });
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 1);
    try {
      const result = await reconcileDocs(dir, cg.getDocStore(), { yieldBudgetMs: 1 });
      expect(result.indexed).toBe(400);
    } finally {
      clearInterval(timer);
      cg.close();
    }
    expect(ticks).toBeGreaterThan(0);
  });
});

describe('codegraph status', () => {
  const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');
  const run = (args: string[]) => execFileSync(process.execPath, [BIN, 'status', ...args], {
    cwd: dir, encoding: 'utf-8', env: { ...process.env, CODEGRAPH_NO_DAEMON: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });

  it('reports doc files and sections, human and JSON', async () => {
    baseProject();
    put('big.md', Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    const cg = await CodeGraph.init(dir, { index: true });
    cg.close();
    const json = JSON.parse(run(['--json']).trim().split('\n').filter(Boolean).pop()!);
    expect(json).toMatchObject({ docFiles: 2, docSections: 3, docOversize: 1 });
    expect(run([])).toMatch(/Docs:\s+2 files, 3 sections \(1 over 2 MB skipped\)/);
  });
});

describe('sync', () => {
  it('follows edits and deletions, full and scoped', async () => {
    baseProject();
    let cg = await CodeGraph.init(dir, { index: true });
    put('README.md', '# Project\n## Install\nSteps.\n');
    await cg.sync();
    cg.close();
    expect(headings('README.md')).toEqual(['Project', 'Project > Install']);

    cg = await CodeGraph.open(dir);
    put('README.md', '# Renamed\n');
    await cg.sync({ paths: ['README.md'] });
    cg.close();
    expect(headings('README.md')).toEqual(['Renamed']);

    cg = await CodeGraph.open(dir);
    const nodesBefore = cg.getStats().nodeCount;
    fs.rmSync(path.join(dir, 'docs/arch.md'));
    await cg.sync({ paths: ['docs/arch.md'] });
    expect(cg.getStats().nodeCount).toBe(nodesBefore);
    fs.rmSync(path.join(dir, 'README.md'));
    await cg.sync();
    cg.close();
    expect(docPaths()).toEqual([]);
  });

  it('a new doc file is picked up by a full sync', async () => {
    baseProject();
    const cg = await CodeGraph.init(dir, { index: true });
    put('docs/new.rst', 'Guide\n=====\ntext\n');
    await cg.sync();
    cg.close();
    expect(docPaths()).toContain('docs/new.rst');
    expect(headings('docs/new.rst')).toEqual(['Guide']);
  });

  it('a mention survives an edit and sync of the code it names', async () => {
    baseProject();
    const cg = await CodeGraph.init(dir, { index: true });
    put('src/a.ts', '// moved down\nexport function alpha() { return 2; }\n');
    await cg.sync();
    cg.close();
    withStore((s) => {
      expect(s.sectionsMentioning(['alpha'], ['alpha'], 5).map((r) => r.headingPath)).toEqual(['Project > Usage']);
    });
  });
});
