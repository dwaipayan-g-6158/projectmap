import { describe, it, expect } from 'vitest';
import { isDocumentFile, docKindOf, isReferenceDoc, looksBinary, DOC_MAX_BYTES } from '../src/docs/doc-files';

describe('isDocumentFile', () => {
  it('accepts prose extensions and well-known names', () => {
    for (const p of ['README.md', 'docs/a.MDX', 'notes.txt', 'x.rst', 'y.adoc', 'z.asciidoc', 'README', 'LICENSE', 'sub/CHANGELOG', 'Readme.markdown', 'CONTRIBUTING', 'NOTICE']) {
      expect(isDocumentFile(p), p).toBe(true);
    }
  });

  it('rejects code, config, binaries, secret-shaped names and unknown names', () => {
    for (const p of ['a.ts', 'a.json', 'a.yaml', 'credentials.txt', 'secrets.md', 'SECRETS', 'conf/credentials', 'image.png', 'Makefile', 'notes.docx']) {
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

  it('yields to an extension a codegraph.json override maps to a language', () => {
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
