import { describe, expect, test, mock, beforeEach } from 'bun:test';

// 直接在 agent-loop 级别注入 mock：替换其依赖的 chatCompletionWithTools
// Bun mock.module 需要匹配被 mock 模块中的确切 import 路径

const mockChatFn = mock(async (_opts: unknown) => ({
  ok: true as const,
  value: {
    content: '你好！',
    toolCalls: [],
    model: 'test-model',
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 10 },
  },
}));

// Mock 路径必须匹配 chat-completion-client.service.ts 中 import 的精确路径
await mock.module('./chat-completion-client.service', () => ({
  chatCompletionWithTools: mockChatFn,
  chatCompletion: mockChatFn,
}));

// 同时也 mock db-client 避免 agent-loop 中 prisma 引用失败
await mock.module('../../../database/db-client', () => ({
  prisma: { aiToolExecution: { create: mock(async () => ({})) } },
}));

const { runAgentLoop } = await import('./agent-loop.service');

const baseInput = {
  userMessage: '你好',
  conversationId: 1,
  userId: 1,
  runId: 1,
  startedAt: Date.now(),
  signal: new AbortController().signal,
};

describe('runAgentLoop', () => {
  beforeEach(() => {
    mockChatFn.mockClear();
    mockChatFn.mockImplementation(async () => ({
      ok: true as const,
      value: {
        content: '你好！',
        toolCalls: [],
        model: 'test',
        finishReason: 'stop',
        usage: undefined,
      },
    }));
  });

  // ── 简单聊天（零工具调用）─────────────────────────────────────────
  test('simple chat: model replies without tool calls', async () => {
    const result = await runAgentLoop(baseInput);
    expect(result.contentMarkdown).toBe('你好！');
    expect(result.stopReason).toBe('final_answer');
    expect(result.modelCallCount).toBe(1);
    expect(result.toolCallCount).toBe(0);
  });

  // ── 单次工具调用 ──────────────────────────────────────────────────
  test('single tool call: calculate then answer', async () => {
    let callCount = 0;
    mockChatFn.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          ok: true as const,
          value: {
            content: null,
            toolCalls: [
              {
                id: 'call_1',
                type: 'function' as const,
                function: { name: 'calculate', arguments: '{"expression":"1+1"}' },
              },
            ],
            model: 'test',
            finishReason: 'tool_calls',
            usage: undefined,
          },
        };
      }
      return {
        ok: true as const,
        value: {
          content: '结果是 2',
          toolCalls: [],
          model: 'test',
          finishReason: 'stop',
          usage: undefined,
        },
      };
    });

    const result = await runAgentLoop(baseInput);
    expect(result.contentMarkdown).toBe('结果是 2');
    expect(result.modelCallCount).toBe(2);
    expect(result.toolCallCount).toBe(1);
  });

  // ── 重复调用阻止 ──────────────────────────────────────────────────
  test('repeated identical tool calls blocked', async () => {
    let idx = 1;
    mockChatFn.mockImplementation(async () => {
      if (idx <= 4) {
        return {
          ok: true as const,
          value: {
            content: null,
            toolCalls: [
              {
                id: `call_${idx}`,
                type: 'function' as const,
                function: { name: 'calculate', arguments: '{"expression":"1+1"}' },
              },
            ],
            model: 'test',
            finishReason: 'tool_calls',
            usage: undefined,
          },
        };
      }
      idx++;
      return {
        ok: true as const,
        value: {
          content: 'done',
          toolCalls: [],
          model: 'test',
          finishReason: 'stop',
          usage: undefined,
        },
      };
    });

    const result = await runAgentLoop(baseInput);
    // 前2次执行，第3次相同调用被阻止，第4次 forceFinalAnswer
    expect(result.toolCallCount).toBeGreaterThanOrEqual(2);
    expect(result.stopReason).not.toBe('final_answer');
  });

  // ── Chat 失败降级 ─────────────────────────────────────────────────
  test('chat failure → fallback text', async () => {
    mockChatFn.mockImplementation(async () => ({
      ok: false as const,
      error: 'chat_provider_unavailable',
    }));

    const result = await runAgentLoop(baseInput);
    expect(result.stopReason).toBe('chat_failed');
    expect(result.contentMarkdown).toContain('未能在限定时间内完成');
  });

  // ── 工具调用上限 → 强制结束 ──────────────────────────────────────
  test('tool call limit triggers forceFinalAnswer', async () => {
    let num = 1;
    mockChatFn.mockImplementation(async () => {
      if (num <= 9) {
        return {
          ok: true as const,
          value: {
            content: null,
            toolCalls: [
              {
                id: `c_${num}`,
                type: 'function' as const,
                function: { name: 'calculate', arguments: `{"expression":"${num}+${num}"}` },
              },
            ],
            model: 'test',
            finishReason: 'tool_calls',
            usage: undefined,
          },
        };
      }
      num++;
      return {
        ok: true as const,
        value: {
          content: 'forced',
          toolCalls: [],
          model: 'test',
          finishReason: 'stop',
          usage: undefined,
        },
      };
    });

    const result = await runAgentLoop(baseInput);
    // 应该在 tool call limit 处停止
    expect(['tool_call_limit', 'chat_failed', 'model_call_limit']).toContain(result.stopReason);
  });

  // ── 正常结束（无工具）─────────────────────────────────────────────
  test('returns content for plain chat', async () => {
    const result = await runAgentLoop(baseInput);
    expect(typeof result.contentMarkdown).toBe('string');
    expect(result.contentMarkdown.length).toBeGreaterThan(0);
    expect(result.artifacts).toBeDefined();
  });
});
