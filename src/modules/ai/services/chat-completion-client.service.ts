// OpenAI-compatible 聊天客户端
//
// spec 第 10.3 节：固定 temperature=0.2, max_tokens=500
// 连接超时 5s，总读取超时 30s。

import { resolveProvider } from './ai-provider-resolver.service';
import { logger } from '../../../utils/logger';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionResult {
  content: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export type ChatCompletionError =
  | 'chat_provider_unavailable'
  | 'chat_provider_timeout'
  | 'chat_model_error';

// ─── 公开 API ────────────────────────────────────────────────────────────

export async function chatCompletion(
  messages: ChatMessage[],
): Promise<{ ok: true; value: ChatCompletionResult } | { ok: false; error: ChatCompletionError }> {
  const provider = await resolveProvider('user_agent_chat');
  if (provider === null) {
    logger.warn('No chat provider available for user_agent_chat');
    return { ok: false, error: 'chat_provider_unavailable' };
  }

  const baseUrl = provider.baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;

  const body = {
    model: provider.modelName,
    messages,
    temperature: 0.2,
    max_tokens: 500,
  };

  const controller = new AbortController();
  const connectTimeout = setTimeout(() => controller.abort(), 5000);
  const readTimeout = setTimeout(() => controller.abort(), 30000);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(connectTimeout);
    clearTimeout(readTimeout);
    if (err instanceof DOMException && err.name === 'AbortError') {
      logger.warn({ providerId: provider.providerId }, 'Chat provider timeout');
      return { ok: false, error: 'chat_provider_timeout' };
    }
    logger.warn({ err, providerId: provider.providerId }, 'Chat provider request failed');
    return { ok: false, error: 'chat_provider_unavailable' };
  } finally {
    clearTimeout(connectTimeout);
    clearTimeout(readTimeout);
  }

  if (!response.ok) {
    logger.warn(
      { providerId: provider.providerId, status: response.status },
      'Chat provider returned error status',
    );
    return { ok: false, error: 'chat_model_error' };
  }

  let json: Record<string, unknown>;
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    logger.warn({ providerId: provider.providerId }, 'Chat provider returned non-JSON');
    return { ok: false, error: 'chat_model_error' };
  }

  const choices = json['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    return { ok: false, error: 'chat_model_error' };
  }

  const firstChoice = choices[0] as Record<string, unknown> | undefined;
  const message = firstChoice?.['message'] as Record<string, unknown> | undefined;
  const content = typeof message?.['content'] === 'string' ? message['content'].trim() : '';

  if (content.length === 0) {
    logger.warn({ providerId: provider.providerId }, 'Chat provider returned empty content');
    return { ok: false, error: 'chat_model_error' };
  }

  const usage = json['usage'] as Record<string, number> | undefined;

  return {
    ok: true,
    value: {
      content,
      model: provider.modelName,
      usage: usage
        ? {
            promptTokens: usage['prompt_tokens'] ?? 0,
            completionTokens: usage['completion_tokens'] ?? 0,
            totalTokens: usage['total_tokens'] ?? 0,
          }
        : undefined,
    },
  };
}
