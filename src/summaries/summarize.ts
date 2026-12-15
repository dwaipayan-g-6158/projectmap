/**
 * One summarize run: a call per changed file, then per directory above it,
 * deepest first. Each summary is stored the moment it arrives, so an
 * interrupted run loses nothing it paid for. Never loaded by index, sync, the
 * watcher, the daemon or MCP.
 */
import * as path from 'path';
import type { SummaryStore, SummaryRow } from './summary-store';
import type { SummaryInput } from './select';
import { parentDir, dirSourceHash, childName as nameOf, dirHashOf, sha256Hex } from './fresh';

export { parentDir, dirSourceHash };

export interface SummaryClient {
  summarize(req: { system: string; user: string }): Promise<{ text: string | null; stopReason: string; inputTokens: number; outputTokens: number }>;
}
export interface SummarizeOptions { model: string; dryRun: boolean; force: boolean; concurrency: number }
export interface SummarizeReport {
  planned: { files: number; dirs: number; estInputTokens: number; estOutputTokens: number };
  written: number;
  unchanged: number;
  failed: Array<{ target: string; stopReason: string }>;
  inputTokens: number;
  outputTokens: number;
}

export const SUMMARY_SYSTEM_PROMPT =
  'You describe one part of a software project for a developer who is new to it. ' +
  'In at most two short sentences, under 300 characters in all, say what the given file or directory is for and why it exists in the project. ' +
  'Use only the text you are given; if it does not say, describe only what it shows. ' +
  'Write plain prose: no markdown, no lists, no headings, no code.';

/** Last line of a directory's request: with dozens of entries a model otherwise describes the first. */
const DIRECTORY_INSTRUCTION = 'Describe the directory as a whole. Do not describe any single entry on its own.';

const KIND_LABEL: Record<SummaryInput['sourceKind'], string> = {
  code: 'code', prose: 'prose', config: 'config (key names only)',
  outline: 'code, too large to send: an outline of its symbols',
};

const EST_OUTPUT_PER_ITEM = 150;
const EST_PROMPT_OVERHEAD = 100;
const EST_PER_CHILD = 100;
const MAX_SUMMARY_CHARS = 400;

const depth = (d: string) => (d === '.' ? 0 : d.split('/').length);

/** Untrusted model output as one plain line, capped. */
export function sanitizeSummary(text: string): string {
  let s = text
    .replace(/```[\w-]*/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '')
    .replace(/[#>]/g, ' ')
    .replace(/(^|\s)_+([^_\s][^_]*?)_+(?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/(^|\n)\s*(?:[-+]|\d+[.)])\s+/g, '$1')
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim();
  if (s.length > MAX_SUMMARY_CHARS) {
    const cut = s.slice(0, MAX_SUMMARY_CHARS - 1);
    const space = cut.lastIndexOf(' ');
    s = (space > MAX_SUMMARY_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd() + '…';
  }
  return s;
}

/** Every directory a set of files sits in, the root included, deepest first. */
function directoriesOf(paths: string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    for (let d = parentDir(p); ; d = parentDir(d)) {
      out.add(d);
      if (d === '.') break;
    }
  }
  return [...out].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
}

/** The children (files, then directories) whose rows a directory is built from. */
function childRows(dir: string, store: SummaryStore, files: Set<string>, dirs: Set<string>): SummaryRow[] {
  return store.all().filter((r) => r.target !== '.' && parentDir(r.target) === dir && (r.kind === 'file' ? files.has(r.target) : dirs.has(r.target)));
}

export interface LineEndingReconcile {
  /** Files whose stored summary was (or, without `write`, would be) re-stamped. */
  files: string[];
  /** Directories re-stamped for them, deepest first. */
  dirs: string[];
}

/**
 * A line-ending flip (CRLF <-> LF) changes a file's hash and not what it says.
 * A stored file summary whose text matches the file once its line endings are
 * made all LF or all CRLF takes the index's new hash instead of being written
 * again. Only when the index and the disk agree (`sourceHash` is the hash of
 * `text`), and only for text that is the file's own: code and prose, never the
 * keys of a config file or the outline of a large one. Sends nothing.
 */
export function reconcileLineEndings(inputs: SummaryInput[], store: SummaryStore, opts: { write: boolean }): LineEndingReconcile {
  const key = (r: SummaryRow) => r.kind + '\0' + r.target;
  const files: string[] = [];
  const dirs: string[] = [];
  const changed: SummaryRow[] = [];
  const newHash = new Map<string, string>();
  for (const i of inputs) {
    if (i.sourceKind !== 'code' && i.sourceKind !== 'prose') continue;
    const stored = store.get(i.path, 'file');
    if (!stored || stored.sourceHash === i.sourceHash || sha256Hex(i.text) !== i.sourceHash) continue;
    const sameText = sha256Hex(i.text.replace(/\r\n/g, '\n')) === stored.sourceHash
      || sha256Hex(i.text.replace(/\r?\n/g, '\r\n')) === stored.sourceHash;
    if (!sameText) continue;
    files.push(i.path);
    changed.push(stored);
    newHash.set(key(stored), i.sourceHash);
  }

  // A directory that was fresh against its children's rows as stored follows their new hashes.
  // If a child also really changed, the run still plans and rewrites the directory, so this stamp
  // is overwritten; one that was already stale is left to the run.
  if (files.length > 0) {
    const fileSet = new Set(inputs.map((i) => i.path));
    const dirList = directoriesOf([...fileSet]);
    const dirSet = new Set(dirList);
    for (const d of dirList) {
      const row = store.get(d, 'dir');
      if (!row) continue;
      const kids = childRows(d, store, fileSet, dirSet);
      const hashWith = (hashOf: (r: SummaryRow) => string) => dirSourceHash(kids.map((r) => ({ name: nameOf(r), hash: hashOf(r) })));
      const was = hashWith((r) => r.sourceHash);
      const now = hashWith((r) => newHash.get(key(r)) ?? r.sourceHash);
      if (row.sourceHash !== was || now === was) continue;
      dirs.push(d);
      changed.push(row);
      newHash.set(key(row), now);
    }
  }
  // One commit: an interrupted re-stamp that kept the files but lost the directories would send every directory to the model.
  if (opts.write) store.transaction(() => { for (const r of changed) store.put({ ...r, sourceHash: newHash.get(key(r))! }); });
  return { files, dirs };
}

export async function runSummaries(
  inputs: SummaryInput[], skippedNames: string[], store: SummaryStore, client: SummaryClient | null, opts: SummarizeOptions,
): Promise<SummarizeReport> {
  const report: SummarizeReport = { planned: { files: 0, dirs: 0, estInputTokens: 0, estOutputTokens: 0 }, written: 0, unchanged: 0, failed: [], inputTokens: 0, outputTokens: 0 };
  const fileSet = new Set(inputs.map((i) => i.path));
  const dirList = directoriesOf([...fileSet]);
  const dirSet = new Set(dirList);

  const plannedFiles = inputs.filter((i) => opts.force || store.get(i.path, 'file')?.sourceHash !== i.sourceHash);
  report.unchanged += inputs.length - plannedFiles.length;
  report.planned.files = plannedFiles.length;
  for (const f of plannedFiles) report.planned.estInputTokens += f.estTokens + EST_PROMPT_OVERHEAD;

  // Directories are planned as the run decides them, deepest first: a child that
  // will be written changes its directory; otherwise the directory's stored hash
  // is compared with its children's rows as they stand (a file gone, or no
  // longer sent, changes it too).
  const plannedPaths = new Set(plannedFiles.map((f) => f.path));
  const willWrite = new Set<string>();
  for (const d of dirList) {
    const fileKids = [...fileSet].filter((p) => parentDir(p) === d);
    const dirKids = dirList.filter((x) => x !== '.' && x !== d && parentDir(x) === d);
    let planned = opts.force || fileKids.some((p) => plannedPaths.has(p)) || dirKids.some((x) => willWrite.has(x));
    if (!planned) {
      const rows = [...fileKids.map((p) => store.get(p, 'file')), ...dirKids.map((x) => store.get(x, 'dir'))].filter((r): r is SummaryRow => r !== null);
      if (rows.length === 0) continue;
      planned = store.get(d, 'dir')?.sourceHash !== dirHashOf(rows);
    }
    if (!planned) continue;
    willWrite.add(d);
    report.planned.dirs++;
    report.planned.estInputTokens += EST_PROMPT_OVERHEAD + EST_PER_CHILD * (fileKids.length + dirKids.length);
  }
  report.planned.estOutputTokens = EST_OUTPUT_PER_ITEM * (report.planned.files + report.planned.dirs);
  if (opts.dryRun || !client) return report;

  const ask = async (target: string, kind: SummaryRow['kind'], sourceHash: string, user: string) => {
    const res = await client.summarize({ system: SUMMARY_SYSTEM_PROMPT, user });
    report.inputTokens += res.inputTokens;
    report.outputTokens += res.outputTokens;
    const text = res.stopReason === 'end_turn' && res.text ? sanitizeSummary(res.text) : '';
    if (!text) { report.failed.push({ target, stopReason: res.stopReason }); return; }
    store.put({ target, kind, text, sourceHash, model: opts.model, createdAt: Date.now() });
    report.written++;
  };

  await pool(plannedFiles, opts.concurrency, (f) =>
    ask(f.path, 'file', f.sourceHash, `Path: ${f.path}\nKind: ${KIND_LABEL[f.sourceKind]}\n\n${f.text}`));

  // Deepest first, one level at a time: a directory is built from its children's summaries.
  for (let level = dirList.length ? depth(dirList[0]!) : -1; level >= 0; level--) {
    const todo: Array<{ d: string; hash: string; user: string }> = [];
    for (const d of dirList.filter((x) => depth(x) === level)) {
      const kids = childRows(d, store, fileSet, dirSet);
      if (!kids.length) continue;
      const hash = dirHashOf(kids);
      if (!opts.force && store.get(d, 'dir')?.sourceHash === hash) { report.unchanged++; continue; }
      const skippedHere = skippedNames.filter((p) => parentDir(p) === d).map((p) => path.posix.basename(p));
      const user = [
        `Directory: ${d}`,
        ...kids.map((r) => `- ${nameOf(r)}: ${r.text}`),
        ...(skippedHere.length ? [`Also here, not summarized: ${skippedHere.join(', ')}`] : []),
        DIRECTORY_INSTRUCTION,
      ].join('\n');
      todo.push({ d, hash, user });
    }
    await pool(todo, opts.concurrency, (t) => ask(t.d, 'dir', t.hash, t.user));
  }

  store.deleteExcept('file', fileSet);
  store.deleteExcept('dir', dirSet);
  return report;
}

/** Run `work` over `items`, `n` at a time; the first error stops new work and is rethrown once the rest settle. */
async function pool<T>(items: T[], n: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: unknown = null;
  const worker = async () => {
    while (failure === null && next < items.length) {
      const item = items[next++]!;
      try { await work(item); } catch (err) { failure ??= err; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  if (failure !== null) throw failure;
}
