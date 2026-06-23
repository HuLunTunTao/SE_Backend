// OpenAI-compatible 聊天客户端 — 支持 Tool Calling
//
// 连接超时 5s，总读取超时 30s。固定 temperature=0.2, max_tokens=500。

import { resolveProvider } from './ai-provider-resolver.service';
import { logger } from '../../../utils/logger';

// ─── 消息类型 ────────────────────────────────────────────────────────────

export type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls: ParsedToolCall[] | undefined;
    }
  | {
      role: 'tool';
      tool_call_id: string;
      content: string;
    };

export interface ParsedToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

// ─── 请求选项 ────────────────────────────────────────────────────────────

export interface ChatCompletionRequestOptions {
  messages: OpenAiMessage[];
  tools: OpenAiToolDefinition[] | undefined;
  toolChoice: 'auto' | 'none' | undefined;
  parallelToolCalls: boolean | undefined;
  temperature: number | undefined;
  maxTokens: number | undefined;
  signal: AbortSignal | undefined;
}

// ─── 响应类型 ────────────────────────────────────────────────────────────

export interface ChatCompletionResult {
  content: string | null;
  toolCalls: ParsedToolCall[];
  model: string;
  finishReason: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
}

// 向后兼容导出
export interface ChatMessage {
  role: string;
  content: string;
}

export type ChatCompletionError =
  | 'chat_provider_unavailable'
  | 'chat_provider_timeout'
  | 'chat_model_error'
  | 'ai_provider_invalid_response';

// ─── 公开 API（兼容旧签名）───────────────────────────────────────────────

export async function chatCompletion(messages: { role: string; content: string }[]): Promise<
  | {
      ok: true;
      value: {
        content: string;
        model: string;
        usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
      };
    }
  | { ok: false; error: ChatCompletionError }
> {
  const result = await chatCompletionWithTools({
    messages: messages as OpenAiMessage[],
    tools: undefined,
    toolChoice: undefined,
    parallelToolCalls: undefined,
    temperature: undefined,
    maxTokens: undefined,
    signal: undefined,
  });
  if (!result.ok) return result as { ok: false; error: ChatCompletionError };
  return {
    ok: true,
    value: {
      content: result.value.content ?? '',
      model: result.value.model,
      usage: result.value.usage,
    },
  };
}

// ─── 完整 API ────────────────────────────────────────────────────────────

export async function chatCompletionWithTools(
  opts: ChatCompletionRequestOptions,
): Promise<{ ok: true; value: ChatCompletionResult } | { ok: false; error: ChatCompletionError }> {
  const provider = await resolveProvider('user_agent_chat');
  if (provider === null) {
    logger.warn('No chat provider available');
    return { ok: false, error: 'chat_provider_unavailable' };
  }

  const baseUrl = provider.baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;

  const body: Record<string, unknown> = {
    model: provider.modelName,
    messages: serializeMessages(opts.messages),
    temperature: opts.temperature ?? 0.2,
    max_tokens: opts.maxTokens ?? 1024,
  };

  if (opts.tools !== undefined && opts.tools.length > 0) {
    body['tools'] = opts.tools;
    body['tool_choice'] = opts.toolChoice ?? 'auto';
    if (opts.parallelToolCalls !== undefined) {
      body['parallel_tool_calls'] = opts.parallelToolCalls;
    }
  }

  const signal = opts.signal ?? new AbortController().signal;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      logger.warn({ providerId: provider.providerId }, 'Chat provider timeout');
      return { ok: false, error: 'chat_provider_timeout' };
    }
    logger.warn({ err, providerId: provider.providerId }, 'Chat provider request failed');
    return { ok: false, error: 'chat_provider_unavailable' };
  }

  if (!response.ok) {
    logger.warn(
      { providerId: provider.providerId, status: response.status },
      'Chat provider error',
    );
    return { ok: false, error: 'chat_model_error' };
  }

  let json: Record<string, unknown>;
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    logger.warn({ providerId: provider.providerId }, 'Chat provider non-JSON');
    return { ok: false, error: 'ai_provider_invalid_response' };
  }

  return parseChatResponse(json, provider.modelName);
}

// ─── 响应解析 ────────────────────────────────────────────────────────────

function parseChatResponse(
  json: Record<string, unknown>,
  modelName: string,
): { ok: true; value: ChatCompletionResult } | { ok: false; error: ChatCompletionError } {
  const choices = json['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    return { ok: false, error: 'ai_provider_invalid_response' };
  }

  const firstChoice = choices[0] as Record<string, unknown> | undefined;
  if (firstChoice === undefined) {
    return { ok: false, error: 'ai_provider_invalid_response' };
  }

  const msg = firstChoice['message'] as Record<string, unknown> | undefined;
  if (msg === undefined) {
    return { ok: false, error: 'ai_provider_invalid_response' };
  }

  const finishReason =
    typeof firstChoice['finish_reason'] === 'string' ? firstChoice['finish_reason'] : 'stop';

  const content = typeof msg['content'] === 'string' ? msg['content'].trim() : null;

  // 解析 tool calls
  const rawToolCalls = msg['tool_calls'];
  const toolCalls: ParsedToolCall[] = [];

  if (Array.isArray(rawToolCalls)) {
    for (const tc of rawToolCalls) {
      if (typeof tc !== 'object' || tc === null) continue;
      const c = tc as Record<string, unknown>;
      const id = typeof c['id'] === 'string' ? c['id'] : '';
      const fnRaw = c['function'] as Record<string, unknown> | undefined;
      const fnName = typeof fnRaw?.['name'] === 'string' ? fnRaw['name'] : '';
      const fnArgs = typeof fnRaw?.['arguments'] === 'string' ? fnRaw['arguments'] : '';

      if (id.length === 0 || fnName.length === 0) {
        logger.warn({ toolCall: c }, 'Invalid tool call shape');
        continue;
      }

      toolCalls.push({
        id,
        type: 'function',
        function: { name: fnName, arguments: fnArgs },
      });
    }
  }

  const usage = json['usage'] as Record<string, number> | undefined;

  return {
    ok: true,
    value: {
      content,
      toolCalls,
      model: modelName,
      finishReason,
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

// ─── 序列化（类型安全地传给 fetch body）─────────────────────────────────

function serializeMessages(msgs: OpenAiMessage[]): Record<string, unknown>[] {
  return msgs.map((m) => {
    const base: Record<string, unknown> = { role: m.role };
    if (m.role === 'tool') {
      base['tool_call_id'] = m.tool_call_id;
      base['content'] = m.content;
    } else if (m.role === 'assistant' && 'tool_calls' in m && m.tool_calls !== undefined) {
      base['content'] = m.content;
      base['tool_calls'] = m.tool_calls;
    } else {
      base['content'] = (m as { content: string }).content;
    }
    return base;
  });
}
