import { beforeEach, describe, expect, mock, test } from 'bun:test';

const userCountMock = mock((): Promise<number> => Promise.resolve(0));
const itemCountMock = mock((): Promise<number> => Promise.resolve(0));
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));
const orderFindManyMock = mock((): Promise<{ item: { price: number } }[]> => Promise.resolve([]));
const queryRawMock = mock((): Promise<unknown[]> => Promise.resolve([]));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    user: { count: userCountMock },
    item: { count: itemCountMock },
    order: { count: orderCountMock, findMany: orderFindManyMock },
    $queryRaw: queryRawMock,
  },
}));

const { getOverviewStats, getTrends, getHotCategories } = await import('./statistics.service');

beforeEach(() => {
  userCountMock.mockReset();
  itemCountMock.mockReset();
  orderCountMock.mockReset();
  orderFindManyMock.mockReset();
  queryRawMock.mockReset();
  userCountMock.mockImplementation(() => Promise.resolve(0));
  itemCountMock.mockImplementation(() => Promise.resolve(0));
  orderCountMock.mockImplementation(() => Promise.resolve(0));
  orderFindManyMock.mockImplementation(() => Promise.resolve([]));
  queryRawMock.mockImplementation(() => Promise.resolve([]));
});

const VALID_RANGE = { startTs: 1_700_000_000, endTs: 1_700_086_400 };

describe('getOverviewStats', () => {
  test('aggregates four metrics in parallel and returns ok', async () => {
    userCountMock.mockImplementation(() => Promise.resolve(120));
    itemCountMock.mockImplementation(() => Promise.resolve(340));
    orderCountMock.mockImplementation(() => Promise.resolve(210));
    // DB stores int cents: 100.50 → 10050, 200.00 → 20000, 50.00 → 5000
    orderFindManyMock.mockImplementation(() =>
      Promise.resolve([
        { item: { price: 10050 } },
        { item: { price: 20000 } },
        { item: { price: 5000 } },
      ]),
    );

    const result = await getOverviewStats(VALID_RANGE);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        new_users: 120,
        new_items: 340,
        completed_orders: 210,
        gmv: '350.50',
        active_users: 120, // userCountMock 对两次调用(new_users + active_users)均返回 120
      });
    }
    expect(userCountMock).toHaveBeenCalledTimes(2); // new_users + active_users
    expect(itemCountMock).toHaveBeenCalledTimes(1);
    expect(orderCountMock).toHaveBeenCalledTimes(1);
    expect(orderFindManyMock).toHaveBeenCalledTimes(1);
  });

  test('rejects when start > end without hitting Prisma', async () => {
    const result = await getOverviewStats({ startTs: 1_700_000_100, endTs: 1_700_000_000 });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(userCountMock).not.toHaveBeenCalled();
    expect(orderFindManyMock).not.toHaveBeenCalled();
  });

  test('rejects when range exceeds 366 days', async () => {
    const oneDay = 24 * 60 * 60;
    const result = await getOverviewStats({
      startTs: 1_700_000_000,
      endTs: 1_700_000_000 + 367 * oneDay,
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(userCountMock).not.toHaveBeenCalled();
  });

  test('rejects negative timestamps', async () => {
    const result = await getOverviewStats({ startTs: -1, endTs: 100 });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(userCountMock).not.toHaveBeenCalled();
  });

  test('reports internal_error when Prisma throws', async () => {
    userCountMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await getOverviewStats(VALID_RANGE);

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });

  test('handles empty completed orders → gmv 0', async () => {
    orderFindManyMock.mockImplementation(() => Promise.resolve([]));

    const result = await getOverviewStats(VALID_RANGE);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.gmv).toBe('0.00');
    }
  });
});

describe('getTrends', () => {
  test('rejects invalid range without hitting Prisma', async () => {
    const result = await getTrends({
      metric: 'new_users',
      granularity: 'day',
      startTs: 1_700_000_100,
      endTs: 1_700_000_000,
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  test('returns trend points for new_users (count metric)', async () => {
    const bucket = new Date('2026-01-01T00:00:00Z');
    queryRawMock.mockImplementation(() => Promise.resolve([{ bucket, value: 7n }] as unknown[]));

    const result = await getTrends({
      metric: 'new_users',
      granularity: 'day',
      ...VALID_RANGE,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(1);
      expect(result.value[0]?.value).toBe(7);
      expect(result.value[0]?.ts).toBe(Math.floor(bucket.getTime() / 1000));
    }
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });

  test('returns trend points for gmv (int metric)', async () => {
    const bucket = new Date('2026-01-02T00:00:00Z');
    queryRawMock.mockImplementation(() => Promise.resolve([{ bucket, value: 12345 }] as unknown[]));

    const result = await getTrends({
      metric: 'gmv',
      granularity: 'day',
      ...VALID_RANGE,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value[0]?.value).toBe(12345);
    }
  });

  test('returns trend points for active_users (login-active, bigint count)', async () => {
    const bucket = new Date('2026-01-03T00:00:00Z');
    queryRawMock.mockImplementation(() => Promise.resolve([{ bucket, value: 9n }] as unknown[]));

    const result = await getTrends({
      metric: 'active_users',
      granularity: 'week',
      ...VALID_RANGE,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value[0]?.value).toBe(9);
      expect(result.value[0]?.ts).toBe(Math.floor(bucket.getTime() / 1000));
    }
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });
});

describe('getHotCategories', () => {
  test('rejects invalid range without hitting Prisma', async () => {
    const result = await getHotCategories({
      startTs: 1_700_000_100,
      endTs: 1_700_000_000,
      limit: 10,
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  test('clamps limit and converts BigInt + int in result', async () => {
    queryRawMock.mockImplementation(() =>
      Promise.resolve([
        { category: '电子', item_count: 10n, gmv: 123450 },
        { category: '图书', item_count: 4n, gmv: null },
      ] as unknown[]),
    );

    const result = await getHotCategories({ ...VALID_RANGE, limit: 10 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual([
        { category: '电子', item_count: 10, gmv: '1234.50' },
        { category: '图书', item_count: 4, gmv: '0.00' },
      ]);
    }
  });
});
