import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { ItemId, UserId } from '../../../utils/ids';

const findFavoriteMock = mock((): Promise<{ id: number } | null> => Promise.resolve(null));
const upsertFavoriteMock = mock((): Promise<unknown> => Promise.resolve({}));
const deleteFavoritesMock = mock((): Promise<{ count: number }> => Promise.resolve({ count: 0 }));
const countFavoritesMock = mock((): Promise<number> => Promise.resolve(0));
const findFavoritesMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const findItemMock = mock(
  (): Promise<{ id: number; sellerId: number; status: string } | null> =>
    Promise.resolve({ id: 20, sellerId: 2, status: 'on_sale' }),
);
const findUserMock = mock(() =>
  Promise.resolve({ status: 'active', bannedUntil: null as Date | null }),
);
const getImageUrlMapMock = mock(() => Promise.resolve(new Map<number, string>()));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    itemFavorite: {
      findUnique: findFavoriteMock,
      upsert: upsertFavoriteMock,
      deleteMany: deleteFavoritesMock,
      count: countFavoritesMock,
      findMany: findFavoritesMock,
    },
    item: { findUnique: findItemMock },
    user: { findUnique: findUserMock },
  },
}));

await mock.module('./image.service', () => ({
  getImageUrlMap: getImageUrlMapMock,
}));

const { batchRemoveFavorites, favoriteItem, getFavoriteStatus, listFavorites, unfavoriteItem } =
  await import('./item-favorite.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: '用户',
  jwt: 'token',
  token: {
    sub: '1',
    role: 'guest',
    username: '用户',
    iss: 'test',
    aud: 'test',
    nbf: 0,
    exp: 9999999999,
    iat: 0,
  },
};
const itemId = 20 as ItemId;

beforeEach(() => {
  findFavoriteMock.mockClear();
  upsertFavoriteMock.mockClear();
  deleteFavoritesMock.mockClear();
  countFavoritesMock.mockClear();
  findFavoritesMock.mockClear();
  findItemMock.mockClear();
  findUserMock.mockClear();
  getImageUrlMapMock.mockClear();
  findFavoriteMock.mockImplementation(() => Promise.resolve(null));
  findItemMock.mockImplementation(() =>
    Promise.resolve({ id: 20, sellerId: 2, status: 'on_sale' }),
  );
  deleteFavoritesMock.mockImplementation(() => Promise.resolve({ count: 0 }));
  countFavoritesMock.mockImplementation(() => Promise.resolve(0));
  findFavoritesMock.mockImplementation(() => Promise.resolve([]));
  findUserMock.mockImplementation(() =>
    Promise.resolve({ status: 'active', bannedUntil: null as Date | null }),
  );
  getImageUrlMapMock.mockImplementation(() => Promise.resolve(new Map<number, string>()));
});

describe('getFavoriteStatus', () => {
  test('returns true when relation exists', async () => {
    findFavoriteMock.mockImplementation(() => Promise.resolve({ id: 1 }));
    expect(await getFavoriteStatus(actor, itemId)).toEqual({
      ok: true,
      value: { is_favorited: true },
    });
  });

  test('returns false when relation does not exist', async () => {
    expect(await getFavoriteStatus(actor, itemId)).toEqual({
      ok: true,
      value: { is_favorited: false },
    });
  });
});

describe('favoriteItem', () => {
  test('creates favorite idempotently', async () => {
    const result = await favoriteItem(actor, itemId);
    expect(result).toEqual({ ok: true, value: { item_id: 20, is_favorited: true } });
    expect(upsertFavoriteMock).toHaveBeenCalledWith({
      where: { userId_itemId: { userId: 1, itemId: 20 } },
      create: { userId: 1, itemId: 20 },
      update: {},
    });
  });

  test('rejects favoriting own item', async () => {
    findItemMock.mockImplementation(() =>
      Promise.resolve({ id: 20, sellerId: 1, status: 'on_sale' }),
    );
    expect(await favoriteItem(actor, itemId)).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('rejects hidden item', async () => {
    findItemMock.mockImplementation(() =>
      Promise.resolve({ id: 20, sellerId: 2, status: 'off_shelf' }),
    );
    expect(await favoriteItem(actor, itemId)).toEqual({ ok: false, error: 'not_found' });
  });

  test('allows guest but rejects banned user', async () => {
    findUserMock.mockImplementation(() =>
      Promise.resolve({ status: 'banned', bannedUntil: null as Date | null }),
    );
    expect(await favoriteItem(actor, itemId)).toEqual({ ok: false, error: 'forbidden' });
  });
});

describe('unfavoriteItem and batchRemoveFavorites', () => {
  test('unfavorite is idempotent', async () => {
    expect(await unfavoriteItem(actor, itemId)).toEqual({
      ok: true,
      value: { item_id: 20, is_favorited: false },
    });
  });

  test('batch removal deduplicates item ids', async () => {
    deleteFavoritesMock.mockImplementation(() => Promise.resolve({ count: 2 }));
    const result = await batchRemoveFavorites(actor, [20 as ItemId, 20 as ItemId, 21 as ItemId]);
    expect(result).toEqual({ ok: true, value: { removed_count: 2 } });
    expect(deleteFavoritesMock).toHaveBeenCalledWith({
      where: { userId: 1, itemId: { in: [20, 21] } },
    });
  });

  test('batch removal rejects empty input', async () => {
    expect(await batchRemoveFavorites(actor, [])).toEqual({ ok: false, error: 'invalid_params' });
  });
});

describe('listFavorites', () => {
  test('returns retained items with current status and full cover URL', async () => {
    countFavoritesMock.mockImplementation(() => Promise.resolve(1));
    findFavoritesMock.mockImplementation(() =>
      Promise.resolve([
        {
          createdAt: new Date('2026-06-11T00:00:00.000Z'),
          item: {
            id: 20,
            name: '已下架商品',
            price: 3500,
            imageIds: [9],
            status: 'off_shelf',
            sellerId: 2,
            seller: { nickname: '卖家' },
          },
        },
      ]),
    );
    getImageUrlMapMock.mockImplementation(() =>
      Promise.resolve(new Map([[9, 'https://cos.example/item.jpg']])),
    );

    const result = await listFavorites(actor, { page: 1, pageSize: 20, status: 'off_shelf' });
    expect(result).toEqual({
      ok: true,
      value: {
        list: [
          {
            item_id: 20,
            name: '已下架商品',
            price: '35.00',
            cover_image: 'https://cos.example/item.jpg',
            status: 'off_shelf',
            seller_id: 2,
            seller_nickname: '卖家',
            favorited_at: 1781136000,
          },
        ],
        pagination: { page: 1, page_size: 20, total: 1, total_pages: 1 },
      },
    });
  });

  test('maps trading filter to reserved and trading states', async () => {
    await listFavorites(actor, { page: 1, pageSize: 20, status: 'trading' });
    expect(countFavoritesMock).toHaveBeenCalledWith({
      where: { userId: 1, item: { status: { in: ['reserved', 'trading'] } } },
    });
  });
});
