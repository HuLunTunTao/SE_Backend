import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AgentExecutionContext } from './types';

// ─── Prisma & 图片服务 mock ──────────────────────────────────────────────

interface MockRow {
  itemId?: number;
  signalSummary?: { favorite_count: number; purchase_count: number } | null;
  [key: string]: unknown;
}

const queryRawUnsafeMock = mock((..._args: unknown[]): Promise<MockRow[]> => Promise.resolve([]));

await mock.module('../../../../database/db-client', () => ({
  prisma: {
    $queryRawUnsafe: queryRawUnsafeMock,
  },
}));

const getImageUrlMapMock = mock(
  (_ids: number[]): Promise<Map<number, string>> => Promise.resolve(new Map()),
);

await mock.module('../../../user/services/image.service', () => ({
  getImageUrlMap: getImageUrlMapMock,
}));

const { recommendForMeTool } = await import('./recommend-for-me.tool');

const ctx: AgentExecutionContext = {
  userId: 42,
  conversationId: 1,
  runId: 1,
  startedAt: Date.now(),
  signal: new AbortController().signal,
};

beforeEach(() => {
  queryRawUnsafeMock.mockReset();
  getImageUrlMapMock.mockReset();
  getImageUrlMapMock.mockImplementation(() => Promise.resolve(new Map<number, string>()));
});

// ─── validateArgs ────────────────────────────────────────────────────────

describe('recommendForMeTool.validateArgs', () => {
  test('空对象 → ok', () => {
    const r = recommendForMeTool.validateArgs({});
    expect(r.ok).toBe(true);
  });

  test('null/undefined → ok（视为空对象）', () => {
    expect(recommendForMeTool.validateArgs(null).ok).toBe(true);
    expect(recommendForMeTool.validateArgs(undefined).ok).toBe(true);
  });

  test('数量截断 >20', () => {
    const r = recommendForMeTool.validateArgs({ 数量: 100 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value['数量']).toBe(20);
  });

  test('数量 <1 修正为 1', () => {
    const r = recommendForMeTool.validateArgs({ 数量: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value['数量']).toBe(1);
  });

  test('排除商品ID 过滤非整数', () => {
    const r = recommendForMeTool.validateArgs({ 排除商品ID: [1, 2, '3' as unknown, -5, 4] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value['排除商品ID']).toEqual([1, 2, 4]);
  });

  test('字符串参数 → 错误', () => {
    expect(recommendForMeTool.validateArgs('foo').ok).toBe(false);
  });
});

// ─── execute ─────────────────────────────────────────────────────────────

describe('recommendForMeTool.execute', () => {
  test('cold_start: 用户无 UserInterestEmbedding 行', async () => {
    queryRawUnsafeMock.mockImplementation(() => Promise.resolve([]));

    const r = await recommendForMeTool.execute({}, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('cold_start');
      expect(r.message).toContain('个性化推荐');
    }
  });

  test('正常推荐：返回商品列表 + signal_summary', async () => {
    let callIdx = 0;
    queryRawUnsafeMock.mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) {
        // 兴趣向量行：embedding::text + signalSummary
        return Promise.resolve([
          {
            embedding: '[0.1,0.2,0.3]',
            signalSummary: { favorite_count: 3, purchase_count: 1 },
          },
        ]);
      }
      // recommend rows
      return Promise.resolve([
        {
          itemId: 101,
          name: '台灯',
          priceCents: 2500,
          condition: 'like_new',
          tradeLocations: ['east_campus'],
          imageIds: [9001],
          description: '宿舍常用台灯。',
          category: '日用',
          cosineDistance: 0.12,
        },
        {
          itemId: 102,
          name: '保温杯',
          priceCents: 1500,
          condition: 'brand_new',
          tradeLocations: ['online'],
          imageIds: [],
          description: '全新未拆封。',
          category: '日用',
          cosineDistance: 0.18,
        },
      ]);
    });

    getImageUrlMapMock.mockImplementation((ids) =>
      Promise.resolve(new Map(ids.map((id) => [id, `https://cdn/${id}.jpg`]))),
    );

    const r = await recommendForMeTool.execute({ 数量: 2 }, ctx);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.total).toBe(2);
      expect(r.data.signal_summary).toEqual({ favorite_count: 3, purchase_count: 1 });

      const first = r.data.items[0]!;
      expect(first.item_id).toBe(101);
      expect(first.condition_label).toBe('几乎全新');
      expect(first.trade_location_labels).toEqual(['东校区']);
      expect(first.cover_image).toBe('https://cdn/9001.jpg');

      const second = r.data.items[1]!;
      expect(second.condition_label).toBe('全新');
      expect(second.trade_location_labels).toEqual(['线上']);
      expect(second.cover_image).toBeNull();
    }
  });

  test('signal_summary 为 null 时返回 null', async () => {
    let callIdx = 0;
    queryRawUnsafeMock.mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) return Promise.resolve([{ embedding: '[0.1]', signalSummary: null }]);
      return Promise.resolve([
        {
          itemId: 1,
          name: 'x',
          priceCents: 100,
          condition: 'brand_new',
          tradeLocations: [],
          imageIds: [],
          description: null,
          category: '其他',
          cosineDistance: 0.5,
        },
      ]);
    });

    const r = await recommendForMeTool.execute({}, ctx);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.signal_summary).toBeNull();
  });

  test('SQL 抛异常 → recommend_failed', async () => {
    queryRawUnsafeMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const r = await recommendForMeTool.execute({}, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('recommend_failed');
    }
  });

  test('recommend SQL 收到 vectorLiteral、userId、excluded、limit 参数', async () => {
    let recommendCallArgs: unknown[] | null = null;
    let callIdx = 0;
    queryRawUnsafeMock.mockImplementation((...args: unknown[]) => {
      callIdx += 1;
      if (callIdx === 1) {
        return Promise.resolve([
          {
            embedding: '[0.1,0.2]',
            signalSummary: { favorite_count: 1, purchase_count: 0 },
          },
        ]);
      }
      recommendCallArgs = args;
      return Promise.resolve([]);
    });

    await recommendForMeTool.execute({ 数量: 7, 排除商品ID: [10, 20] }, ctx);

    expect(recommendCallArgs).not.toBeNull();
    if (recommendCallArgs !== null) {
      // [sqlText, vectorLiteral, userId(sellerId!=), excluded, limit]
      const args = recommendCallArgs as unknown[];
      expect(args[1]).toBe('[0.1,0.2]');
      expect(args[2]).toBe(42);
      expect(args[3]).toEqual([10, 20]);
      expect(args[4]).toBe(7);
    }
  });

  test('excluded 为空时 SQL 不含 != ALL 子句', async () => {
    let recommendSql: string | null = null;
    let callIdx = 0;
    queryRawUnsafeMock.mockImplementation((...args: unknown[]) => {
      callIdx += 1;
      if (callIdx === 1) {
        return Promise.resolve([
          { embedding: '[0.1]', signalSummary: { favorite_count: 0, purchase_count: 0 } },
        ]);
      }
      recommendSql = args[0] as string;
      return Promise.resolve([]);
    });

    await recommendForMeTool.execute({}, ctx);

    expect(recommendSql).not.toBeNull();
    if (recommendSql !== null) {
      // 空排除 → 不应出现 != ALL，避免依赖"空数组绑成 '{}'"的驱动行为
      expect(recommendSql).not.toContain('!= ALL');
    }
  });

  test('excluded 非空时 SQL 含 != ALL 子句', async () => {
    let recommendSql: string | null = null;
    let callIdx = 0;
    queryRawUnsafeMock.mockImplementation((...args: unknown[]) => {
      callIdx += 1;
      if (callIdx === 1) {
        return Promise.resolve([
          { embedding: '[0.1]', signalSummary: { favorite_count: 0, purchase_count: 0 } },
        ]);
      }
      recommendSql = args[0] as string;
      return Promise.resolve([]);
    });

    await recommendForMeTool.execute({ 排除商品ID: [5] }, ctx);

    expect(recommendSql).not.toBeNull();
    if (recommendSql !== null) {
      expect((recommendSql as string).includes('!= ALL')).toBe(true);
    }
  });
});
