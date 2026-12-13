import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { Prisma } from '../../../database/schema/client';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { ItemId, UserId } from '../../../utils/ids';
import type { PublishItemInput, EditItemInput } from '../dto';

process.env['APP_ENV'] = 'test';

await mock.module('../../../config/prohibited-words', () => ({
  PROHIBITED_WORDS: ['hello', 'forbiddenword', 'badword', '禁词', ''] as const,
}));

const itemCreateMock = mock(
  (): Promise<{ id: number; status: 'pending_review'; createdAt: Date }> =>
    Promise.resolve({
      id: 42,
      status: 'pending_review',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }),
);
const itemFindUniqueMock = mock(
  (): Promise<{
    id: number;
    sellerId: number;
    status: 'pending_review' | 'on_sale' | 'off_shelf';
  } | null> => Promise.resolve({ id: 42, sellerId: 1, status: 'pending_review' }),
);
const itemUpdateMock = mock(
  (): Promise<{ id: number; status: string }> =>
    Promise.resolve({ id: 42, status: 'pending_review' }),
);

// 事务内 mock（供 changeItemPrice 使用）
const txItemFindUniqueMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));
const txItemUpdateMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));
const txOrderFindFirstMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));
const txOrderUpdateMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));

const txClient = {
  item: {
    findUnique: txItemFindUniqueMock,
    update: txItemUpdateMock,
  },
  order: {
    findFirst: txOrderFindFirstMock,
    update: txOrderUpdateMock,
  },
};

const transactionMock = mock(
  <T>(fn: (tx: typeof txClient) => Promise<T>): Promise<T> => fn(txClient),
);

const bannedKeywordFindManyMock = mock(
  (): Promise<{ keyword: string }[]> =>
    Promise.resolve([
      { keyword: 'hello' },
      { keyword: 'forbiddenword' },
      { keyword: 'badword' },
      { keyword: '禁词' },
    ]),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    item: {
      create: itemCreateMock,
      findUnique: itemFindUniqueMock,
      update: itemUpdateMock,
    },
    bannedKeyword: {
      findMany: bannedKeywordFindManyMock,
    },
    $transaction: transactionMock,
  },
}));

const ensureUserCanWriteMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('./user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

const validateOwnedImageIdsMock = mock((): Promise<boolean> => Promise.resolve(true));

await mock.module('./image.service', () => ({
  getImageUrlMap: (imageIds: number[]): Promise<Map<number, string>> =>
    Promise.resolve(
      new Map(imageIds.map((imageId) => [imageId, `/api/v1/image/${String(imageId)}`])),
    ),
  getImageUrls: (imageIds: number[]): Promise<string[]> =>
    Promise.resolve(imageIds.map((imageId) => `/api/v1/image/${String(imageId)}`)),
  validateOwnedImageIds: validateOwnedImageIdsMock,
}));

const { publishItem, editItem, changeItemPrice } = await import('./item-management.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: {
    sub: '1',
    role: 'user',
    username: 'tester',
  },
};

const validPublishInput: PublishItemInput = {
  name: '九成新自行车',
  category: '运动',
  condition: 'brand_new',
  price: '399.00',
  description: '代步用，无暗病。',
  image_ids: [1],
  trade_locations: ['east_campus'],
};

beforeEach(() => {
  itemCreateMock.mockClear();
  itemFindUniqueMock.mockClear();
  itemUpdateMock.mockClear();
  ensureUserCanWriteMock.mockClear();
  validateOwnedImageIdsMock.mockClear();
  validateOwnedImageIdsMock.mockImplementation(() => Promise.resolve(true));
  txItemFindUniqueMock.mockReset();
  txItemUpdateMock.mockReset();
  txOrderFindFirstMock.mockReset();
  txOrderUpdateMock.mockReset();
  transactionMock.mockClear();
  txItemFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  txItemUpdateMock.mockImplementation(() => Promise.resolve({}));
  txOrderFindFirstMock.mockImplementation(() => Promise.resolve(null));
  txOrderUpdateMock.mockImplementation(() => Promise.resolve({}));
});

describe('publishItem', () => {
  test('persists the item and returns ok when no prohibited words appear', async () => {
    const result = await publishItem(actor, validPublishInput);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.item_id).toBe(42);
      expect(result.value.status).toBe('pending_review');
    }
    expect(itemCreateMock).toHaveBeenCalledTimes(1);
  });

  test('rejects when the name contains a prohibited word', async () => {
    const result = await publishItem(actor, { ...validPublishInput, name: 'BadWord 自行车' });

    expect(result).toEqual({ ok: false, error: 'content_blocked' });
    expect(itemCreateMock).not.toHaveBeenCalled();
    expect(ensureUserCanWriteMock).not.toHaveBeenCalled();
  });

  test('rejects when the description contains a Chinese prohibited word', async () => {
    const result = await publishItem(actor, {
      ...validPublishInput,
      description: '内容里夹了禁词混进来',
    });

    expect(result).toEqual({ ok: false, error: 'content_blocked' });
    expect(itemCreateMock).not.toHaveBeenCalled();
  });

  test('matching is case-insensitive', async () => {
    const result = await publishItem(actor, { ...validPublishInput, name: 'BADWORD 自行车' });

    expect(result).toEqual({ ok: false, error: 'content_blocked' });
    expect(itemCreateMock).not.toHaveBeenCalled();
  });

  test('rejects when image ids are not owned by the seller', async () => {
    validateOwnedImageIdsMock.mockImplementation(() => Promise.resolve(false));

    const result = await publishItem(actor, validPublishInput);

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(itemCreateMock).not.toHaveBeenCalled();
  });
});

describe('editItem', () => {
  const itemId = 42 as ItemId;

  test('updates the item when no fields contain prohibited words', async () => {
    const input: EditItemInput = { description: '更新后的描述，无问题。' };
    const result = await editItem(actor, itemId, input);

    expect(result.ok).toBe(true);
    expect(itemUpdateMock).toHaveBeenCalledTimes(1);
  });

  test('rejects when the new name contains a prohibited word', async () => {
    const input: EditItemInput = { name: 'badword phone' };
    const result = await editItem(actor, itemId, input);

    expect(result).toEqual({ ok: false, error: 'content_blocked' });
    expect(itemFindUniqueMock).not.toHaveBeenCalled();
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  test('rejects when the new description contains a prohibited word', async () => {
    const input: EditItemInput = { description: '描述里偷塞了禁词' };
    const result = await editItem(actor, itemId, input);

    expect(result).toEqual({ ok: false, error: 'content_blocked' });
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  test('does not run prohibited check on fields that were not provided (e.g. price-only edit)', async () => {
    const input: EditItemInput = { price: '199.00' };
    const result = await editItem(actor, itemId, input);

    expect(result.ok).toBe(true);
    expect(itemUpdateMock).toHaveBeenCalledTimes(1);
  });

  test('rejects edit when replacement image ids are not owned by seller', async () => {
    validateOwnedImageIdsMock.mockImplementation(() => Promise.resolve(false));

    const result = await editItem(actor, itemId, { image_ids: [2] });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });
});

// ─── changeItemPrice ──────────────────────────────────────────────────

describe('changeItemPrice', () => {
  const itemId = 42 as ItemId;

  test('item not found → not_found', async () => {
    const result = await changeItemPrice(actor, itemId, '199.00');

    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor not seller → forbidden', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 999, status: 'on_sale' }),
    );

    const result = await changeItemPrice(actor, itemId, '199.00');

    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('item not in editable status → conflict', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 1, status: 'trading' }),
    );

    const result = await changeItemPrice(actor, itemId, '199.00');

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('on_sale item → price updated, order fields null', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 1, status: 'on_sale' }),
    );
    let updateArgs: unknown;
    txItemUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });

    const result = await changeItemPrice(actor, itemId, '199.00');

    expect(result).toEqual({
      ok: true,
      value: { item_id: 42, item_price: '199.00', order_id: null, order_price: null },
    });
    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['price']).toBe(19900);
    // on_sale 不会查 order
    expect(txOrderFindFirstMock).not.toHaveBeenCalled();
  });

  test('reserved item with pending_payment order → syncs order price', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 1, status: 'reserved' }),
    );
    txOrderFindFirstMock.mockImplementation(() => Promise.resolve({ id: 77 }));

    const result = await changeItemPrice(actor, itemId, '150.00');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.item_price).toBe('150.00');
      expect(result.value.order_id).toBe(77);
      expect(result.value.order_price).toBe('150.00');
    }
    expect(txOrderUpdateMock).toHaveBeenCalledTimes(1);
  });

  test('reserved item without pending_payment order → only item updated', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 1, status: 'reserved' }),
    );

    const result = await changeItemPrice(actor, itemId, '99.00');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.order_id).toBeNull();
      expect(result.value.order_price).toBeNull();
    }
    expect(txOrderFindFirstMock).toHaveBeenCalledTimes(1);
    expect(txOrderUpdateMock).not.toHaveBeenCalled();
  });

  test('P2034 serialization failure → conflict', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 1, status: 'on_sale' }),
    );
    // 模拟事务抛出 P2034 错误
    const p2034Error = new Prisma.PrismaClientKnownRequestError('P2034', {
      code: 'P2034',
      clientVersion: '7.8.0',
    });
    transactionMock.mockImplementation(() => Promise.reject(p2034Error));

    const result = await changeItemPrice(actor, itemId, '199.00');

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('other Prisma error → internal_error', async () => {
    txItemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, sellerId: 1, status: 'on_sale' }),
    );
    // 模拟事务抛出非 P2034 错误
    transactionMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await changeItemPrice(actor, itemId, '199.00');

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
