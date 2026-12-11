/**
 * Summaries through Claude Code's print mode (`claude -p`), billed to the
 * user's Claude plan: the command it runs and how it reads the answer, against
 * a fake runner (nothing is spawned).
 */
import { describe, it, expect } from 'vitest';
import { createClaudeCodeSummaryClient, type RunClaude } from '../src/summaries/claude-code-client';

function fakeRun(out: { code?: number; stdout?: string; error?: Error }) {
  const seen: Array<{ args: string[]; input: string; env: NodeJS.ProcessEnv }> = [];
  const run: RunClaude = async (args, input, env) => {
    seen.push({ args, input, env });
    if (out.error) throw out.error;
    return { code: out.code ?? 0, stdout: out.stdout ?? '' };
  };
  return { seen, run };
}
const answer = (over: Record<string, unknown> = {}) => JSON.stringify({
  type: 'result', is_error: false, stop_reason: 'end_turn', result: 'It adds numbers.',
  usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 30 }, ...over,
});
const ENV = { PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't' };

describe('createClaudeCodeSummaryClient', () => {
  it('runs Claude Code with no tools, no customizations and no saved session, the prompt on stdin', async () => {
    const { seen, run } = fakeRun({ stdout: answer() });
    await createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 'sys', user: 'hello' });
    const { args, input } = seen[0]!;
    for (const flag of ['-p', '--safe-mode', '--no-session-persistence', '--disable-slash-commands']) expect(args).toContain(flag);
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--model') + 1]).toBe('haiku');
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('sys');
    expect(args[args.indexOf('--output-format') + 1]).toBe('json');
    expect(args).not.toContain('hello');
    expect(input).toBe('hello');
  });

  it('uses the Claude plan: an API key in the environment is not passed on', async () => {
    const { seen, run } = fakeRun({ stdout: answer() });
    await createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 's', user: 'u' });
    expect(seen[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(seen[0]!.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(seen[0]!.env.PATH).toBe('/bin');
  });

  it('reads the result and counts every input token', async () => {
    const { run } = fakeRun({ stdout: answer() });
    const r = await createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 's', user: 'u' });
    expect(r).toEqual({ text: 'It adds numbers.', stopReason: 'end_turn', inputTokens: 152, outputTokens: 30 });
  });

  it('returns no text for an answer that did not finish', async () => {
    const { run } = fakeRun({ stdout: answer({ stop_reason: 'max_tokens' }) });
    const r = await createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 's', user: 'u' });
    expect(r.text).toBeNull();
    expect(r.stopReason).toBe('max_tokens');
  });

  it('stops the run when Claude Code reports an error, without repeating the prompt', async () => {
    const { run } = fakeRun({ code: 1, stdout: answer({ is_error: true, result: 'Usage limit reached' }) });
    const p = createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 's', user: 'SECRET-PROMPT' });
    await expect(p).rejects.toThrow(/Claude Code.*Usage limit reached/);
    await expect(p).rejects.not.toThrow(/SECRET-PROMPT/);
  });

  it('fails clearly on output that is not JSON', async () => {
    const { run } = fakeRun({ code: 1, stdout: 'SECRET-PROMPT garbage' });
    const p = createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 's', user: 'SECRET-PROMPT' });
    await expect(p).rejects.toThrow(/Claude Code/);
    await expect(p).rejects.not.toThrow(/SECRET-PROMPT/);
  });

  it('says how to fix a missing claude command', async () => {
    const { run } = fakeRun({ error: Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) });
    await expect(createClaudeCodeSummaryClient('haiku', { run, env: ENV }).summarize({ system: 's', user: 'u' }))
      .rejects.toThrow(/not found.*install/i);
  });
});
