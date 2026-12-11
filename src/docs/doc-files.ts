/**
 * Which project files are prose (markdown, text, reStructuredText, AsciiDoc)
 * and so go to the doc index rather than the code index. Light: no parser.
 */
import * as path from 'path';
import { isSourceFile } from '../extraction/grammars';
import type { Language } from '../types';

export type DocKind = 'markdown' | 'rst' | 'adoc' | 'text';

/** Files larger than this are not indexed (counted in `codegraph status`). */
export const DOC_MAX_BYTES = 2 * 1024 * 1024;

const KIND_BY_EXT: Record<string, DocKind> = {
  '.md': 'markdown', '.mdx': 'markdown', '.markdown': 'markdown',
  '.rst': 'rst',
  '.adoc': 'adoc', '.asciidoc': 'adoc',
  '.txt': 'text',
};

/** Well-known prose names, with no extension or a doc extension. */
const KNOWN_NAMES = new Set([
  'readme', 'license', 'licence', 'changelog', 'changes', 'history',
  'contributing', 'authors', 'notice', 'copying',
]);

/** Indexed, but too broad for the explore Docs block: they mention every name. */
const REFERENCE_NAMES = new Set(['license', 'licence', 'changelog', 'changes', 'history', 'authors', 'notice', 'copying']);

/** Never indexed, whatever their extension: names a secret is kept under. */
const SECRET_NAME = /^(?:\.env(?:\..*)?|(?:secrets?|credentials?|passwords?|tokens?|api[-_]?keys?)(?:[._-].*)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\..*)?)$/i;

function stem(relPath: string): { base: string; ext: string; stem: string } {
  const base = path.posix.basename(relPath.replace(/\\/g, '/'));
  const ext = path.posix.extname(base).toLowerCase();
  return { base, ext, stem: (ext ? base.slice(0, -ext.length) : base).toLowerCase() };
}

export function isDocumentFile(relPath: string, overrides?: Record<string, Language>, rootDir?: string): boolean {
  const { base, ext, stem: s } = stem(relPath);
  if (SECRET_NAME.test(base)) return false;
  if (isSourceFile(relPath, overrides, rootDir)) return false;
  if (ext in KIND_BY_EXT) return true;
  return ext === '' && KNOWN_NAMES.has(s);
}

export function docKindOf(relPath: string): DocKind {
  return KIND_BY_EXT[stem(relPath).ext] ?? 'text';
}

export function isReferenceDoc(relPath: string): boolean {
  return REFERENCE_NAMES.has(stem(relPath).stem);
}

/** A NUL byte in the first 8 KB marks a binary file. */
export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}
