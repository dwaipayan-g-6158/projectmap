/**
 * Prose files are indexed into the doc tables by a full index and kept current
 * by sync, without touching the code graph.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFileSync } from 'child_process';
import ProjectMap from '../src/index';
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
  const db = DatabaseConnection.open(path.join(dir, '.projectmap', 'projectmap.db'));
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
    let cg = await ProjectMap.init(dir, { index: true });
    const withDocs = cg.getStats();
    expect(cg.getDocStats()).toMatchObject({ files: 2, sections: 3, oversize: 0 });
    cg.close();
    expect(docPaths()).toEqual(['README.md', 'docs/arch.md']);
    expect(headings('README.md')).toEqual(['Project', 'Project > Usage']);

    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-docidx-nodocs-'));
    try {
      fs.mkdirSync(path.join(other, 'src'));
      fs.writeFileSync(path.join(other, 'src/a.ts'), 'export function alpha() { return 1; }\n');
      cg = await ProjectMap.init(other, { index: true });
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
    const cg = await ProjectMap.init(dir, { index: true });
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
      const cg = await ProjectMap.init(dir, { index: true });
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
      const cg = await ProjectMap.init(dir, { index: true });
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
    const cg = await ProjectMap.init(dir, { index: false });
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

describe('projectmap status', () => {
  const BIN = path.resolve(__dirname, '../dist/bin/projectmap.js');
  const run = (args: string[]) => execFileSync(process.execPath, [BIN, 'status', ...args], {
    cwd: dir, encoding: 'utf-8', env: { ...process.env, PROJECTMAP_NO_DAEMON: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });

  it('reports doc files and sections, human and JSON', async () => {
    baseProject();
    put('big.md', Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    const cg = await ProjectMap.init(dir, { index: true });
    cg.close();
    const json = JSON.parse(run(['--json']).trim().split('\n').filter(Boolean).pop()!);
    expect(json).toMatchObject({ docFiles: 2, docSections: 3, docOversize: 1 });
    expect(run([])).toMatch(/Docs:\s+2 files, 3 sections \(1 over 2 MB skipped\)/);
  });
});

describe('sync', () => {
  it('follows edits and deletions, full and scoped', async () => {
    baseProject();
    let cg = await ProjectMap.init(dir, { index: true });
    put('README.md', '# Project\n## Install\nSteps.\n');
    await cg.sync();
    cg.close();
    expect(headings('README.md')).toEqual(['Project', 'Project > Install']);

    cg = await ProjectMap.open(dir);
    put('README.md', '# Renamed\n');
    await cg.sync({ paths: ['README.md'] });
    cg.close();
    expect(headings('README.md')).toEqual(['Renamed']);

    cg = await ProjectMap.open(dir);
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
    const cg = await ProjectMap.init(dir, { index: true });
    put('docs/new.rst', 'Guide\n=====\ntext\n');
    await cg.sync();
    cg.close();
    expect(docPaths()).toContain('docs/new.rst');
    expect(headings('docs/new.rst')).toEqual(['Guide']);
  });

  it('a mention survives an edit and sync of the code it names', async () => {
    baseProject();
    const cg = await ProjectMap.init(dir, { index: true });
    put('src/a.ts', '// moved down\nexport function alpha() { return 2; }\n');
    await cg.sync();
    cg.close();
    withStore((s) => {
      expect(s.sectionsMentioning(['alpha'], ['alpha'], 5).map((r) => r.headingPath)).toEqual(['Project > Usage']);
    });
  });
});

describe('config and every other file', () => {
  const SECRET = 'hunter2';
  function everyFileProject(): void {
    baseProject();
    put('config/app.json', '{\n  "database": { "host": "db", "password": "hunter2" },\n  "blob": "{\\"token\\":\\"hunter2\\"}"\n}\n');
    put('docker-compose.yml', 'services:\n  db:\n    environment:\n      PASSWORD: hunter2\nscript: |\n  password: hunter2\n');
    put('Cargo.toml', '[package]\nname = "x"\n[db]\npassword = "hunter2"\nnotes = """\ntoken = hunter2\n"""\n');
    put('setup.cfg', '[tool]\npassword = hunter2\n');
    put('.env.example', 'DB_PASSWORD=hunter2\n');
    put('prod.env', 'DB_PASSWORD=hunter2\n');
    put('.envrc', 'export DB_PASSWORD=hunter2\n');
    put('settings.conf', 'password = hunter2\nuser = admin\nport = 5432\n');
    put('deploy.props', 'password = hunter2\nuser = admin\n');
    put('dump.sql', 'CREATE TABLE users (id INT);\nINSERT INTO users VALUES (1);\n');
    put('notes.txt', 'Plain notes.\n');
    put('package-lock.json', '{ "lockfileVersion": 3 }\n');
  }

  it('stores no value anywhere and leaves out secret, lock and key-value files', async () => {
    everyFileProject();
    const cg = await ProjectMap.init(dir, { index: true });
    cg.close();
    const paths = docPaths();
    for (const absent of ['prod.env', '.envrc', 'deploy.props', 'package-lock.json']) expect(paths, absent).not.toContain(absent);
    for (const present of ['config/app.json', 'docker-compose.yml', 'Cargo.toml', 'setup.cfg', 'settings.conf', '.env.example', 'dump.sql', 'notes.txt']) expect(paths, present).toContain(present);
    withStore((s, db) => {
      expect(s.listFiles().find((f) => f.path === 'dump.sql')!.kind).toBe('other');
      expect(s.listFiles().find((f) => f.path === 'config/app.json')!.kind).toBe('config');
      expect(s.sectionsOf('config/app.json').map((r) => r.headingPath)).toEqual(['database', 'blob']);
      const raw = db.getDb();
      const fts = raw.prepare("SELECT count(*) AS n FROM doc_sections_fts WHERE doc_sections_fts MATCH 'hunter2'").get() as { n: number };
      expect(fts.n).toBe(0);
      const mentions = raw.prepare("SELECT count(*) AS n FROM doc_mentions WHERE token LIKE '%hunter2%' OR tail LIKE '%hunter2%'").get() as { n: number };
      expect(mentions.n).toBe(0);
      const heads = raw.prepare("SELECT count(*) AS n FROM doc_sections WHERE heading_path LIKE '%hunter2%'").get() as { n: number };
      expect(heads.n).toBe(0);
      const keys = raw.prepare("SELECT token FROM doc_mentions m JOIN doc_sections s ON s.id = m.section_id WHERE s.file_path = 'config/app.json'").all() as Array<{ token: string }>;
      expect(keys.map((k) => k.token)).toContain('database.host');
      const found = raw.prepare("SELECT count(*) AS n FROM doc_sections_fts WHERE doc_sections_fts MATCH 'host'").get() as { n: number };
      expect(found.n).toBeGreaterThan(0);
    });
    expect(JSON.stringify(withStore((s) => s.listFiles()))).not.toContain(SECRET);
  });

  it('leaves the code graph as it was', async () => {
    everyFileProject();
    let cg = await ProjectMap.init(dir, { index: true });
    const withAll = cg.getStats();
    cg.close();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-docidx-plain-'));
    try {
      for (const rel of ['src/a.ts', 'docker-compose.yml']) {
        fs.mkdirSync(path.dirname(path.join(other, rel)), { recursive: true });
        fs.copyFileSync(path.join(dir, rel), path.join(other, rel));
      }
      cg = await ProjectMap.init(other, { index: true });
      const plain = cg.getStats();
      cg.close();
      expect(withAll.fileCount).toBe(plain.fileCount);
      expect(withAll.nodeCount).toBe(plain.nodeCount);
      expect(withAll.edgeCount).toBe(plain.edgeCount);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('an index from before picks the new files up on its next sync, without a re-index', async () => {
    everyFileProject();
    let cg = await ProjectMap.init(dir, { index: true });
    cg.close();
    withStore((s, db) => {
      s.deleteFile('dump.sql');
      db.getDb().prepare("DELETE FROM project_metadata WHERE key = 'doc_index_version'").run();
    });
    cg = await ProjectMap.open(dir);
    await cg.sync({ paths: ['src/a.ts'] });
    cg.close();
    expect(docPaths()).toContain('dump.sql');
  });

  it('a scoped sync removes a file that is no longer a document', async () => {
    everyFileProject();
    let cg = await ProjectMap.init(dir, { index: true });
    cg.close();
    expect(docPaths()).toContain('notes.txt');
    // Still on disk, but a projectmap.json override now makes it code.
    put('projectmap.json', JSON.stringify({ extensions: { '.txt': 'python' } }));
    cg = await ProjectMap.open(dir);
    await cg.sync({ paths: ['notes.txt'] });
    cg.close();
    expect(docPaths()).not.toContain('notes.txt');
  });
});
