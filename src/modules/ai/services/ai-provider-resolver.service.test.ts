import { beforeEach, describe, expect, mock, test } from 'bun:test';

// 显式声明返回 Promise<unknown>，避免 Bun 从 `async () => null` 推导出 Promise<null>，
// 进而让后续 mockResolvedValue 拒收非 null 对象。
const findFirstMock = mock((..._args: unknown[]): Promise<unknown> => Promise.resolve(null));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    aiProviderFeature: { findFirst: findFirstMock },
  },
}));

const { resolveProvider, invalidateProviderCache } = await import('./ai-provider-resolver.service');

describe('resolveProvider', () => {
  beforeEach(() => {
    findFirstMock.mockClear();
    findFirstMock.mockResolvedValue(null);
    // TTL 缓存跨用例残留会让 mock.calls 计数和返回值失真，每个用例前清空。
    invalidateProviderCache();
  });

  test('returns null when no binding found', async () => {
    findFirstMock.mockResolvedValue(null);

    const result = await resolveProvider('user_agent_chat');

    expect(result).toBeNull();
  });

  test('returns resolved provider when binding exists', async () => {
    findFirstMock.mockResolvedValue({
      providerId: 1,
      provider: {
        name: 'TestProvider',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example.com',
        modelName: 'test-model',
        hasVision: false,
      },
    });

    const result = await resolveProvider('user_agent_chat');

    expect(result).not.toBeNull();
    expect(result!.providerId).toBe(1);
    expect(result!.name).toBe('TestProvider');
    expect(result!.apiKey).toBe('sk-test');
    expect(result!.baseUrl).toBe('https://api.example.com');
    expect(result!.modelName).toBe('test-model');
    expect(result!.hasVision).toBe(false);
  });

  test('passes correct feature to query', async () => {
    findFirstMock.mockResolvedValue(null);

    await resolveProvider('item_suggest');

    expect(findFirstMock).toHaveBeenCalled();
    const callArgs = findFirstMock.mock.calls[0]![0]! as Record<string, unknown>;
    const where = callArgs['where'] as Record<string, unknown>;
    expect(where['feature']).toBe('item_suggest');
  });

  test('filters by isActive on both binding and provider', async () => {
    findFirstMock.mockResolvedValue(null);

    await resolveProvider('user_agent_chat');

    const callArgs = findFirstMock.mock.calls[0]![0]! as Record<string, unknown>;
    const where = callArgs['where'] as Record<string, unknown>;
    expect(where['isActive']).toBe(true);
    const providerWhere = where['provider'] as Record<string, unknown>;
    expect(providerWhere['isActive']).toBe(true);
  });

  test('orders by priority then providerId', async () => {
    findFirstMock.mockResolvedValue(null);

    await resolveProvider('user_agent_chat');

    const callArgs = findFirstMock.mock.calls[0]![0]! as Record<string, unknown>;
    const orderBy = callArgs['orderBy'] as Record<string, string>[];
    expect(orderBy[0]).toEqual({ priority: 'asc' });
    expect(orderBy[1]).toEqual({ providerId: 'asc' });
  });

  test('caches result within TTL: second call skips DB', async () => {
    findFirstMock.mockResolvedValue({
      providerId: 7,
      provider: {
        name: 'Cached',
        apiKey: 'sk-x',
        baseUrl: 'https://api.example.com',
        modelName: 'm1',
        hasVision: false,
        supportsTools: true,
      },
    });

    const first = await resolveProvider('user_agent_chat');
    const second = await resolveProvider('user_agent_chat');

    expect(findFirstMock).toHaveBeenCalledTimes(1);
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
  });

  test('invalidateProviderCache forces a fresh DB query on next call', async () => {
    findFirstMock.mockResolvedValue(null);

    await resolveProvider('user_agent_chat');
    expect(findFirstMock).toHaveBeenCalledTimes(1);

    // 缓存未失效时复用 cached null
    await resolveProvider('user_agent_chat');
    expect(findFirstMock).toHaveBeenCalledTimes(1);

    invalidateProviderCache();

    await resolveProvider('user_agent_chat');
    expect(findFirstMock).toHaveBeenCalledTimes(2);
  });

  test('invalidateProviderCache(feature) only clears that feature', async () => {
    findFirstMock.mockResolvedValue(null);

    await resolveProvider('user_agent_chat');
    await resolveProvider('item_suggest');
    expect(findFirstMock).toHaveBeenCalledTimes(2);

    invalidateProviderCache('user_agent_chat');

    // user_agent_chat 重新查询，item_suggest 仍命中缓存
    await resolveProvider('user_agent_chat');
    await resolveProvider('item_suggest');
    expect(findFirstMock).toHaveBeenCalledTimes(3);
  });
});
