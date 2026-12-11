/**
 * What may be sent to the model: one fail-closed rule over both indexes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { selectSummaryInputs, looksSecret, MAX_OUTLINE_CHARS } from '../src/summaries/select';
import { loadSummariesExcludePatterns, clearProjectConfigCache } from '../src/project-config';
import { isSecretPath } from '../src/docs/doc-files';

let dir: string;
let cg: ProjectMap;
let result: ReturnType<typeof selectSummaryInputs>;

function put(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}
const reasonOf = (p: string) => result.skipped.find((s) => s.path === p)?.reason;
const inputOf = (p: string) => result.inputs.find((i) => i.path === p);

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summary-select-'));
  put('.env', 'TOKEN=abc\n');
  put('id_rsa', '-----BEGIN OPENSSH PRIVATE KEY-----\n');
  put('secrets.json', '{"k": "v"}\n');
  put('src/secrets.ts', 'export const x = 1;\n');
  put('src/leak.ts', 'export const apiKey = "sk-ant-abcdefgh12345";\n');
  put('db/seed.sql', "INSERT INTO users VALUES ('admin', 'hunter2');\n");
  put('config/app.json', '{"db": {"host": "db.internal", "password": "hunter2secret"}}\n');
  put('README.md', '# Shop\nA small shop.\n');
  put('src/a.ts', 'export function a() { return 1; }\n');
  put('src/client.generated.ts', 'export function gen() { return 2; }\n');
  put('src/big.ts', Array.from({ length: 9000 }, (_, i) => 'export const v' + i + ' = ' + i + ';').join('\n'));
  put('src/huge-secret.ts', 'export function connect(password = "hunter2hunter2") { return password; }\n' +
    Array.from({ length: 9000 }, (_, i) => 'export const w' + i + ' = ' + i + ';').join('\n'));
  put('docs/huge.md', '# Huge\n' + 'word '.repeat(50_000));
  put('fixtures/x.ts', 'export function x() { return 3; }\n');
  cg = ProjectMap.initSync(dir);
  await cg.indexAll();
  result = selectSummaryInputs(cg, cg.getDocStore(), dir);
}, 180_000);

afterAll(() => {
  cg?.destroy();
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('selectSummaryInputs', () => {
  it('never sends a secret-named file, from either index', () => {
    for (const p of ['.env', 'id_rsa', 'secrets.json', 'src/secrets.ts']) expect(inputOf(p)).toBeUndefined();
    expect(reasonOf('src/secrets.ts')).toBe('secret-name');
  });

  it('skips code whose text looks like it holds a secret', () => {
    expect(inputOf('src/leak.ts')).toBeUndefined();
    expect(reasonOf('src/leak.ts')).toBe('secret-content');
  });

  it('does not send SQL, CSV or HTTP files', () => {
    expect(inputOf('db/seed.sql')).toBeUndefined();
    expect(reasonOf('db/seed.sql')).toBe('not-sent-kind');
  });

  it('sends a config file as its key names only', () => {
    const c = inputOf('config/app.json')!;
    expect(c.sourceKind).toBe('config');
    expect(c.text).toContain('password');
    expect(c.text).not.toContain('hunter2secret');
    expect(c.text).not.toContain('db.internal');
  });

  it('sends prose and code, with the index hash and an estimate', () => {
    const r = inputOf('README.md')!;
    expect(r.sourceKind).toBe('prose');
    expect(r.text).toContain('A small shop.');
    const a = inputOf('src/a.ts')!;
    expect(a.sourceKind).toBe('code');
    expect(a.sourceHash).toBe(cg.getFiles().find((f) => f.path === 'src/a.ts')!.contentHash);
    expect(a.estTokens).toBe(Math.ceil(a.text.length / 4));
  });

  it('skips generated files and over-large prose, with their reasons', () => {
    expect(reasonOf('src/client.generated.ts')).toBe('generated');
    expect(reasonOf('docs/huge.md')).toBe('too-large');
  });

  it('sends an over-large code file as the outline of its symbols, never its text', () => {
    const b = inputOf('src/big.ts')!;
    expect(b.sourceKind).toBe('outline');
    expect(b.text).toMatch(/\bv0\b/);
    expect(b.text).not.toContain('export const');
    expect(b.text.length).toBeLessThanOrEqual(MAX_OUTLINE_CHARS + 200);
    expect(b.sourceHash).toBe(cg.getFiles().find((f) => f.path === 'src/big.ts')!.contentHash);
    expect(reasonOf('src/big.ts')).toBeUndefined();
  });

  it('skips an outline that looks like it holds a secret', () => {
    expect(inputOf('src/huge-secret.ts')).toBeUndefined();
    expect(reasonOf('src/huge-secret.ts')).toBe('secret-content');
  });

  it('leaves out what summaries.exclude names, as excluded', () => {
    const r = selectSummaryInputs(cg, cg.getDocStore(), dir, { exclude: ['fixtures/', 'README.md'] });
    expect(r.inputs.find((i) => i.path === 'fixtures/x.ts')).toBeUndefined();
    expect(r.inputs.find((i) => i.path === 'README.md')).toBeUndefined();
    expect(r.skipped.find((s) => s.path === 'fixtures/x.ts')?.reason).toBe('excluded');
    expect(r.skipped.find((s) => s.path === 'README.md')?.reason).toBe('excluded');
    expect(r.inputs.find((i) => i.path === 'src/a.ts')).toBeDefined();
    expect(inputOf('fixtures/x.ts')).toBeDefined();
  });
});

describe('looksSecret', () => {
  it('finds keys, tokens and assigned passwords', () => {
    expect(looksSecret('-----BEGIN RSA PRIVATE KEY-----')).toBe(true);
    expect(looksSecret('x = "ghp_abcdefghijklmnopqrstuvwxyz0123"')).toBe(true);
    expect(looksSecret('AKIAABCDEFGHIJKLMNOP')).toBe(true);
    expect(looksSecret("const dbPassword = 'correcthorse'")).toBe(true);
    expect(looksSecret('function readPassword(prompt) { return ask(prompt); }')).toBe(false);
    expect(looksSecret('token: "short"')).toBe(false);
    expect(looksSecret('export DB_PASSWORD=hunter2hunter2')).toBe(true);
    expect(looksSecret('ENV API_KEY=abcd1234efgh5678')).toBe(true);
    expect(looksSecret('variable "db_password" {\n  type = string\n  default = "s3cr3tvalue"\n}')).toBe(true);
    expect(looksSecret('DATABASE_URL = postgres://app:pa55word@db.internal/app')).toBe(true);
    expect(looksSecret('auth = eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')).toBe(true);
    expect(looksSecret('const token = getTokenFromHeader(request);')).toBe(false);
    expect(looksSecret('password = os.environ["DB_PASSWORD"]')).toBe(false);
  });
});

describe('isSecretPath', () => {
  it('matches the doc index secret rules, copies included', () => {
    expect(isSecretPath('.env')).toBe(true);
    expect(isSecretPath('config/credentials.yml')).toBe(true);
    expect(isSecretPath('deploy/server.pem.bak')).toBe(true);
    expect(isSecretPath('.env.example')).toBe(false);
    expect(isSecretPath('src/app.ts')).toBe(false);
  });
});

describe('summaries.exclude in projectmap.json', () => {
  it('reads the patterns and skips bad entries', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summary-exclude-'));
    try {
      fs.writeFileSync(path.join(d, 'projectmap.json'), JSON.stringify({ summaries: { exclude: ['__tests__/fixtures/**', '', 3] } }));
      clearProjectConfigCache();
      expect(loadSummariesExcludePatterns(d)).toEqual(['__tests__/fixtures/**']);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });

  it('is empty without the key', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summary-exclude-'));
    try {
      fs.writeFileSync(path.join(d, 'projectmap.json'), JSON.stringify({ exclude: ['vendor/'] }));
      clearProjectConfigCache();
      expect(loadSummariesExcludePatterns(d)).toEqual([]);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});
