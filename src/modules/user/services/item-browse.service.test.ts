import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { ItemId, UserId } from '../../../utils/ids';

process.env['APP_ENV'] = 'test';

interface ReviewAggregate {
  _count: number;
  _avg: {
    descriptionScore: number | null;
    communicationScore: number | null;
    fulfillmentScore: number | null;
  };
}

const emptyReviewAggregate: ReviewAggregate = {
  _count: 0,
  _avg: { descriptionScore: null, communicationScore: null, fulfillmentScore: null },
};

const itemCountMock = mock((): Promise<number> => Promise.resolve(0));
const itemFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const itemFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const reviewAggregateMock = mock(
  (): Promise<ReviewAggregate> => Promise.resolve(emptyReviewAggregate),
);
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    item: { count: itemCountMock, findMany: itemFindManyMock, findUnique: itemFindUniqueMock },
    review: { aggregate: reviewAggregateMock },
    order: { count: orderCountMock },
  },
}));

await mock.module('./image.service', () => ({
  getImageUrlMap: (): Promise<Map<number, string>> => Promise.resolve(new Map<number, string>()),
  getImageUrls: (): Promise<string[]> => Promise.resolve([]),
  validateOwnedImageIds: (): Promise<boolean> => Promise.resolve(true),
}));

const { browseItems, getItemDetailForBuyer } = await import('./item-browse.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'buyer',
  jwt: 'tok',
  token: { sub: '1', role: 'user', username: 'buyer' },
};

beforeEach(() => {
  [
    itemCountMock,
    itemFindManyMock,
    itemFindUniqueMock,
    reviewAggregateMock,
    orderCountMock,
  ].forEach((m) => m.mockReset());
  itemCountMock.mockImplementation(() => Promise.resolve(0));
  itemFindManyMock.mockImplementation(() => Promise.resolve([]));
  itemFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  reviewAggregateMock.mockImplementation(() => Promise.resolve(emptyReviewAggregate));
  orderCountMock.mockImplementation(() => Promise.resolve(0));
});

describe('browseItems', () => {
  test('returns empty paginated list by default', async () => {
    const result = await browseItems({ page: 1, pageSize: 20 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toEqual([]);
      expect(result.value.pagination.total).toBe(0);
    }
  });

  test('applies category filter', async () => {
    await browseItems({ page: 1, pageSize: 20, category: '电子' });
    const whereArg = (itemFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { where?: { category?: string } }
      | undefined;
    expect(whereArg?.where?.category).toBe('电子');
  });

  test('applies keyword filter with OR', async () => {
    await browseItems({ page: 1, pageSize: 20, keyword: '自行车' });
    const whereArg = (itemFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | {
          where?: { OR?: { name?: { contains: string } }[] };
        }
      | undefined;
    expect(whereArg?.where?.OR).toBeDefined();
    expect(whereArg?.where?.OR).toHaveLength(2);
  });

  test('applies price range (string input → cents int filter)', async () => {
    await browseItems({ page: 1, pageSize: 20, minPrice: '10.00', maxPrice: '100.00' });
    const whereArg = (itemFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | {
          where?: { price?: { gte?: number; lte?: number } };
        }
      | undefined;
    expect(whereArg?.where?.price?.gte).toBe(1000);
    expect(whereArg?.where?.price?.lte).toBe(10000);
  });

  test('applies sort newest (default)', async () => {
    await browseItems({ page: 1, pageSize: 20, sort: 'newest' });
    const orderBy = (itemFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { orderBy?: { createdAt?: string } }
      | undefined;
    expect(orderBy?.orderBy?.createdAt).toBe('desc');
  });

  test('applies sort price_asc', async () => {
    // 默认 feed='recommend' 自带排序、忽略 sort;price_asc 仅在普通浏览(feed='plain')下生效
    await browseItems({ page: 1, pageSize: 20, sort: 'price_asc' }, { feed: 'plain' });
    const orderBy = (itemFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { orderBy?: { price?: string } }
      | undefined;
    expect(orderBy?.orderBy?.price).toBe('asc');
  });

  test('applies trade locations filter', async () => {
    await browseItems({ page: 1, pageSize: 20, tradeLocations: ['east_campus', 'online'] });
    const whereArg = (itemFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | {
          where?: { tradeLocations?: { hasSome?: string[] } };
        }
      | undefined;
    expect(whereArg?.where?.tradeLocations?.hasSome).toEqual(['east_campus', 'online']);
  });

  test('invalid minPrice → invalid_params', async () => {
    const result = await browseItems({ page: 1, pageSize: 20, minPrice: 'abc' });
    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('invalid maxPrice → invalid_params', async () => {
    const result = await browseItems({ page: 1, pageSize: 20, maxPrice: 'not_a_price' });
    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('returns internal_error when Prisma throws', async () => {
    // feed='plain' 时 count 在关键路径上;recommend/冷启动会吞掉异常回退,无法触发 internal_error
    itemCountMock.mockImplementation(() => Promise.reject(new Error('db down')));
    const result = await browseItems({ page: 1, pageSize: 20 }, { feed: 'plain' });
    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });

  test('returns mapped list items', async () => {
    itemCountMock.mockImplementation(() => Promise.resolve(1));
    itemFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          id: 1,
          name: '自行车',
          category: '运动',
          condition: 'brand_new',
          price: 39900,
          tradeLocations: ['east_campus'],
          imageIds: [],
          sellerId: 2,
          createdAt: new Date('2026-01-01'),
          seller: { nickname: '卖家' },
        },
      ]),
    );
    const result = await browseItems({ page: 1, pageSize: 20 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toHaveLength(1);
      expect(result.value.list[0]?.name).toBe('自行车');
      expect(result.value.list[0]?.price).toBe('399.00');
      expect(result.value.list[0]?.seller_nickname).toBe('卖家');
    }
  });
});

describe('getItemDetailForBuyer', () => {
  const itemId = 1 as ItemId;

  test('item not found → not_found', async () => {
    const result = await getItemDetailForBuyer(itemId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('item with non-visible status → not_found', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending_review' }),
    );
    const result = await getItemDetailForBuyer(itemId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('on_sale item returns detail without seller contact', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        id: 1,
        name: 'bike',
        category: 'sport',
        condition: 'brand_new',
        price: 29900,
        description: 'good',
        tradeLocations: [],
        imageIds: [],
        status: 'on_sale',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        seller: { id: 2, nickname: 'Bob', avatar: null, contact: 'wechat:bob' },
        orders: [],
      }),
    );
    const result = await getItemDetailForBuyer(itemId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('on_sale');
      expect(result.value.seller.contact).toBeNull();
    }
  });

  test('trading item with buyer order shows contact', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        id: 1,
        name: 'bike',
        category: 'sport',
        condition: 'brand_new',
        price: 29900,
        description: 'good',
        tradeLocations: [],
        imageIds: [],
        status: 'trading',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        seller: { id: 2, nickname: 'Bob', avatar: null, contact: 'wechat:bob' },
        orders: [{ id: 1 }],
      }),
    );
    const result = await getItemDetailForBuyer(itemId, actor);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.seller.contact).toBe('wechat:bob');
    }
  });

  test('returns internal_error when Prisma throws', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.reject(new Error('db down')));
    const result = await getItemDetailForBuyer(itemId);
    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
