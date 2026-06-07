import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

const itemCountMock = mock((): Promise<number> => Promise.resolve(0));
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));
const orderFindManyMock = mock((): Promise<{ item: { price: unknown } }[]> => Promise.resolve([]));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    item: { count: itemCountMock },
    order: { count: orderCountMock, findMany: orderFindManyMock },
  },
}));

const { getSellerStatistics } = await import('./seller-statistics.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '1', role: 'user', username: 'tester' },
};

beforeEach(() => {
  itemCountMock.mockReset();
  orderCountMock.mockReset();
  orderFindManyMock.mockReset();
  itemCountMock.mockImplementation(() => Promise.resolve(0));
  orderCountMock.mockImplementation(() => Promise.resolve(0));
  orderFindManyMock.mockImplementation(() => Promise.resolve([]));
});

describe('getSellerStatistics', () => {
  test('returns all-zero snapshot when seller has nothing', async () => {
    const result = await getSellerStatistics(actor);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        on_sale_count: 0,
        off_shelf_count: 0,
        completed_order_count: 0,
        total_gmv: 0,
        in_progress_order_count: 0,
      });
    }
  });

  test('counts on_sale and off_shelf items separately by status filter', async () => {
    const seenStatuses: unknown[] = [];
    itemCountMock.mockImplementation(((args: { where?: { status?: unknown } }) => {
      seenStatuses.push(args.where?.status);
      return Promise.resolve(args.where?.status === 'on_sale' ? 5 : 2);
    }) as never);

    const result = await getSellerStatistics(actor);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.on_sale_count).toBe(5);
      expect(result.value.off_shelf_count).toBe(2);
    }
    expect(seenStatuses).toContain('on_sale');
    expect(seenStatuses).toContain('off_shelf');
  });

  test('in_progress_order_count combines pending_payment and escrowed', async () => {
    let inProgressArgs: { where?: { status?: unknown } } | undefined;
    orderCountMock.mockImplementation(((args: { where?: { status?: unknown } }) => {
      const status = args.where?.status;
      if (status === 'completed') {
        return Promise.resolve(8);
      }
      inProgressArgs = args;
      return Promise.resolve(3);
    }) as never);

    const result = await getSellerStatistics(actor);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.completed_order_count).toBe(8);
      expect(result.value.in_progress_order_count).toBe(3);
    }
    expect(inProgressArgs?.where?.status).toEqual({ in: ['pending_payment', 'escrowed'] });
  });

  test('sums GMV across completed orders, converting Decimal to number', async () => {
    orderFindManyMock.mockImplementation(() =>
      Promise.resolve([
        { item: { price: '199.99' } },
        { item: { price: 50 } },
        { item: { price: '0.01' } },
      ]),
    );

    const result = await getSellerStatistics(actor);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.total_gmv).toBeCloseTo(250, 5);
    }
  });

  test('returns internal_error when Prisma throws', async () => {
    orderFindManyMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await getSellerStatistics(actor);

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
