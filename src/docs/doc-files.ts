/**
 * Which project files go to the doc index, and as what: prose (markdown, text,
 * reStructuredText, AsciiDoc), config (key names only, never values), or any
 * other text file (paragraphs). Secret-shaped files, lockfiles, binaries and
 * generated files are never read. Light: no parser.
 */
import * as path from 'path';
import { isSourceFile } from '../extraction/grammars';
import { isGeneratedFile } from '../extraction/generated-detection';
import type { Language } from '../types';

export type DocKind = 'markdown' | 'rst' | 'adoc' | 'text' | 'config' | 'other';

/** The config formats read as key names only. */
export type ConfigFormat = 'json' | 'yaml' | 'toml' | 'ini' | 'env';

/** Files larger than this are not indexed (counted in `projectmap status`). */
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

/** More secret-shaped names: key stores, credential dotfiles, Terraform state and variables. */
const SECRET_FILE = /^(?:.*\.env|\.envrc|.*\.(?:pem|key|p12|pfx|jks|keystore|tfvars)|.*\.tfstate(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.htpasswd|\.pgpass|\.git-credentials|kubeconfig)$/i;

/** An env file meant to be committed: names only, read as config. */
const ENV_EXAMPLE = /^\.env(?:\..+)?\.(?:example|sample)$/i;

/** Extensionless files worth reading as text: build and process files. Any other extensionless name (or a directory) is not. */
const BUILD_FILE_NAMES = new Set(['makefile', 'gnumakefile', 'dockerfile', 'containerfile', 'procfile', 'jenkinsfile', 'vagrantfile', 'gemfile', 'rakefile', 'brewfile', 'justfile', 'codeowners']);

const LOCKFILE = /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum|.*\.lock)$/i;

/** Binary or not prose: never worth reading as text. */
const SKIP_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.tif', '.tiff', '.psd', '.svg',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar', '.jar', '.war', '.whl',
  '.mp3', '.mp4', '.wav', '.ogg', '.flac', '.mov', '.avi', '.webm', '.mkv',
  '.wasm', '.class', '.so', '.dll', '.dylib', '.exe', '.o', '.a', '.lib', '.obj', '.bin', '.dat', '.db', '.sqlite', '.pyc',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt',
  '.map',
  // Database, journal and editor swap files: binary or churned on every write.
  '.sqlite3', '.db-wal', '.db-shm', '.db-journal', '.sqlite-wal', '.sqlite-shm', '.swp', '.swo', '.log',
]);

/**
 * The only extensions read as plain text ('other'). Anything else that is not
 * prose, config or code is left out: a config format with no reader of its own
 * (\`.cnf\`, \`web.config\`, \`.hcl\`, \`.plist\`) must never take the text path.
 */
const OTHER_EXT = new Set(['.sql', '.csv', '.tsv', '.http', '.rest']);

/** A copy, backup or template of another file: read as the file it copies, or not at all. */
const COPY_SUFFIX = /(?:\.(?:example|sample|dist|orig|bak|old|backup|tpl|template|j2|jinja2?|default)|~)$/i;

/** The name a copy stands for: \`app.json.example\` → \`app.json\`; null when it is not a copy. */
function innerName(base: string): string | null {
  let inner = base;
  while (COPY_SUFFIX.test(inner)) inner = inner.replace(COPY_SUFFIX, '');
  return inner === base || inner === '' ? null : inner;
}

const CONFIG_BY_EXT: Record<string, ConfigFormat> = {
  '.json': 'json', '.jsonc': 'json', '.json5': 'json',
  '.yaml': 'yaml', '.yml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini', '.cfg': 'ini', '.conf': 'ini',
};

function stem(relPath: string): { base: string; ext: string; stem: string } {
  const base = path.posix.basename(relPath.replace(/\\/g, '/'));
  const ext = path.posix.extname(base).toLowerCase();
  return { base, ext, stem: (ext ? base.slice(0, -ext.length) : base).toLowerCase() };
}

/** The config format a path is read as, or null. */
export function configFormatOf(relPath: string): ConfigFormat | null {
  const { base, ext } = stem(relPath);
  if (ENV_EXAMPLE.test(base)) return 'env';
  const inner = innerName(base);
  if (inner !== null) return CONFIG_BY_EXT[path.posix.extname(inner).toLowerCase()] ?? null;
  return CONFIG_BY_EXT[ext] ?? null;
}

/**
 * How a project file is indexed, or null when it never is. Checked in order:
 * a secret-shaped name, a lockfile, a binary or non-prose extension, a
 * generated file's name; then YAML (config, though the code index has it too);
 * then any source file (the code index's); then prose, config, other.
 */
/** A secret-shaped name, or a copy of one (`server.pem.bak`); an `.env.example` is not one. Used by both indexes' consumers. */
export function isSecretPath(relPath: string): boolean {
  const { base } = stem(relPath);
  if (ENV_EXAMPLE.test(base)) return false;
  if (SECRET_NAME.test(base) || SECRET_FILE.test(base)) return true;
  const inner = innerName(base);
  return inner !== null && (SECRET_NAME.test(inner) || SECRET_FILE.test(inner));
}

export function classifyDocFile(relPath: string, overrides?: Record<string, Language>, rootDir?: string): DocKind | null {
  const posix = relPath.replace(/\\/g, '/');
  // The index's own folder and git's are never project files.
  if (/(?:^|\/)\.(?:projectmap|git)(?:\/|$)/.test(posix)) return null;
  const { base, ext, stem: s } = stem(relPath);
  const env = ENV_EXAMPLE.test(base);
  if (isSecretPath(relPath)) return null;
  if (LOCKFILE.test(base)) return null;
  if (SKIP_EXT.has(ext) || /\.min\.[a-z0-9]+$/i.test(base)) return null;
  if (isGeneratedFile(relPath.replace(/\\/g, '/'))) return null;
  if (env) return 'config';
  // A copy (`app.json.example`, `settings.yml.bak`) is its inner file: config
  // read as keys only when that is a config format, never read otherwise — a
  // config file must never take the plain-text path under another name.
  const inner = innerName(base);
  if (inner !== null) {
    return CONFIG_BY_EXT[path.posix.extname(inner).toLowerCase()] ? 'config' : null;
  }
  const format = CONFIG_BY_EXT[ext];
  if (format === 'yaml') return 'config';
  if (isSourceFile(relPath, overrides, rootDir)) return null;
  if (ext in KIND_BY_EXT) return KIND_BY_EXT[ext]!;
  if (KNOWN_NAMES.has(s) && (ext === '' || ext in KIND_BY_EXT)) return 'text';
  if (format) return 'config';
  // A dotfile (`.gitignore`, `.prettierrc`) or an extensionless name that is
  // not a known build file says nothing worth searching — and a path with no
  // extension is as likely a directory as a file.
  if (base.startsWith('.')) return null;
  if (ext === '') return BUILD_FILE_NAMES.has(base.toLowerCase()) ? 'other' : null;
  return OTHER_EXT.has(ext) ? 'other' : null;
}

export function isDocumentFile(relPath: string, overrides?: Record<string, Language>, rootDir?: string): boolean {
  return classifyDocFile(relPath, overrides, rootDir) !== null;
}

/** The kind an indexed path was read as (an accepted path's classification). */
export function docKindOf(relPath: string): DocKind {
  return classifyDocFile(relPath) ?? 'text';
}

/** Prose: markdown, reStructuredText, AsciiDoc, and plain-text docs (`.txt`, README, LICENSE …). */
export function isProseDocPath(relPath: string): boolean {
  const kind = docKindOf(relPath);
  return kind === 'markdown' || kind === 'rst' || kind === 'adoc' || kind === 'text';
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

/**
 * A file of mostly `key = value` / `KEY: value` / `"key":` / `export KEY=`
 * lines: config-shaped, so its lines may be secrets. Never quoted as text —
 * checked when a text file is indexed and again when one is opened to answer.
 */
export function looksKeyValue(text: string): boolean {
  let lines = 0;
  let pairs = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
    lines++;
    if (/^(?:export\s+)?(?:"[^"]*"|'[^']*'|[\w.$-]+)\s*[:=]/.test(line)) pairs++;
  }
  return lines > 0 && pairs * 2 >= lines;
}
