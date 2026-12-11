/**
 * What `projectmap summarize` may send to the model, decided in one place and
 * failing closed: a file is sent only when every rule here lets it through.
 */
import type ProjectMap from '../index';
import type { DocStore } from '../docs/doc-store';
import { isSecretPath } from '../docs/doc-files';
import { isGeneratedFile } from '../extraction/generated-detection';
import { readContainedText } from '../mcp/explore-structure';
import ignore from 'ignore';
import type { Node } from '../types';

export interface SummaryInput { path: string; sourceKind: 'code' | 'prose' | 'config' | 'outline'; sourceHash: string; text: string; estTokens: number }
export interface SkippedFile { path: string; reason: 'secret-name' | 'secret-content' | 'too-large' | 'not-sent-kind' | 'generated' | 'unreadable' | 'excluded' }

/** Over this, a file is skipped, not cut: every prompt stays in the lower price tier. */
export const MAX_SEND_BYTES = 200_000;

/** An over-large code file is sent as its symbols from the index, at most this many characters of them. */
export const MAX_OUTLINE_CHARS = 40_000;
const OUTLINE_KINDS = new Set<Node['kind']>([
  'module', 'namespace', 'class', 'struct', 'interface', 'trait', 'protocol', 'enum', 'union',
  'type_alias', 'function', 'method', 'constant', 'component', 'route',
]);
const oneLine = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

/** One line per declared symbol, in file order: kind, name, signature, the first line of its doc. */
export function outlineOf(nodes: Node[]): string {
  const symbols = nodes.filter((n) => OUTLINE_KINDS.has(n.kind)).sort((a, b) => a.startLine - b.startLine);
  const lines: string[] = [];
  let used = 0;
  for (const n of symbols) {
    const name = n.qualifiedName.split('::').pop() || n.name;
    const doc = n.docstring?.split('\n').find((l) => l.trim());
    const line = [n.kind, name, n.signature ? oneLine(n.signature, 200) : '', doc ? '— ' + oneLine(doc, 160) : ''].filter(Boolean).join(' ');
    if (used + line.length + 1 > MAX_OUTLINE_CHARS) {
      lines.push(`… and ${symbols.length - lines.length} more symbols`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

/** Languages the code index holds that are config or markup, left to the doc index. */
const NOT_CODE = new Set(['yaml', 'twig', 'properties', 'xml', 'unknown']);

const SECRET_TEXT: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/,
  /\bghp_[A-Za-z0-9]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /(?:password|passwd|secret|token|api[_-]?key)\w*["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i,
  // Unquoted (`export DB_PASSWORD=…`, `ENV API_KEY=…`): a bare value, not a call or a lookup.
  /(?:password|passwd|secret|token|api[_-]?key)\w*\s*[:=]\s*[A-Za-z0-9_\-+/=]{12,}(?=\s|$|[;,])/im,
  // A Terraform variable named like a secret, with a default.
  /variable\s+"[^"]*(?:password|passwd|secret|token|api[_-]?key)[^"]*"\s*\{[^}]*\bdefault\s*=\s*"[^"]{8,}"/i,
  // Credentials in a URL, and a JWT.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{3,}@/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

export function looksSecret(text: string): boolean {
  return SECRET_TEXT.some((re) => re.test(text));
}

const estimate = (text: string) => Math.ceil(text.length / 4);

export function selectSummaryInputs(
  cg: ProjectMap, docs: DocStore | null, root: string, opts: { exclude?: string[] } = {},
): { inputs: SummaryInput[]; skipped: SkippedFile[] } {
  const inputs: SummaryInput[] = [];
  const skipped: SkippedFile[] = [];
  const seen = new Set<string>();
  const excluder = opts.exclude?.length ? ignore().add(opts.exclude) : null;
  const excluded = (p: string) => {
    if (!excluder?.ignores(p)) return false;
    skipped.push({ path: p, reason: 'excluded' });
    return true;
  };
  const accept = (path: string, sourceKind: SummaryInput['sourceKind'], sourceHash: string, text: string): void => {
    if (looksSecret(text)) skipped.push({ path, reason: 'secret-content' });
    else inputs.push({ path, sourceKind, sourceHash, text, estTokens: estimate(text) });
  };

  const readChecked = (path: string, size: number, sourceKind: 'code' | 'prose', sourceHash: string): void => {
    if (size > MAX_SEND_BYTES) {
      // Code too large to send goes as its outline from the index; the file is not opened.
      const outline = sourceKind === 'code' ? outlineOf(cg.getNodesInFile(path)) : '';
      if (outline) accept(path, 'outline', sourceHash, outline);
      else skipped.push({ path, reason: 'too-large' });
      return;
    }
    const text = readContainedText(root, path, MAX_SEND_BYTES);
    if (text === null) skipped.push({ path, reason: 'unreadable' });
    else accept(path, sourceKind, sourceHash, text);
  };

  for (const f of cg.getFiles()) {
    if (NOT_CODE.has(f.language)) continue;
    seen.add(f.path);
    if (excluded(f.path)) continue;
    if (isSecretPath(f.path)) { skipped.push({ path: f.path, reason: 'secret-name' }); continue; }
    if (f.generated ?? isGeneratedFile(f.path)) { skipped.push({ path: f.path, reason: 'generated' }); continue; }
    readChecked(f.path, f.size, 'code', f.contentHash);
  }

  for (const d of docs?.listFiles() ?? []) {
    if (seen.has(d.path)) continue;
    seen.add(d.path);
    if (excluded(d.path)) continue;
    if (isSecretPath(d.path)) { skipped.push({ path: d.path, reason: 'secret-name' }); continue; }
    if (d.kind === 'config') {
      // Keys only, from the index: the file itself is never opened.
      const keys = docs!.sectionsOf(d.path).flatMap((s) => [s.headingPath, ...docs!.mentionsOf(s.id)]);
      const text = [...new Set(keys.filter(Boolean))].join('\n');
      inputs.push({ path: d.path, sourceKind: 'config', sourceHash: d.contentHash, text, estTokens: estimate(text) });
    } else if (d.kind === 'other') {
      skipped.push({ path: d.path, reason: 'not-sent-kind' });
    } else {
      readChecked(d.path, d.size, 'prose', d.contentHash);
    }
  }

  inputs.sort((a, b) => a.path.localeCompare(b.path));
  skipped.sort((a, b) => a.path.localeCompare(b.path));
  return { inputs, skipped };
}
