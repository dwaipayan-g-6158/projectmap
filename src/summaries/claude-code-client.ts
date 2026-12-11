/**
 * Summaries through Claude Code's print mode (`claude -p`), so they count
 * toward the user's Claude plan instead of an API account. Each call runs
 * Claude Code with no tools, no customizations (`--safe-mode`: no hooks,
 * plugins, CLAUDE.md or MCP servers) and no saved session, from the system
 * temp directory, with the prompt on stdin. An API key in the environment is
 * not passed on, so the plan's login is what pays.
 */
import { spawn } from 'child_process';
import * as os from 'os';
import type { SummaryClient } from './summarize';

export type RunClaude = (args: string[], input: string, env: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string }>;

/** A call that takes longer than this is stopped. */
const CALL_TIMEOUT_MS = 180_000;

const runClaude: RunClaude = (args, input, env) => new Promise((resolve, reject) => {
  const child = spawn('claude', args, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  const timer = setTimeout(() => child.kill(), CALL_TIMEOUT_MS);
  child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
  child.stderr.resume();
  child.on('error', (err) => { clearTimeout(timer); reject(err); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout }); });
  child.stdin.end(input, 'utf8');
});

interface PrintResult {
  type?: string; is_error?: boolean; stop_reason?: string | null; result?: string;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
}

export function createClaudeCodeSummaryClient(
  model: string, deps: { run?: RunClaude; env?: NodeJS.ProcessEnv } = {},
): SummaryClient {
  const run = deps.run ?? runClaude;
  const env = { ...(deps.env ?? process.env) };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return {
    async summarize({ system, user }) {
      const args = [
        '-p', '--safe-mode', '--model', model, '--effort', 'low', '--tools', '',
        '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json', '--system-prompt', system,
      ];
      let out: { code: number; stdout: string };
      try {
        out = await run(args, user, env);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Claude Code (the `claude` command) was not found: install Claude Code, or use --via api.');
        throw err;
      }
      let res: PrintResult;
      try {
        res = JSON.parse(out.stdout.trim()) as PrintResult;
      } catch {
        throw new Error(`Claude Code exited with code ${out.code} without a readable answer: run projectmap summarize again; finished summaries are kept.`);
      }
      // Claude Code's own error text (a usage limit, a sign-in problem); the prompt is never in it.
      if (res.is_error) throw new Error(`Claude Code reported an error: ${String(res.result ?? 'unknown').slice(0, 200)}`);
      const stopReason = res.stop_reason ?? 'unknown';
      const text = (res.result ?? '').trim();
      const u = res.usage ?? {};
      return {
        text: stopReason === 'end_turn' && text ? text : null,
        stopReason,
        inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        outputTokens: u.output_tokens ?? 0,
      };
    },
  };
}
