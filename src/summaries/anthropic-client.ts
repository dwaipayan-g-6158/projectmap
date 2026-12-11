/**
 * The one place `projectmap summarize` talks to Claude, through the official
 * SDK, imported only when a run actually calls the model. Credentials resolve
 * the SDK's way (ANTHROPIC_API_KEY or an `ant auth login` profile); no key is
 * ever read, printed or stored here.
 */
import type { SummaryClient } from './summarize';

interface MessagesApi { messages: { create(params: unknown): Promise<unknown> } }
interface MessageLike {
  content?: Array<{ type: string; text?: string }>;
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export async function createAnthropicSummaryClient(model: string, sdk?: MessagesApi): Promise<SummaryClient> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const api: MessagesApi = sdk ?? (new Anthropic() as unknown as MessagesApi);
  return {
    async summarize({ system, user }) {
      let res: MessageLike;
      try {
        res = (await api.messages.create({
          model,
          max_tokens: 1024,
          output_config: { effort: 'low' },
          system,
          messages: [{ role: 'user', content: user }],
        })) as MessageLike;
      } catch (err) {
        // By class, most specific first; the SDK's message can echo request details, so it is not repeated.
        if (err instanceof Anthropic.AuthenticationError) throw new Error('Anthropic API authentication failed: run `ant auth login` or set ANTHROPIC_API_KEY.');
        if (err instanceof Anthropic.RateLimitError) throw new Error('Anthropic API rate limit reached: wait and run projectmap summarize again; finished summaries are kept.');
        if (err instanceof Anthropic.APIError) throw new Error(`Anthropic API error (status ${err.status ?? 'unknown'}): run projectmap summarize again; finished summaries are kept.`);
        throw err;
      }
      const stopReason = res.stop_reason ?? 'unknown';
      const text = (res.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim();
      return {
        text: stopReason === 'end_turn' && text ? text : null,
        stopReason,
        inputTokens: res.usage?.input_tokens ?? 0,
        outputTokens: res.usage?.output_tokens ?? 0,
      };
    },
  };
}
