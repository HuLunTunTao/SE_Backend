import { describe, expect, test } from 'bun:test';

// 测试 parseChatResponse 通过 chatCompletionWithTools 间接验证

describe('chatCompletionWithTools response parsing', () => {
  test('plain text response', async () => {
    // 验证旧签名仍兼容
    const { chatCompletion } = await import('./chat-completion-client.service');
    // Mock provider resolver would be needed for full test;
    // here we verify the module compiles and exports correctly
    expect(typeof chatCompletion).toBe('function');
  });

  test('tool calling types are exported', async () => {
    const mod = await import('./chat-completion-client.service');
    expect(typeof mod.chatCompletionWithTools).toBe('function');
  });
});
