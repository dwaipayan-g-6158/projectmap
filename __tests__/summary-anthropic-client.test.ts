/**
 * The Haiku client's request and response handling, against a stub SDK (no network).
 */
import { describe, it, expect } from 'vitest';
import { createAnthropicSummaryClient } from '../src/summaries/anthropic-client';

function stub(response: unknown) {
  const seen: unknown[] = [];
  return { seen, sdk: { messages: { async create(params: unknown) { seen.push(params); return response; } } } };
}
const usage = { input_tokens: 120, output_tokens: 30 };

describe('createAnthropicSummaryClient', () => {
  it('sends exactly the planned request', async () => {
    const { seen, sdk } = stub({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage });
    const client = await createAnthropicSummaryClient('claude-haiku-5-5', sdk);
    await client.summarize({ system: 'sys', user: 'hello' });
    expect(seen).toEqual([{
      model: 'claude-haiku-5-5', max_tokens: 1024, output_config: { effort: 'low' }, system: 'sys',
      messages: [{ role: 'user', content: 'hello' }],
    }]);
  });

  it('reads text blocks by type, past thinking blocks', async () => {
    const { sdk } = stub({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'It parses.' }], stop_reason: 'end_turn', usage });
    const r = await (await createAnthropicSummaryClient('claude-haiku-5-5', sdk)).summarize({ system: 's', user: 'u' });
    expect(r).toEqual({ text: 'It parses.', stopReason: 'end_turn', inputTokens: 120, outputTokens: 30 });
  });

  it('returns no text for a refusal or a cut-off answer', async () => {
    for (const stop_reason of ['refusal', 'max_tokens']) {
      const { sdk } = stub({ content: [{ type: 'text', text: 'partial' }], stop_reason, usage });
      const r = await (await createAnthropicSummaryClient('claude-haiku-5-5', sdk)).summarize({ system: 's', user: 'u' });
      expect(r.text).toBeNull();
      expect(r.stopReason).toBe(stop_reason);
    }
  });

  it('rethrows an SDK error by kind, without its message', async () => {
    const Anthropic = (await import('@anthropic-ai/sdk')).default;
    const sdk = { messages: { async create() { throw new Anthropic.AuthenticationError(401, { error: { message: 'bad key sk-ant-xyz' } }, 'bad key sk-ant-xyz', new Headers()); } } };
    const client = await createAnthropicSummaryClient('claude-haiku-5-5', sdk);
    const err = await client.summarize({ system: 's', user: 'u' }).catch((e: Error) => e);
    expect(String((err as Error).message)).toMatch(/authentication/i);
    expect(String((err as Error).message)).not.toContain('sk-ant');
  });
});
