import { afterAll, describe, expect, test } from 'bun:test';

import { buildTestApp, makeCall, resetDatabaseSync, type CallFn } from './support/api-client';
import { loginMockUser } from './support/fixtures';

process.env['APP_ENV'] = 'test';

resetDatabaseSync();

const app = await buildTestApp();
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');

const buyer = await loginMockUser(call, 'favorite_buyer');
const seller = await loginMockUser(call, 'favorite_seller');
const item = await prisma.item.create({
  data: {
    sellerId: seller.userId,
    name: '收藏测试商品',
    category: '教材',
    condition: 'brand_new',
    price: 2000,
    description: '收藏接口集成测试',
    tradeLocations: ['east_campus'],
    imageIds: [],
    status: 'on_sale',
  },
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('item favorites', () => {
  test('supports favorite lifecycle, retained status and batch removal', async () => {
    const created = await call<{ item_id: number; is_favorited: boolean }>(
      'POST',
      `/user/items/${String(item.id)}/favorite`,
      { token: buyer.jwt },
    );
    expect(created.status).toBe(200);
    expect(created.body.data.is_favorited).toBe(true);

    const status = await call<{ is_favorited: boolean }>(
      'GET',
      `/user/items/${String(item.id)}/favorite`,
      { token: buyer.jwt },
    );
    expect(status.body.data.is_favorited).toBe(true);

    const list = await call<{ list: { item_id: number; status: string }[] }>(
      'GET',
      '/user/favorites?status=on_sale',
      { token: buyer.jwt },
    );
    expect(list.body.data.list).toHaveLength(1);
    expect(list.body.data.list[0]).toMatchObject({ item_id: item.id, status: 'on_sale' });

    await prisma.item.update({ where: { id: item.id }, data: { status: 'off_shelf' } });
    const offShelfList = await call<{ list: { item_id: number; status: string }[] }>(
      'GET',
      '/user/favorites?status=off_shelf',
      { token: buyer.jwt },
    );
    expect(offShelfList.body.data.list).toHaveLength(1);
    expect(offShelfList.body.data.list[0]).toMatchObject({
      item_id: item.id,
      status: 'off_shelf',
    });

    await prisma.item.update({ where: { id: item.id }, data: { status: 'on_sale' } });
    const ownFavorite = await call('POST', `/user/items/${String(item.id)}/favorite`, {
      token: seller.jwt,
    });
    expect(ownFavorite.status).toBe(400);

    const removed = await call<{ removed_count: number }>('POST', '/user/favorites/batch-remove', {
      token: buyer.jwt,
      body: { item_ids: [item.id, item.id] },
    });
    expect(removed.status).toBe(200);
    expect(removed.body.data.removed_count).toBe(1);

    const removedStatus = await call<{ is_favorited: boolean }>(
      'GET',
      `/user/items/${String(item.id)}/favorite`,
      { token: buyer.jwt },
    );
    expect(removedStatus.body.data.is_favorited).toBe(false);
  });
});
