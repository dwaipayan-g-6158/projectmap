/**
 * `projectmap summarize`: off unless PROJECTMAP_SUMMARIES=1, shows its plan and
 * estimated cost first, and asks before it spends. Loaded lazily by the CLI.
 */
import ProjectMap from '../index';
import { isInitialized } from '../directory';
import { loadSummariesExcludePatterns } from '../project-config';
import { selectSummaryInputs, type SkippedFile } from './select';
import { SummaryStore } from './summary-store';
import { runSummaries, reconcileLineEndings, type LineEndingReconcile, type SummarizeReport, type SummaryClient } from './summarize';

export const DEFAULT_SUMMARY_MODEL = 'claude-haiku-5-5';
/** How the model is reached: the API (billed per token), or Claude Code's print mode (the user's Claude plan). */
export type SummaryRoute = 'api' | 'claude-code';
const ROUTES: SummaryRoute[] = ['api', 'claude-code'];
/** Claude Code's alias for its current Haiku. */
const DEFAULT_CLAUDE_CODE_MODEL = 'haiku';
const PLAN_COST = 'no per-token charge: it counts toward your Claude plan\'s usage limits';
/** Claude Haiku 5.5, per million tokens, for prompts under 100K tokens (every prompt here is). Other models are not priced. */
const USD_PER_MTOK: Record<string, { input: number; output: number }> = { [DEFAULT_SUMMARY_MODEL]: { input: 0.10, output: 0.50 } };

/** Skipped files named (by name only) in their directory's prompt; secret-shaped ones are never named. */
const NAMED_WHEN_SKIPPED = new Set<SkippedFile['reason']>(['not-sent-kind', 'generated', 'too-large']);

export interface SummarizeCommandDeps {
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  confirm: (msg: string) => Promise<boolean>;
  makeClient: (model: string, via: SummaryRoute) => Promise<SummaryClient>;
  print: (line: string) => void;
}

function costOf(model: string, input: number, output: number, est: boolean): string {
  const rate = USD_PER_MTOK[model];
  if (!rate) return `cost unknown for ${model} (only ${DEFAULT_SUMMARY_MODEL} is priced here)`;
  return 'about $' + ((input * rate.input + output * rate.output) / 1e6).toFixed(4) + (est ? ' (est.)' : '');
}

export async function summarizeCommand(
  root: string, opts: { dryRun?: boolean; yes?: boolean; force?: boolean; model?: string; via?: string }, deps: SummarizeCommandDeps,
): Promise<SummarizeReport | null> {
  const { print } = deps;
  const via = (opts.via ?? 'api') as SummaryRoute;
  if (!ROUTES.includes(via)) {
    print(`Unknown --via "${opts.via}": use api (an Anthropic API account) or claude-code (your Claude plan, through Claude Code).`);
    return null;
  }
  if (!isInitialized(root)) {
    print(`ProjectMap is not initialized in ${root}. Run "projectmap init" first, then "projectmap summarize --dry-run".`);
    return null;
  }
  if (!opts.dryRun && deps.env.PROJECTMAP_SUMMARIES !== '1') {
    print('AI summaries are off. They send file text (never secret-named files, secret-looking text or config values) to Anthropic.');
    print('To turn them on: set PROJECTMAP_SUMMARIES=1, then sign in with `ant auth login` (or set ANTHROPIC_API_KEY),');
    print('or add --via claude-code to use your Claude plan through Claude Code instead of an API account.');
    print('See what would be sent, and the estimated cost, with: projectmap summarize --dry-run');
    return null;
  }
  const model = opts.model || deps.env.PROJECTMAP_SUMMARIES_MODEL || (via === 'claude-code' ? DEFAULT_CLAUDE_CODE_MODEL : DEFAULT_SUMMARY_MODEL);
  const cost = (input: number, output: number, est: boolean) => (via === 'claude-code' ? PLAN_COST : costOf(model, input, output, est));

  const cg = ProjectMap.openSync(root, { readOnly: true });
  let selection: ReturnType<typeof selectSummaryInputs>;
  try {
    selection = selectSummaryInputs(cg, cg.getDocStore(), root, { exclude: loadSummariesExcludePatterns(root) });
  } finally {
    cg.close();
  }
  const { inputs, skipped } = selection;
  const store = SummaryStore.open(root, { readOnly: false })!;
  try {
    // A line-ending flip changes a hash and not what a file says: re-stamp, never ask the model. Local; sends nothing.
    const restamp: LineEndingReconcile = opts.force ? { files: [], dirs: [] } : reconcileLineEndings(inputs, store, { write: !opts.dryRun });
    if (!opts.dryRun && restamp.files.length > 0) {
      print(`Re-stamped ${restamp.files.length} file(s) and ${restamp.dirs.length} directory(ies), no model call: the files changed only in line endings. A directory with another change is still summarized below.`);
    }
    const runOpts = { model, force: !!opts.force, concurrency: 4 };
    const named = skipped.filter((s) => NAMED_WHEN_SKIPPED.has(s.reason)).map((s) => s.path);
    const plan = await runSummaries(inputs, named, store, null, { ...runOpts, dryRun: true });
    const p = plan.planned;
    print(`Model: ${model}${via === 'claude-code' ? ' (through Claude Code, on your Claude plan)' : ''}`);
    print(`To summarize: ${p.files} file(s) and ${p.dirs} directory(ies); ${plan.unchanged} file(s) unchanged since the last run.`);
    const byReason = new Map<string, number>();
    for (const s of skipped) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
    if (byReason.size) print('Not sent: ' + [...byReason].map(([r, n]) => `${n} ${r}${r === 'excluded' ? ' (projectmap.json summaries.exclude)' : ''}`).join(', ') + '.');
    print(`About ${p.estInputTokens.toLocaleString('en-US')} input and ${p.estOutputTokens.toLocaleString('en-US')} output tokens (est.); ${cost(p.estInputTokens, p.estOutputTokens, true)}.`);
    if (opts.dryRun && restamp.files.length > 0) {
      print(`${restamp.files.length} file(s) differ from their summary only in line endings; a real run re-stamps them with no model call, so it plans fewer than the figures above.`);
    }
    if (opts.dryRun) {
      for (const s of skipped) if (s.reason !== 'excluded') print(`  skipped ${s.path} (${s.reason})`);
      return plan;
    }
    if (p.files + p.dirs === 0) { print('Nothing to summarize: every summary is up to date.'); return plan; }
    if (!opts.yes) {
      if (!deps.isTTY) { print('Not run: this sends file text to Anthropic and costs money. Run again with --yes to confirm.'); return null; }
      if (!(await deps.confirm(`Send ${p.files + p.dirs} request(s) to Anthropic (${cost(p.estInputTokens, p.estOutputTokens, true)})?`))) {
        print('Cancelled; nothing was sent.');
        return null;
      }
    }
    const client = await deps.makeClient(model, via);
    const report = await runSummaries(inputs, named, store, client, { ...runOpts, dryRun: false });
    print(`Written: ${report.written}; unchanged: ${report.unchanged}; failed: ${report.failed.length}.`);
    for (const f of report.failed) print(`  no summary for ${f.target} (${f.stopReason})`);
    print(`Used ${report.inputTokens.toLocaleString('en-US')} input and ${report.outputTokens.toLocaleString('en-US')} output tokens; ${cost(report.inputTokens, report.outputTokens, false)}.`);
    return report;
  } finally {
    store.close();
  }
}
