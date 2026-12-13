// 评价服务测试 —— listMyReviews（分页功能）
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

const reviewCountMock = mock((): Promise<number> => Promise.resolve(0));
const reviewFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    review: {
      count: reviewCountMock,
      findMany: reviewFindManyMock,
    },
  },
}));

const { listMyReviews } = await import('./review.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'buyer',
  jwt: 'tok',
  token: { sub: '1', role: 'user', username: 'buyer' },
};

beforeEach(() => {
  reviewCountMock.mockReset();
  reviewFindManyMock.mockReset();
  reviewCountMock.mockImplementation(() => Promise.resolve(0));
  reviewFindManyMock.mockImplementation(() => Promise.resolve([]));
});

describe('listMyReviews', () => {
  test('returns empty paginated list by default', async () => {
    const result = await listMyReviews(actor, {});

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toEqual([]);
      expect(result.value.pagination.total).toBe(0);
      expect(result.value.pagination.page).toBe(1);
      expect(result.value.pagination.page_size).toBe(20);
    }
  });

  test('applies pagination from query', async () => {
    await listMyReviews(actor, { page: 2, pageSize: 10 });

    const args = (reviewFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as {
      skip?: number;
      take?: number;
      where?: { buyerId?: number };
    };
    expect(args?.skip).toBe(10);
    expect(args?.take).toBe(10);
    expect(args?.where?.buyerId).toBe(actor.userId);
  });

  test('uses page_size alias', async () => {
    await listMyReviews(actor, { page_size: 5 });

    const args = (reviewFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as {
      skip?: number;
      take?: number;
    };
    expect(args?.take).toBe(5);
  });

  test('returns mapped review DTOs', async () => {
    reviewCountMock.mockImplementation(() => Promise.resolve(1));
    reviewFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          id: 1,
          orderId: 42,
          buyerId: 1,
          sellerId: 5,
          descriptionScore: 5,
          communicationScore: 4,
          fulfillmentScore: 5,
          content: '很好',
          hiddenAt: null,
          createdAt: new Date('2026-01-01'),
        },
      ]),
    );

    const result = await listMyReviews(actor, {});

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toHaveLength(1);
      const review = result.value.list[0];
      expect(review?.review_id).toBe(1);
      expect(review?.description_score).toBe(5);
      expect(review?.hidden_at).toBeNull();
      expect(review?.content).toBe('很好');
      expect(result.value.pagination.total).toBe(1);
    }
  });

  test('Prisma throws → internal_error', async () => {
    reviewCountMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await listMyReviews(actor, {});

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
