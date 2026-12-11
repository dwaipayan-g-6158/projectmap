/**
 * Config files are read as key names only. A value is never part of the result,
 * however it is written, and a file the reader does not understand gives null
 * (index nothing) rather than a guess.
 */
import { describe, it, expect } from 'vitest';
import { splitConfigKeys } from '../src/docs/config-keys';

const SECRET = 'hunter2';
function noSecret(result: unknown): void {
  expect(JSON.stringify(result)).not.toContain(SECRET);
}
function keysOf(result: ReturnType<typeof splitConfigKeys>): string[] {
  return (result ?? []).flatMap((s) => s.mentions).sort();
}

describe('json', () => {
  it('gives one section per top-level key with dotted key paths, and no value', () => {
    const text = '{\n  // comment\n  "database": {\n    "host": "db",\n    "password": "hunter2"\n  },\n  "servers": [{ "port": 1 }],\n  "name": "x",\n}\n';
    const r = splitConfigKeys(text, 'json')!;
    expect(r.map((s) => s.headingPath)).toEqual(['database', 'servers', 'name']);
    expect(r[0]!.startLine).toBe(3);
    expect(r[0]!.endLine).toBe(6);
    expect(r[0]!.mentions).toEqual(['database', 'database.host', 'database.password']);
    expect(keysOf(r)).toContain('servers.port');
    noSecret(r);
  });

  it('never reads a key out of a string value', () => {
    const r = splitConfigKeys('{ "blob": "{\\"password\\":\\"hunter2\\"}" }', 'json')!;
    expect(keysOf(r)).toEqual(['blob']);
    noSecret(r);
  });

  it('gives null for a file it cannot parse', () => {
    expect(splitConfigKeys('{ "a": 1, ', 'json')).toBeNull();
    expect(splitConfigKeys('[1, 2, 3]', 'json')).toBeNull();
  });

  it('drops a key that is not a name', () => {
    const r = splitConfigKeys('{ "hello world": 1, "ok": { "a b": 2, "c": 3 } }', 'json')!;
    expect(keysOf(r)).toEqual(['ok', 'ok.c']);
  });
});

describe('yaml', () => {
  it('nests by indentation, list items included', () => {
    const text = 'database:\n  host: db\n  password: hunter2\nservers:\n  - name: a\n    port: 1\nname: x\n';
    const r = splitConfigKeys(text, 'yaml')!;
    expect(r.map((s) => s.headingPath)).toEqual(['database', 'servers', 'name']);
    expect(keysOf(r)).toEqual(['database', 'database.host', 'database.password', 'name', 'servers', 'servers.name', 'servers.port']);
    noSecret(r);
  });

  it('never reads a key out of a block scalar, a quoted string or a continued plain value', () => {
    const text = [
      'script: |',
      '  password: hunter2',
      '  token: hunter2',
      'folded: >-',
      '  secret: hunter2',
      'quoted: "first line',
      '  password: hunter2"',
      'plain: some words',
      '  password: hunter2',
      'after: 1',
    ].join('\n');
    const r = splitConfigKeys(text, 'yaml')!;
    expect(keysOf(r)).toEqual(['after', 'folded', 'plain', 'quoted', 'script']);
    noSecret(r);
  });

  it('does not take an escaped quote for the end of a multi-line string', () => {
    const text = 'quoted: "line one\n  still \\" inside\n  password: hunter2"\nafter: 1\n';
    const r = splitConfigKeys(text, 'yaml')!;
    expect(keysOf(r)).toEqual(['after', 'quoted']);
    noSecret(r);
  });

  it('gives null for tab indentation or a quote that never closes', () => {
    expect(splitConfigKeys('a:\n\tb: 1\n', 'yaml')).toBeNull();
    expect(splitConfigKeys('a: "open\nb: 1\n', 'yaml')).toBeNull();
  });
});

describe('toml', () => {
  it('gives a section per table and per root key', () => {
    const text = 'title = "x"\n\n[package]\nname = "a"\nversion = "1"\n\n[database.main]\npassword = "hunter2"\n\n[[bin]]\nname = "b"\n';
    const r = splitConfigKeys(text, 'toml')!;
    expect(r.map((s) => s.headingPath)).toEqual(['title', 'package', 'database.main', 'bin']);
    expect(keysOf(r)).toEqual(['bin', 'bin.name', 'database.main', 'database.main.password', 'package', 'package.name', 'package.version', 'title']);
    noSecret(r);
  });

  it('never reads a key out of a multi-line string or array', () => {
    const text = 'notes = """\ntoken = hunter2\n"""\nlist = [\n  "password = hunter2",\n]\nafter = 1\n';
    const r = splitConfigKeys(text, 'toml')!;
    expect(keysOf(r)).toEqual(['after', 'list', 'notes']);
    noSecret(r);
  });

  it('gives null for an unterminated multi-line string', () => {
    expect(splitConfigKeys('a = """\nnever closed\n', 'toml')).toBeNull();
  });
});

describe('ini', () => {
  it('gives a section per [section], skipping continuation lines', () => {
    const text = '; comment\n[server]\nhost = a\npassword = hunter2\nnotes = first\n  token = hunter2\n[client]\nport: 1\n';
    const r = splitConfigKeys(text, 'ini')!;
    expect(r.map((s) => s.headingPath)).toEqual(['server', 'client']);
    expect(keysOf(r)).toEqual(['client', 'client.port', 'server', 'server.host', 'server.notes', 'server.password']);
    noSecret(r);
  });

  it('gives null for a line that is not ini (an nginx block)', () => {
    expect(splitConfigKeys('server {\n  listen 80;\n}\n', 'ini')).toBeNull();
  });
});

describe('env', () => {
  it('gives the variable names, never their values', () => {
    const r = splitConfigKeys('# example\nDB_HOST=localhost\nexport DB_PASSWORD=hunter2\nMULTI="a\nhunter2"\n', 'env')!;
    expect(keysOf(r)).toEqual(['DB_HOST', 'DB_PASSWORD', 'MULTI']);
    noSecret(r);
  });
});

describe('caps and speed', () => {
  it('caps sections and key paths per file', () => {
    const big = '{' + Array.from({ length: 50000 }, (_, i) => '"k' + i + '": 1').join(',') + '}';
    const r = splitConfigKeys(big, 'json')!;
    expect(r.length).toBeLessThanOrEqual(500);
    expect(keysOf(r).length).toBeLessThanOrEqual(2000);
  });

  it('caps the depth of a key path at six', () => {
    const r = splitConfigKeys('{"a":{"b":{"c":{"d":{"e":{"f":{"g":{"h":1}}}}}}}}', 'json')!;
    expect(Math.max(...keysOf(r).map((k) => k.split('.').length))).toBeLessThanOrEqual(6);
  });

  it('reads a 2 MB single-line file in linear time', () => {
    const make = (n: number) => '{' + Array.from({ length: n }, (_, i) => '"k' + i + '": "' + 'v'.repeat(20) + '"').join(',') + '}';
    const small = make(20000);
    const large = make(80000);
    let t = Date.now();
    splitConfigKeys(small, 'json');
    const ts = Math.max(1, Date.now() - t);
    t = Date.now();
    splitConfigKeys(large, 'json');
    const tl = Date.now() - t;
    expect(large.length).toBeGreaterThan(2_000_000);
    expect(tl).toBeLessThan(2000);
    expect(tl).toBeLessThan(ts * 8 + 50);
  });
});
