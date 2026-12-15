/**
 * Which stored summaries still describe the project as it is. Light: explore
 * reads through it, and it never calls the model.
 */
import { createHash } from 'crypto';
import * as path from 'path';
import type { SummaryRow, SummaryStore } from './summary-store';

export const SUMMARY_LABEL = 'Summary (AI-generated, may be wrong):';

/** The sha256 of a text, in hex: the index's content hash, without loading the engine. */
export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The directory a path sits in; '.' is the project root. */
export function parentDir(p: string): string {
  const d = path.posix.dirname(p);
  return d === '' ? '.' : d;
}

/** A directory's hash: a sha1 of its children's sorted `name:hash` lines. */
export function dirSourceHash(children: Array<{ name: string; hash: string }>): string {
  const lines = children.map((c) => c.name + ':' + c.hash).sort();
  return createHash('sha1').update(lines.join('\n')).digest('hex');
}

/** How a child row is named in its directory's hash and prompt. */
export const childName = (r: SummaryRow) => path.posix.basename(r.target) + (r.kind === 'dir' ? '/' : '');

/** The hash a directory's summary must carry, from the rows of its children. */
export const dirHashOf = (children: SummaryRow[]) => dirSourceHash(children.map((r) => ({ name: childName(r), hash: r.sourceHash })));

export interface SummaryView {
  /** A file's summary when it was written from this content hash. */
  file(filePath: string, contentHash: string): string | null;
  /** A directory's summary when it was written from its children as they are now, and each child file is current. */
  dir(dirPath: string): string | null;
}

/** `currentHash` is a file's indexed content hash, or null when no index holds it. */
export function summaryView(store: SummaryStore, currentHash: (filePath: string) => string | null): SummaryView {
  const rows = store.all();
  const children = new Map<string, SummaryRow[]>();
  const dirs = new Map<string, SummaryRow>();
  const files = new Map<string, SummaryRow>();
  for (const r of rows) {
    (r.kind === 'dir' ? dirs : files).set(r.target, r);
    if (r.target === '.') continue;
    const parent = parentDir(r.target);
    children.set(parent, [...(children.get(parent) ?? []), r]);
  }
  const fileFresh = (r: SummaryRow) => currentHash(r.target) === r.sourceHash;
  const dirFresh = (d: string, seen: number): boolean => {
    const row = dirs.get(d);
    const kids = children.get(d) ?? [];
    if (!row || kids.length === 0 || seen > 64 || dirHashOf(kids) !== row.sourceHash) return false;
    return kids.every((k) => (k.kind === 'file' ? fileFresh(k) : dirFresh(k.target, seen + 1)));
  };
  return {
    file(filePath, contentHash) {
      const r = files.get(filePath);
      return r && r.sourceHash === contentHash ? r.text : null;
    },
    dir(dirPath) {
      const d = dirPath.replace(/\/+$/, '') || '.';
      return dirFresh(d, 0) ? dirs.get(d)!.text : null;
    },
  };
}
