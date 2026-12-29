// Shared OpenAI-compatible chat completions client used by background LLM workers
// (item type labeller, brand rater, type categorizer, attribute extractor, smart home tagger).
import { ms } from '../shared/time';
import { prop } from './json';
import { USER_AGENT } from './site';

export const DEFAULT_URL = 'https://nano-gpt.com/api/v1';
export const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash';
const DEFAULT_TIMEOUT = Duration.from({ minutes: 1 });

export class LlmError extends Error {}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  timeout?: Duration;
}

/** Parse a JSON object from an LLM reply, tolerating markdown code fences and surrounding prose. */
export function parseJsonReply(reply: string): unknown {
  const trimmed = reply
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) {
      return null;
    }
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

export class LlmClient {
  readonly url: string;

  constructor(
    private readonly key: string,
    url = DEFAULT_URL,
    readonly model = DEFAULT_MODEL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.url = `${url.replace(/\/+$/, '')}/chat/completions`;
  }

  async complete(
    messages: readonly ChatMessage[],
    options: ChatOptions = {},
  ): Promise<{ content: string; raw: unknown }> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: options.temperature ?? 0,
    };
    if (options.maxTokens !== undefined) {
      body['max_tokens'] = options.maxTokens;
    }
    if (options.json) {
      body['response_format'] = { type: 'json_object' };
    }
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ms(options.timeout ?? DEFAULT_TIMEOUT)),
      });
    } catch (e) {
      throw new LlmError(String(e));
    }
    if (!res.ok) {
      throw new LlmError(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    let d: unknown;
    try {
      d = await res.json();
    } catch (e) {
      throw new LlmError(String(e));
    }
    const choices = prop(d, 'choices');
    const content = prop(prop(Array.isArray(choices) ? choices[0] : null, 'message'), 'content');
    if (content === null || typeof content === 'string') {
      return { content: content ?? '', raw: d };
    }
    throw new LlmError(`unexpected reply shape: ${JSON.stringify(d).slice(0, 500)}`);
  }
}
