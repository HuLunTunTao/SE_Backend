import { describe, expect, test } from 'bun:test';

import type { AgentExecutionContext } from './types';

const { getPlatformHelpTool } = await import('./get-platform-help.tool');

const ctx: AgentExecutionContext = {
  userId: 1,
  conversationId: 1,
  runId: 1,
  startedAt: Date.now(),
  signal: new AbortController().signal,
};

const exec = (args: { topic: string }): ReturnType<typeof getPlatformHelpTool.execute> =>
  getPlatformHelpTool.execute(args, ctx);

describe('getPlatformHelpTool', () => {
  test('rejects unknown topic', () => {
    const r = getPlatformHelpTool.validateArgs({ topic: 'hacking' });
    expect(r.ok).toBe(false);
  });

  test('accepts valid topic', () => {
    const r = getPlatformHelpTool.validateArgs({ topic: 'payment_simulation' });
    expect(r.ok).toBe(true);
  });

  test('all 7 topics return content', async () => {
    const topics = [
      'publishing',
      'buying',
      'payment_simulation',
      'dispute',
      'reporting',
      'verification',
      'image_search',
    ];
    for (const topic of topics) {
      const r = await exec({ topic });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.data.content.length).toBeGreaterThan(10);
        expect(r.data.topic).toBe(topic);
      }
    }
  });

  test('payment_simulation mentions simulation', async () => {
    const r = await exec({ topic: 'payment_simulation' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.content).toContain('模拟');
  });

  test('image_search mentions AI Agent limitation', async () => {
    const r = await exec({ topic: 'image_search' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.content).toContain('识图');
  });
});
