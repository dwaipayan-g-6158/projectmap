/**
 * What may be sent to the model: one fail-closed rule over both indexes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import CodeGraph from '../src/index';
import { selectSummaryInputs, looksSecret } from '../src/summaries/select';
import { isSecretPath } from '../src/docs/doc-files';

let dir: string;
let cg: CodeGraph;
let result: ReturnType<typeof selectSummaryInputs>;

function put(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}
const reasonOf = (p: string) => result.skipped.find((s) => s.path === p)?.reason;
const inputOf = (p: string) => result.inputs.find((i) => i.path === p);

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-summary-select-'));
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
  cg = CodeGraph.initSync(dir);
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

  it('skips generated and over-large files, with their reasons', () => {
    expect(reasonOf('src/client.generated.ts')).toBe('generated');
    expect(reasonOf('src/big.ts')).toBe('too-large');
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
