/**
 * What `codegraph summarize` may send to the model, decided in one place and
 * failing closed: a file is sent only when every rule here lets it through.
 */
import type CodeGraph from '../index';
import type { DocStore } from '../docs/doc-store';
import { isSecretPath } from '../docs/doc-files';
import { isGeneratedFile } from '../extraction/generated-detection';
import { readContainedText } from '../mcp/explore-structure';

export interface SummaryInput { path: string; sourceKind: 'code' | 'prose' | 'config'; sourceHash: string; text: string; estTokens: number }
export interface SkippedFile { path: string; reason: 'secret-name' | 'secret-content' | 'too-large' | 'not-sent-kind' | 'generated' | 'unreadable' }

/** Over this, a file is skipped, not cut: every prompt stays in the lower price tier. */
export const MAX_SEND_BYTES = 200_000;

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

export function selectSummaryInputs(cg: CodeGraph, docs: DocStore | null, root: string): { inputs: SummaryInput[]; skipped: SkippedFile[] } {
  const inputs: SummaryInput[] = [];
  const skipped: SkippedFile[] = [];
  const seen = new Set<string>();

  const readChecked = (path: string, size: number, sourceKind: 'code' | 'prose', sourceHash: string): void => {
    const text = size > MAX_SEND_BYTES ? null : readContainedText(root, path, MAX_SEND_BYTES);
    if (size > MAX_SEND_BYTES) skipped.push({ path, reason: 'too-large' });
    else if (text === null) skipped.push({ path, reason: 'unreadable' });
    else if (looksSecret(text)) skipped.push({ path, reason: 'secret-content' });
    else inputs.push({ path, sourceKind, sourceHash, text, estTokens: estimate(text) });
  };

  for (const f of cg.getFiles()) {
    if (NOT_CODE.has(f.language)) continue;
    seen.add(f.path);
    if (isSecretPath(f.path)) { skipped.push({ path: f.path, reason: 'secret-name' }); continue; }
    if (f.generated ?? isGeneratedFile(f.path)) { skipped.push({ path: f.path, reason: 'generated' }); continue; }
    readChecked(f.path, f.size, 'code', f.contentHash);
  }

  for (const d of docs?.listFiles() ?? []) {
    if (seen.has(d.path)) continue;
    seen.add(d.path);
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
