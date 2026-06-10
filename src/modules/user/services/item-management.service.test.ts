import { beforeEach, describe, expect, mock, test } from 'bun:test';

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

await mock.module('../../../database/db-client', () => ({
  prisma: {
    item: {
      create: itemCreateMock,
      findUnique: itemFindUniqueMock,
      update: itemUpdateMock,
    },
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

const { publishItem, editItem } = await import('./item-management.service');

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

  test('rejects when the name contains a prohibited word, without hitting Prisma', async () => {
    const result = await publishItem(actor, { ...validPublishInput, name: 'BadWord 自行车' });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(itemCreateMock).not.toHaveBeenCalled();
    expect(ensureUserCanWriteMock).not.toHaveBeenCalled();
  });

  test('rejects when the description contains a Chinese prohibited word', async () => {
    const result = await publishItem(actor, {
      ...validPublishInput,
      description: '内容里夹了禁词混进来',
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(itemCreateMock).not.toHaveBeenCalled();
  });

  test('matching is case-insensitive', async () => {
    const result = await publishItem(actor, { ...validPublishInput, name: 'BADWORD 自行车' });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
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

  test('rejects when the new name contains a prohibited word, without hitting Prisma', async () => {
    const input: EditItemInput = { name: 'badword phone' };
    const result = await editItem(actor, itemId, input);

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(itemFindUniqueMock).not.toHaveBeenCalled();
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  test('rejects when the new description contains a prohibited word', async () => {
    const input: EditItemInput = { description: '描述里偷塞了禁词' };
    const result = await editItem(actor, itemId, input);

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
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
