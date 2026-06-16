// 卖家公开信息服务 单元测试
import { beforeEach, describe, expect, mock, test } from 'bun:test';

// ── Mocks ──────────────────────────────────────────────────────────────

const userFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const itemCountMock = mock((): Promise<number> => Promise.resolve(0));
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));
const reviewAggregateMock = mock((): Promise<unknown> => Promise.resolve({ _avg: {}, _count: 0 }));
const reviewCountMock = mock((): Promise<number> => Promise.resolve(0));
const reviewFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const itemFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const imageFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    user: { findUnique: userFindUniqueMock },
    item: { count: itemCountMock, findMany: itemFindManyMock },
    order: { count: orderCountMock },
    review: {
      aggregate: reviewAggregateMock,
      count: reviewCountMock,
      findMany: reviewFindManyMock,
    },
    image: { findMany: imageFindManyMock },
  },
}));

const { getSellerPublicProfile, getSellerAggregatedStats } = await import(
  './seller-public.service'
);

beforeEach(() => {
  userFindUniqueMock.mockReset();
  itemCountMock.mockReset();
  orderCountMock.mockReset();
  reviewAggregateMock.mockReset();
  reviewCountMock.mockReset();
  reviewFindManyMock.mockReset();
  itemFindManyMock.mockReset();
  imageFindManyMock.mockReset();
});

// ── getSellerAggregatedStats ───────────────────────────────────────────

describe('getSellerAggregatedStats', () => {
  test('returns zeros when no items, orders, or reviews', async () => {
    itemCountMock.mockResolvedValue(0);
    orderCountMock.mockResolvedValue(0);
    reviewAggregateMock.mockResolvedValue({
      _avg: {},
      _count: 0,
    });

    const result = await getSellerAggregatedStats(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.on_sale_count).toBe(0);
      expect(result.value.completed_order_count).toBe(0);
      expect(result.value.avg_rating).toBe(0);
      expect(result.value.total_review_count).toBe(0);
    }
  });

  test('computes averages correctly with reviews', async () => {
    itemCountMock.mockResolvedValue(5);
    orderCountMock.mockResolvedValue(10);
    reviewAggregateMock.mockResolvedValue({
      _avg: {
        descriptionScore: 4,
        communicationScore: 5,
        fulfillmentScore: 3,
      },
      _count: 3,
    });

    const result = await getSellerAggregatedStats(2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.on_sale_count).toBe(5);
      expect(result.value.completed_order_count).toBe(10);
      // (4+5+3)/3 = 4.0
      expect(result.value.avg_rating).toBe(4.0);
      expect(result.value.avg_description_score).toBe(4.0);
      expect(result.value.avg_communication_score).toBe(5.0);
      expect(result.value.avg_fulfillment_score).toBe(3.0);
      expect(result.value.total_review_count).toBe(3);
    }
  });

  test('rounds average to 1 decimal', async () => {
    itemCountMock.mockResolvedValue(0);
    orderCountMock.mockResolvedValue(0);
    reviewAggregateMock.mockResolvedValue({
      _avg: {
        descriptionScore: 4.33333,
        communicationScore: 3.66667,
        fulfillmentScore: 4.88889,
      },
      _count: 5,
    });

    const result = await getSellerAggregatedStats(3);
    expect(result.ok).toBe(true);
    if (result.ok) {
      // (4.33 + 3.67 + 4.89)/3 = 4.3
      expect(result.value.avg_rating).toBe(4.3);
      expect(result.value.total_review_count).toBe(5);
    }
  });

  test('handles all 5 ratings', async () => {
    reviewAggregateMock.mockResolvedValue({
      _avg: {
        descriptionScore: 5,
        communicationScore: 5,
        fulfillmentScore: 5,
      },
      _count: 1,
    });

    const result = await getSellerAggregatedStats(4);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.avg_rating).toBe(5.0);
    }
  });

  test('handles all 1 ratings', async () => {
    reviewAggregateMock.mockResolvedValue({
      _avg: {
        descriptionScore: 1,
        communicationScore: 1,
        fulfillmentScore: 1,
      },
      _count: 2,
    });

    const result = await getSellerAggregatedStats(5);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.avg_rating).toBe(1.0);
    }
  });

  test('handles Prisma throw', async () => {
    reviewAggregateMock.mockRejectedValue(new Error('db down'));

    const result = await getSellerAggregatedStats(6);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('internal_error');
    }
  });
});

// ── getSellerPublicProfile ─────────────────────────────────────────────

describe('getSellerPublicProfile', () => {
  test('returns profile with stats when user exists', async () => {
    userFindUniqueMock.mockResolvedValue({
      id: 1,
      nickname: 'test_user',
      avatar: null,
      createdAt: new Date(1000000000000),
    });
    itemCountMock.mockResolvedValue(3);
    orderCountMock.mockResolvedValue(5);
    reviewAggregateMock.mockResolvedValue({
      _avg: { descriptionScore: 4, communicationScore: 4, fulfillmentScore: 4 },
      _count: 2,
    });

    const result = await getSellerPublicProfile(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.user_id).toBe(1);
      expect(result.value.nickname).toBe('test_user');
      expect(result.value.avatar).toBeNull();
      expect(result.value.stats.on_sale_count).toBe(3);
      expect(result.value.stats.completed_order_count).toBe(5);
      expect(result.value.stats.avg_rating).toBe(4.0);
    }
  });

  test('returns not_found when user does not exist', async () => {
    userFindUniqueMock.mockResolvedValue(null);

    const result = await getSellerPublicProfile(999);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('not_found');
    }
  });

  test('returns zero stats when stats query fails', async () => {
    userFindUniqueMock.mockResolvedValue({
      id: 2,
      nickname: 'stats_fail_user',
      avatar: null,
      createdAt: new Date(1000000000000),
    });
    reviewAggregateMock.mockRejectedValue(new Error('stats db down'));

    const result = await getSellerPublicProfile(2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.stats.on_sale_count).toBe(0);
      expect(result.value.stats.completed_order_count).toBe(0);
      expect(result.value.stats.avg_rating).toBe(0);
    }
  });
});
