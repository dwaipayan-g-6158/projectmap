/**
 * Config files answer with their key names and never a value; other text
 * files take a Docs slot only when no prose doc matched; a file the code index
 * has (YAML) is answered by the code index exactly as before.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

const SECRET = 'hunter2';
let dir: string;
let cg: ProjectMap;

function put(rel: string, body: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
}
async function run(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await new ToolHandler(cg).execute(tool, args);
  expect(res.isError).toBeFalsy();
  return res.content?.[0]?.text ?? '';
}
const explore = (query: string) => run('projectmap_explore', { query });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-explore-config-'));
  put('src/db.ts', 'export function connectDatabase(host: string) { return host; }\n');
  put('src/main/java/app/Config.java', 'package app;\npublic class Config { public String host() { return "x"; } }\n');
  put('src/main/resources/application.yml', 'spring:\n  datasource:\n    url: jdbc:x\n    password: hunter2\n');
  put('deploy/app.yml', 'replicas: 2\nsecret:\n  password: hunter2\n');
  put('config/app.json', '{\n  "database": { "host": "db", "password": "hunter2" },\n  "blob": "{\\"password\\":\\"hunter2\\"}"\n}\n');
  put('Cargo.toml', '[package]\nname = "x"\n[db]\npassword = "hunter2"\n');
  put('setup.cfg', '[tool]\npassword = hunter2\n');
  put('.env.example', 'DB_PASSWORD=hunter2\n');
  put('README.md', '# Shop\n\n## Invoices\nInvoices are rounded before they are stored.\n\n## Hosting\nPass the `host` flag to choose a server.\n');
  put('config/app.json.example', '{\n  "database": { "host": "db", "password": "hunter2" }\n}\n');
  put('config/settings.yml.bak', 'billing:\n  description: |\n    Billing settings.\n    Edit with care.\n  password: hunter2\n');
  put('my.cnf', '[client]\npassword=hunter2\n');
  put('deploy/env.sh.example', '#!/bin/sh\n# Stripe\nexport STRIPE_SECRET=hunter2\n');
  put('data/notes.sql', '-- ledger notes\nSELECT 1;\n');
  put('data/invoices.csv', 'id,total\n1,10\nInvoices are rounded here too\n');
  cg = await ProjectMap.init(dir, { index: true });
});

afterAll(() => {
  cg.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('no value in any answer', () => {
  it.each([
    'database host', 'database.host', 'config/app.json', 'config/app.json:1-40', 'password', 'app.json',
    'Cargo.toml', 'setup.cfg', '.env.example', 'DB_PASSWORD', 'deploy/app.yml', 'secret password',
  ])('explore %s', async (q) => {
    expect(await explore(q)).not.toContain(SECRET);
  });

  it.each(['config/app.json', 'Cargo.toml', '.env.example', 'deploy/app.yml', 'src/main/resources/application.yml'])('projectmap_node %s', async (file) => {
    expect(await run('projectmap_node', { file })).not.toContain(SECRET);
  });
});

describe('renamed and unknown config files', () => {
  it.each(['database password', 'config/app.json.example', 'billing password', 'config/settings.yml.bak', 'client password', 'my.cnf', 'STRIPE_SECRET', 'deploy/env.sh.example'])('explore %s shows no value', async (q) => {
    expect(await explore(q)).not.toContain(SECRET);
  });
  it.each(['config/app.json.example', 'config/settings.yml.bak', 'my.cnf', 'deploy/env.sh.example'])('projectmap_node %s shows no value', async (file) => {
    expect(await run('projectmap_node', { file })).not.toContain(SECRET);
  });

  it('a text file edited into key = value lines since it was indexed is not quoted', async () => {
    expect(await explore('ledger notes')).toContain('data/notes.sql');
    put('data/notes.sql', '-- ledger notes\npassword = hunter2\nuser = admin\n');
    const out = await explore('ledger notes');
    expect(out).not.toContain(SECRET);
    expect(await run('projectmap_node', { file: 'data/notes.sql' })).not.toContain(SECRET);
  });
});

describe('key names are reachable', () => {
  it('names the file and the key for a key path', async () => {
    const out = await explore('database.host');
    expect(out).toContain('config/app.json');
    expect(out).toContain('database.host');
  });

  it('outlines a named config file by key, line-numbered', async () => {
    const out = await explore('config/app.json');
    expect(out).toContain('(config: key names only)');
    expect(out).toMatch(/2\tdatabase/);
    expect(out).toContain('database.host');
  });
});

describe('the code index keeps a file it has', () => {
  it.each([
    ['explore', 'src/main/resources/application.yml'],
    ['explore', 'application.yml connectDatabase'],
    ['explore', 'deploy/app.yml'],
    ['node', 'src/main/resources/application.yml'],
    ['node', 'deploy/app.yml'],
  ])('%s %s answers as without the doc rows', async (tool, arg) => {
    const ask = () => (tool === 'node' ? run('projectmap_node', { file: arg }) : explore(arg));
    const withDocs = await ask();
    const db = (cg as any).db.getDb();
    const saved = db.prepare("SELECT path FROM doc_files WHERE path LIKE '%.yml'").all() as Array<{ path: string }>;
    expect(saved.length).toBe(2);
    db.exec('SAVEPOINT strip');
    db.exec("DELETE FROM doc_mentions WHERE section_id IN (SELECT id FROM doc_sections WHERE file_path LIKE '%.yml'); DELETE FROM doc_sections WHERE file_path LIKE '%.yml'; DELETE FROM doc_files WHERE path LIKE '%.yml';");
    try {
      expect(withDocs).toBe(await ask());
    } finally {
      db.exec('ROLLBACK TO strip; RELEASE strip');
    }
  });
});

describe('an exact key name', () => {
  it('ranks the config section that defines it with the prose that names part of it', async () => {
    const out = await explore('database.host');
    const docs = out.slice(out.indexOf('**Docs ('));
    expect(docs).toContain('config/app.json');
  });
});

describe('prose first', () => {
  it('a README section takes the Docs slot ahead of a CSV that matches the same words', async () => {
    const out = await explore('why are invoices rounded');
    expect(out).toContain('README.md');
    expect(out).not.toContain('data/invoices.csv');
  });
});
