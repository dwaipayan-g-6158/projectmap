/**
 * The summarize run, against a recording fake client: what it calls, what it
 * stores, and that it never pays twice for the same text.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { SummaryStore } from '../src/summaries/summary-store';
import { runSummaries, sanitizeSummary, dirSourceHash, SUMMARY_SYSTEM_PROMPT, type SummaryClient, type SummarizeOptions } from '../src/summaries/summarize';
import type { SummaryInput } from '../src/summaries/select';

const dirs: string[] = [];
const open: SummaryStore[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function store(): SummaryStore {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summarize-run-'));
  dirs.push(d);
  fs.mkdirSync(path.join(d, '.projectmap'));
  const s = SummaryStore.open(d, { readOnly: false })!;
  open.push(s);
  return s;
}

function input(p: string, hash = 'h1'): SummaryInput {
  const text = 'text of ' + p;
  return { path: p, sourceKind: 'code', sourceHash: hash, text, estTokens: Math.ceil(text.length / 4) };
}
const INPUTS = () => [input('src/a.ts'), input('src/lib/b.ts'), input('README.md')];

function fake(opts: { stop?: (user: string) => string; throwAfter?: number } = {}) {
  const calls: string[] = [];
  const client: SummaryClient = {
    async summarize({ user }) {
      if (opts.throwAfter !== undefined && calls.length >= opts.throwAfter) throw new Error('network down');
      calls.push(user);
      const stopReason = opts.stop?.(user) ?? 'end_turn';
      return { text: stopReason === 'end_turn' ? 'It does things. **Really**.' : null, stopReason, inputTokens: 10, outputTokens: 5 };
    },
  };
  return { client, calls };
}
const OPTS: SummarizeOptions = { model: 'claude-haiku-5-5', dryRun: false, force: false, concurrency: 1 };

describe('runSummaries', () => {
  it('asks for summaries short enough to fit the stored cap whole', () => {
    expect(SUMMARY_SYSTEM_PROMPT).toMatch(/at most two short sentences/);
    expect(SUMMARY_SYSTEM_PROMPT).toMatch(/under 300 characters/);
  });

  it('asks for a directory as a whole, so a big folder is not described by its first entry', async () => {
    const s = store();
    const { client, calls } = fake();
    await runSummaries(INPUTS(), [], s, client, OPTS);
    const dirPrompts = calls.filter((u) => u.startsWith('Directory: '));
    expect(dirPrompts.length).toBeGreaterThan(0);
    for (const u of dirPrompts) expect(u).toMatch(/Describe the directory as a whole/);
    for (const u of calls.filter((c) => c.startsWith('Path: '))) expect(u).not.toMatch(/as a whole/);
  });

  it('tells the model an outline is an outline', async () => {
    const s = store();
    const { client, calls } = fake();
    await runSummaries([{ ...input('src/big.ts'), sourceKind: 'outline' }], [], s, client, OPTS);
    expect(calls[0]).toContain('Kind: code, too large to send: an outline of its symbols');
  });

  it('a dry run makes no calls and reports estimates', async () => {
    const s = store();
    const { client, calls } = fake();
    const r = await runSummaries(INPUTS(), [], s, client, { ...OPTS, dryRun: true });
    expect(calls).toHaveLength(0);
    expect(r.planned.files).toBe(3);
    expect(r.planned.dirs).toBe(3); // src/lib, src, the project root
    expect(r.planned.estInputTokens).toBeGreaterThan(0);
    expect(r.planned.estOutputTokens).toBe(150 * 6);
    expect(s.all()).toHaveLength(0);
  });

  it('a first run calls once per file and directory; a second makes no calls', async () => {
    const s = store();
    const first = fake();
    const r = await runSummaries(INPUTS(), ['src/seed.sql'], s, first.client, OPTS);
    expect(first.calls).toHaveLength(6);
    expect(r.written).toBe(6);
    expect(s.get('src/a.ts', 'file')?.text).toBe('It does things. Really.');
    expect(s.get('src/lib', 'dir')).not.toBeNull();
    expect(s.get('.', 'dir')).not.toBeNull();
    const srcPrompt = first.calls.find((u) => u.startsWith('Directory: src\n'))!;
    expect(srcPrompt).toContain('seed.sql');
    expect(srcPrompt).not.toContain('text of src/a.ts');
    const again = fake();
    const r2 = await runSummaries(INPUTS(), ['src/seed.sql'], s, again.client, OPTS);
    expect(again.calls).toHaveLength(0);
    expect(r2.unchanged).toBe(6);
  });

  it('a changed file is summarized again, with the directories above it', async () => {
    const s = store();
    await runSummaries(INPUTS(), [], s, fake().client, OPTS);
    const next = fake();
    const changed = [input('src/a.ts'), input('src/lib/b.ts', 'h2'), input('README.md')];
    await runSummaries(changed, [], s, next.client, OPTS);
    expect(next.calls.map((u) => u.split('\n')[0])).toEqual(['Path: src/lib/b.ts', 'Directory: src/lib', 'Directory: src', 'Directory: .']);
  });

  it('stores nothing for a refusal or a cut-off answer, and reports it', async () => {
    const s = store();
    const { client } = fake({ stop: (u) => (u.includes('src/a.ts') ? 'refusal' : u.includes('README') ? 'max_tokens' : 'end_turn') });
    const r = await runSummaries(INPUTS(), [], s, client, OPTS);
    expect(s.get('src/a.ts', 'file')).toBeNull();
    expect(s.get('README.md', 'file')).toBeNull();
    expect(r.failed).toEqual(expect.arrayContaining([{ target: 'src/a.ts', stopReason: 'refusal' }, { target: 'README.md', stopReason: 'max_tokens' }]));
  });

  it('keeps what an interrupted run wrote, and a re-run calls only for the rest', async () => {
    const s = store();
    await expect(runSummaries(INPUTS(), [], s, fake({ throwAfter: 2 }).client, OPTS)).rejects.toThrow('network down');
    expect(s.all('file')).toHaveLength(2);
    const rest = fake();
    await runSummaries(INPUTS(), [], s, rest.client, OPTS);
    expect(rest.calls).toHaveLength(4);
  });

  it('plans the directories a removed file changes, and the run makes exactly those calls', async () => {
    const s = store();
    await runSummaries(INPUTS(), [], s, fake().client, OPTS);
    const fewer = [input('src/a.ts'), input('README.md')];
    const plan = await runSummaries(fewer, [], s, null, { ...OPTS, dryRun: true });
    expect(plan.planned).toMatchObject({ files: 0, dirs: 2 });
    const next = fake();
    const r = await runSummaries(fewer, [], s, next.client, OPTS);
    expect(next.calls.map((u) => u.split('\n')[0])).toEqual(['Directory: src', 'Directory: .']);
    expect(r.written).toBe(2);
    const idle = await runSummaries(fewer, [], s, null, { ...OPTS, dryRun: true });
    expect(idle.planned).toMatchObject({ files: 0, dirs: 0 });
  });

  it('forgets summaries of files that are gone', async () => {
    const s = store();
    await runSummaries(INPUTS(), [], s, fake().client, OPTS);
    await runSummaries([input('src/a.ts')], [], s, fake().client, OPTS);
    expect(s.all('file').map((r) => r.target)).toEqual(['src/a.ts']);
    expect(s.get('src/lib', 'dir')).toBeNull();
  });
});

describe('sanitizeSummary', () => {
  it('makes model output one plain capped line', () => {
    const out = sanitizeSummary('# Title\n\n`code` **bold** _x_ > quote\n- item ' + 'word '.repeat(120));
    expect(out.length).toBeLessThanOrEqual(400);
    expect(out).not.toMatch(/[`#*\n]/);
    expect(out.startsWith('Title code bold')).toBe(true);
  });
});

describe('dirSourceHash', () => {
  it('ignores child order and changes with any child', () => {
    const a = dirSourceHash([{ name: 'x', hash: '1' }, { name: 'y', hash: '2' }]);
    expect(dirSourceHash([{ name: 'y', hash: '2' }, { name: 'x', hash: '1' }])).toBe(a);
    expect(dirSourceHash([{ name: 'x', hash: '1' }, { name: 'y', hash: '3' }])).not.toBe(a);
  });
});
