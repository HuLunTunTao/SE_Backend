import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

const imageFindManyMock = mock(
  (): Promise<{ id: number; url: string }[]> =>
    Promise.resolve([{ id: 7, url: 'https://bucket.example.com/item-7.jpg' }]),
);
const resolveProviderMock = mock(() =>
  Promise.resolve({
    providerId: 1,
    apiKey: 'test-key',
    baseUrl: 'https://ai.example.com/v1',
    modelName: 'vision-model',
    hasVision: true,
  }),
);

await mock.module('../../../database/db-client', () => ({
  prisma: { image: { findMany: imageFindManyMock } },
}));
await mock.module('../../ai/services/ai-provider-resolver.service', () => ({
  resolveProvider: resolveProviderMock,
}));

const originalFetch = globalThis.fetch;
const fetchMock = mock(() =>
  Promise.resolve(
    new Response(
      JSON.stringify({ choices: [{ message: { content: '一只蜜蜂停在黄色花朵上。' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  ),
);
globalThis.fetch = fetchMock as unknown as typeof fetch;

const { generateAiSuggestion } = await import('./ai-suggest.service');

const actor: AuthenticatedUser = {
  userId: 19 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '19', role: 'user', username: 'tester' },
};

beforeEach(() => {
  imageFindManyMock.mockClear();
  resolveProviderMock.mockClear();
  fetchMock.mockClear();
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe('generateAiSuggestion', () => {
  test('passes an owned COS URL directly to a vision provider', async () => {
    const result = await generateAiSuggestion(actor, {
      mode: 'description',
      name: '测试商品',
      image_ids: [7],
    });

    expect(result).toEqual({ ok: true, value: { suggestion: '一只蜜蜂停在黄色花朵上。' } });
    expect(imageFindManyMock).toHaveBeenCalledWith({
      where: { id: { in: [7] }, uploaderId: actor.userId, deletedAt: null },
      select: { id: true, url: true },
    });

    const requestInit = (fetchMock.mock.calls[0] as unknown[] | undefined)?.[1] as
      | RequestInit
      | undefined;
    const requestBodyText = requestInit?.body;
    expect(typeof requestBodyText).toBe('string');
    if (typeof requestBodyText !== 'string') throw new Error('Expected JSON request body');
    const requestBody = JSON.parse(requestBodyText) as {
      messages: { content: { type: string; image_url?: { url: string } }[] }[];
    };
    const imagePart = requestBody.messages[1]?.content.find((part) => part.type === 'image_url');
    expect(imagePart?.image_url?.url).toBe('https://bucket.example.com/item-7.jpg');
    expect(imagePart?.image_url?.url.startsWith('data:')).toBe(false);
  });

  test('rejects image ids that are not owned and active', async () => {
    imageFindManyMock.mockResolvedValueOnce([]);

    const result = await generateAiSuggestion(actor, {
      mode: 'description',
      image_ids: [99],
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(resolveProviderMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
