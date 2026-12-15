/**
 * `projectmap summarize`: off unless turned on, dry run first, asked before it spends.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import ProjectMap from '../src/index';
import { summarizeCommand } from '../src/summaries/command';
import type { SummaryClient } from '../src/summaries/summarize';
import { SummaryStore } from '../src/summaries/summary-store';

let dir: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summarize-cmd-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'export function a() { return 1; }\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\nA demo project.\n');
  const cg = ProjectMap.initSync(dir);
  await cg.indexAll();
  cg.close();
}, 120_000);
afterAll(() => { if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); });

function deps(over: { env?: NodeJS.ProcessEnv; isTTY?: boolean; confirm?: boolean } = {}) {
  const lines: string[] = [];
  let made = 0;
  let calls = 0;
  let madeWith: unknown[] = [];
  const client: SummaryClient = { async summarize() { calls++; return { text: 'A part.', stopReason: 'end_turn', inputTokens: 3, outputTokens: 2 }; } };
  return {
    lines, made: () => made, calls: () => calls, madeWith: () => madeWith,
    deps: {
      env: over.env ?? { PROJECTMAP_SUMMARIES: '1' },
      isTTY: over.isTTY ?? false,
      confirm: async () => over.confirm ?? true,
      makeClient: async (...args: unknown[]) => { made++; madeWith = args; return client; },
      print: (l: string) => { lines.push(l); },
    },
  };
}

describe('summarizeCommand', () => {
  it('does nothing until PROJECTMAP_SUMMARIES=1, and says how to turn it on', async () => {
    const d = deps({ env: {} });
    expect(await summarizeCommand(dir, { yes: true }, d.deps)).toBeNull();
    expect(d.made()).toBe(0);
    expect(d.lines.join('\n')).toContain('PROJECTMAP_SUMMARIES=1');
    expect(d.lines.join('\n')).toContain('ant auth login');
    expect(d.lines.join('\n')).toContain('--via claude-code');
  });

  it('through Claude Code: no dollar figure, says it uses the Claude plan, defaults to haiku', async () => {
    const d = deps({ env: {} });
    await summarizeCommand(dir, { dryRun: true, via: 'claude-code' }, d.deps);
    const out = d.lines.join('\n');
    expect(out).toContain('Model: haiku');
    expect(out).toMatch(/Claude plan/);
    expect(out).not.toContain('$');
  });

  it('refuses a route it does not know', async () => {
    const d = deps();
    expect(await summarizeCommand(dir, { yes: true, via: 'bogus' }, d.deps)).toBeNull();
    expect(d.made()).toBe(0);
    expect(d.lines.join('\n')).toMatch(/api.*claude-code/);
  });

  it('a dry run prints the plan and the estimated cost, and calls nothing', async () => {
    const d = deps({ env: {} });
    const r = await summarizeCommand(dir, { dryRun: true }, d.deps);
    expect(d.made()).toBe(0);
    expect(r?.planned.files).toBe(2);
    const out = d.lines.join('\n');
    expect(out).toMatch(/est\./);
    expect(out).toContain('$');
  });

  it('does not quote Haiku prices for another model', async () => {
    const d = deps({ env: {} });
    await summarizeCommand(dir, { dryRun: true, model: 'claude-opus-5-5' }, d.deps);
    const out = d.lines.join('\n');
    expect(out).not.toContain('$');
    expect(out).toMatch(/cost .*unknown/i);
  });

  it('refuses without --yes when it cannot ask', async () => {
    const d = deps({ isTTY: false });
    expect(await summarizeCommand(dir, {}, d.deps)).toBeNull();
    expect(d.made()).toBe(0);
    expect(d.lines.join('\n')).toContain('--yes');
  });

  it('makes no calls when the user says no', async () => {
    const d = deps({ isTTY: true, confirm: false });
    expect(await summarizeCommand(dir, {}, d.deps)).toBeNull();
    expect(d.made()).toBe(0);
  });

  it('runs with --yes and reports what it wrote', async () => {
    const d = deps();
    const r = await summarizeCommand(dir, { yes: true }, d.deps);
    expect(d.made()).toBe(1);
    expect(r?.written).toBe(d.calls());
    expect(r?.written).toBeGreaterThan(2);
    expect(d.lines.join('\n')).toMatch(/written/i);
  });

  it('hands the chosen route and model to the client', async () => {
    const d = deps();
    await summarizeCommand(dir, { yes: true, force: true, via: 'claude-code' }, d.deps);
    expect(d.madeWith()).toEqual(['haiku', 'claude-code']);
  });

  it('counts what projectmap.json excludes without listing each file', async () => {
    const p = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summarize-excl-'));
    try {
      fs.mkdirSync(path.join(p, 'fixtures'));
      fs.writeFileSync(path.join(p, 'fixtures', 'f.ts'), 'export function f() { return 1; }\n');
      fs.writeFileSync(path.join(p, 'main.ts'), 'export function main() { return 2; }\n');
      fs.writeFileSync(path.join(p, 'projectmap.json'), JSON.stringify({ summaries: { exclude: ['fixtures/'] } }));
      const cg = ProjectMap.initSync(p);
      await cg.indexAll();
      cg.close();
      const d = deps({ env: {} });
      const r = await summarizeCommand(p, { dryRun: true }, d.deps);
      expect(r?.planned.files).toBe(2); // main.ts and projectmap.json (its key names)
      const out = d.lines.join('\n');
      expect(out).toContain('1 excluded');
      expect(out).toContain('summaries.exclude');
      expect(out).not.toContain('skipped fixtures/f.ts');
    } finally { fs.rmSync(p, { recursive: true, force: true }); }
  }, 120_000);

  it('says so for a project that is not indexed', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summarize-bare-'));
    try {
      const d = deps();
      expect(await summarizeCommand(bare, { yes: true }, d.deps)).toBeNull();
      expect(d.lines.join('\n')).toContain('projectmap init');
    } finally { fs.rmSync(bare, { recursive: true, force: true }); }
  });
});


describe('summarizeCommand after a line-ending flip', () => {
  let proj: string;
  const FILES: Record<string, string> = { 'src/a.ts': 'export function a() { return 1; }\n', 'README.md': '# Demo\nA demo project.\n' };
  const writeAll = (crlf: boolean) => {
    for (const [p, t] of Object.entries(FILES)) fs.writeFileSync(path.join(proj, p), crlf ? t.replace(/\n/g, '\r\n') : t);
  };
  /** Rewrite every file's line endings, then sync the index, as a checkout would leave it. */
  async function flip(crlf: boolean) {
    writeAll(crlf);
    const cg = ProjectMap.openSync(proj);
    try { await cg.sync(); } finally { cg.close(); }
  }
  const rows = () => {
    const s = SummaryStore.open(proj, { readOnly: true })!;
    try { return s.all(); } finally { s.close(); }
  };
  const RESTAMPED = 'Re-stamped 2 file(s) and 2 directory(ies), no model call: the files changed only in line endings. A directory with another change is still summarized below.';

  beforeAll(async () => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-summarize-flip-'));
    fs.mkdirSync(path.join(proj, 'src'));
    writeAll(false);
    const cg = ProjectMap.initSync(proj);
    await cg.indexAll();
    cg.close();
    const d = deps();
    await summarizeCommand(proj, { yes: true }, d.deps);
    expect(d.calls()).toBe(4); // a.ts, README.md, src, .
  }, 120_000);
  afterAll(() => { if (proj && fs.existsSync(proj)) fs.rmSync(proj, { recursive: true, force: true }); });

  // These four run in order: each starts from the rows the one before it left, so run the whole describe, not one test with -t.
  it('a flip is re-stamped with no model call', async () => {
    await flip(true);
    const d = deps();
    await summarizeCommand(proj, { yes: true }, d.deps);
    expect(d.calls()).toBe(0);
    expect(d.made()).toBe(0);
    const out = d.lines.join('\n');
    expect(out).toContain(RESTAMPED);
    expect(out).toContain('Nothing to summarize: every summary is up to date.');
  });

  it('a second run has nothing to re-stamp', async () => {
    const d = deps();
    await summarizeCommand(proj, { yes: true }, d.deps);
    expect(d.lines.join('\n')).not.toContain('Re-stamped');
    expect(d.calls()).toBe(0);
  });

  it('--dry-run says what a real run would re-stamp, and writes nothing', async () => {
    await flip(false);
    const before = rows();
    const d = deps({ env: {} });
    await summarizeCommand(proj, { dryRun: true }, d.deps);
    expect(d.lines.join('\n')).toMatch(/2 file\(s\) differ from their summary only in line endings/);
    expect(rows()).toEqual(before);
  });

  it('--force does not re-stamp, it summarizes everything again', async () => {
    const d = deps();
    await summarizeCommand(proj, { force: true, yes: true }, d.deps);
    expect(d.calls()).toBe(4);
    expect(d.lines.join('\n')).not.toContain('Re-stamped');
  });
});
