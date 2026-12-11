import { describe, it, expect } from 'vitest';
import { isDocumentFile, docKindOf, isReferenceDoc, looksBinary, DOC_MAX_BYTES, classifyDocFile, configFormatOf, isProseDocPath } from '../src/docs/doc-files';

describe('isDocumentFile', () => {
  it('accepts prose extensions and well-known names', () => {
    for (const p of ['README.md', 'docs/a.MDX', 'notes.txt', 'x.rst', 'y.adoc', 'z.asciidoc', 'README', 'LICENSE', 'sub/CHANGELOG', 'Readme.markdown', 'CONTRIBUTING', 'NOTICE']) {
      expect(isDocumentFile(p), p).toBe(true);
    }
  });

  it('rejects code, config, binaries, secret-shaped names and unknown names', () => {
    for (const p of ['a.ts', 'credentials.txt', 'secrets.md', 'SECRETS', 'conf/credentials', 'image.png', 'notes.docx']) {
      expect(isDocumentFile(p), p).toBe(false);
    }
  });

  it('rejects every secret-shaped name, singular and plural', () => {
    for (const p of ['secret.txt', 'credential.md', 'passwords.txt', 'password.md', 'token.txt', 'api-keys.txt', 'api_key.md', 'apikeys.txt', '.env.txt', '.env.local.md', 'id_rsa.txt', 'id_ed25519.md', 'conf/Secrets.TXT']) {
      expect(isDocumentFile(p), p).toBe(false);
    }
    for (const p of ['secrets-management.md', 'docs/tokenizer.md', 'environment.md']) {
      expect(isDocumentFile(p), p).toBe(p !== 'secrets-management.md');
    }
  });

  it('yields to an extension a projectmap.json override maps to a language', () => {
    expect(isDocumentFile('x.txt', { '.txt': 'python' } as any)).toBe(false);
  });
});

describe('docKindOf', () => {
  it('maps extensions to kinds', () => {
    expect(docKindOf('a.md')).toBe('markdown');
    expect(docKindOf('a.mdx')).toBe('markdown');
    expect(docKindOf('a.markdown')).toBe('markdown');
    expect(docKindOf('a.rst')).toBe('rst');
    expect(docKindOf('a.adoc')).toBe('adoc');
    expect(docKindOf('a.asciidoc')).toBe('adoc');
    expect(docKindOf('a.txt')).toBe('text');
    expect(docKindOf('LICENSE')).toBe('text');
  });
});

describe('isReferenceDoc', () => {
  it('names changelogs and licences', () => {
    expect(isReferenceDoc('CHANGELOG.md')).toBe(true);
    expect(isReferenceDoc('pkg/LICENSE')).toBe(true);
    expect(isReferenceDoc('HISTORY.rst')).toBe(true);
    expect(isReferenceDoc('docs/design.md')).toBe(false);
    expect(isReferenceDoc('README.md')).toBe(false);
  });
});

describe('looksBinary', () => {
  it('detects a NUL in the first 8 KB only', () => {
    expect(looksBinary(Buffer.from('hello\0world'))).toBe(true);
    expect(looksBinary(Buffer.from('plain text'))).toBe(false);
    const late = Buffer.alloc(9000, 0x61); late[8500] = 0;
    expect(looksBinary(late)).toBe(false);
  });
  it('caps at 2 MB', () => { expect(DOC_MAX_BYTES).toBe(2 * 1024 * 1024); });
});

describe('classifyDocFile (every file)', () => {
  it('reads config formats as config', () => {
    for (const p of ['config/app.json', 'tsconfig.json', 'Cargo.toml', 'setup.cfg', 'tox.ini', '.env.example', 'deploy/.env.sample', 'docker-compose.yml', 'k8s/app.yaml', 'a.jsonc', 'b.json5']) {
      expect(classifyDocFile(p), p).toBe('config');
    }
    expect(configFormatOf('a.jsonc')).toBe('json');
    expect(configFormatOf('Cargo.toml')).toBe('toml');
    expect(configFormatOf('setup.cfg')).toBe('ini');
    expect(configFormatOf('.env.example')).toBe('env');
    expect(configFormatOf('x.yml')).toBe('yaml');
    expect(configFormatOf('README.md')).toBeNull();
  });

  it('reads any other text file as other', () => {
    for (const p of ['schema.sql', 'data.csv', 'data.tsv', 'Makefile', 'Procfile', 'requests.http']) {
      expect(classifyDocFile(p), p).toBe('other');
    }
  });

  it('never reads a secret-shaped file', () => {
    for (const p of ['.env', '.env.local', 'prod.env', '.envrc', 'server.pem', 'tls.key', 'cert.p12', 'cert.pfx', 'store.jks', 'app.keystore',
      'id_rsa', 'id_rsa.pub', 'id_ed25519', 'id_ecdsa', '.npmrc', '.netrc', '.pypirc', '.htpasswd', '.pgpass', '.git-credentials', 'kubeconfig',
      'prod.tfvars', 'terraform.tfstate', 'terraform.tfstate.backup', 'credentials.json', 'secrets.yaml', 'secret.toml', 'passwords.csv', 'tokens.ini', 'api-key.json']) {
      expect(classifyDocFile(p), p).toBeNull();
    }
  });

  it('never reads a lockfile, a binary or non-prose extension, or a generated file', () => {
    for (const p of ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock', 'Gemfile.lock', 'poetry.lock', 'composer.lock', 'Pipfile.lock', 'go.sum', 'x.lock',
      'src/logo.png', 'a.jpg', 'font.woff2', 'a.zip', 'a.tar.gz', 'a.mp4', 'a.wasm', 'A.class', 'lib.so', 'a.dll', 'a.exe', 'doc.pdf', 'notes.docx', 'app.js.map', 'icon.svg', 'bundle.min.js', 'style.min.css',
      'src/app.ts']) {
      expect(classifyDocFile(p), p).toBeNull();
    }
  });

  it('never reads the index folder, git, a dotfile or an unknown extensionless name', () => {
    for (const p of ['.projectmap/.gitignore', '.projectmap/projectmap.db-wal', '.git/config', 'sub/.git/HEAD', '.gitignore', '.prettierrc', 'src/old', 'bin/run']) {
      expect(classifyDocFile(p), p).toBeNull();
    }
  });

  it('keeps the prose kinds as before', () => {
    expect(classifyDocFile('README.md')).toBe('markdown');
    expect(classifyDocFile('docs/x.rst')).toBe('rst');
    expect(classifyDocFile('LICENSE')).toBe('text');
    expect(classifyDocFile('notes.txt')).toBe('text');
    expect(docKindOf('a.json')).toBe('config');
    expect(isProseDocPath('README.md')).toBe(true);
    expect(isProseDocPath('LICENSE')).toBe(true);
    expect(isProseDocPath('a.json')).toBe(false);
    expect(isProseDocPath('schema.sql')).toBe(false);
  });
});

describe('classifyDocFile (renamed and unknown config)', () => {
  it('reads a config file behind a backup or template suffix as config, by its inner name', () => {
    for (const p of ['config/app.json.example', 'config/settings.yml.bak', 'parameters.yml.dist', 'settings.toml.orig', 'values.yaml.tpl', 'docker-compose.yml.j2', 'x.ini.bak', 'settings.cfg.old', 'foo.yaml.backup', 'appsettings.json.template', 'app.json.default', 'app.json~']) {
      expect(classifyDocFile(p), p).toBe('config');
    }
    expect(configFormatOf('config/app.json.example')).toBe('json');
    expect(configFormatOf('settings.yml.bak')).toBe('yaml');
    expect(configFormatOf('settings.toml.orig')).toBe('toml');
  });

  it('never reads a secret, source file or unknown config format behind a suffix, or a format with no reader', () => {
    for (const p of ['.env.local.bak', 'credentials.json.example', 'deploy/env.sh.example', 'app.py.bak', 'application.properties.bak', 'my.cnf', 'web.config', 'Info.plist', 'client.ovpn', 'main.hcl', 'main.tf', 'a.jsonl', 'a.ndjson', 'config.yml.swp']) {
      expect(classifyDocFile(p), p).toBeNull();
    }
  });

  it('reads as other only the allowed text kinds; database, swap, log and coverage files never', () => {
    for (const p of ['db.sqlite3', 'db/development.sqlite3', 'app.db-wal', 'app.db-shm', 'x.sqlite3-journal', '.main.ts.swp', 'a.swo', 'server.log', 'npm-debug.log', 'coverage/lcov.info', 'notes.unknownext', 'README.weird']) {
      expect(classifyDocFile(p), p).toBeNull();
    }
  });
});
