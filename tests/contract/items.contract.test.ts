/**
 * Item 端点契约测试。
 *
 * 验证 browseItems / getMyItemDetail 返回的 DTO
 * 包含前端 ItemSummary / ItemDetail 类型期望的全部字段。
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { ItemId, UserId } from '../../src/utils/ids';
import type { AuthenticatedUser } from '../../src/middleware/auth-user';
import { ITEM_SUMMARY_SHAPE, ITEM_DETAIL_SHAPE, missingFields } from './shapes';

// ── Mock Prisma ──────────────────────────────────────────────────────

const mockItem = {
  id: 1,
  name: '测试教材',
  category: '教材',
  condition: 'brand_new' as const,
  price: 1850n, // BigDecimal
  description: '一本测试教材',
  tradeLocations: ['east_campus', 'online'],
  imageIds: [1],
  status: 'on_sale' as const,
  offShelfReason: null,
  offShelfPreviousStatus: null,
  createdAt: new Date('2025-06-01'),
  updatedAt: new Date('2025-06-01'),
  sellerId: 2,
  reviewedByAdminId: null,
  templateFields: null,
  customFields: null,
  seller: { id: 2, nickname: '周同学', avatar: null, contact: null },
  orders: [],
};

const itemFindManyMock = mock((): Promise<(typeof mockItem)[]> => Promise.resolve([mockItem]));
const itemCountMock = mock((): Promise<number> => Promise.resolve(1));
const itemFindUniqueMock = mock((): Promise<typeof mockItem | null> => Promise.resolve(mockItem));

await mock.module('../../src/database/db-client', () => ({
  prisma: {
    item: {
      findMany: itemFindManyMock,
      findUnique: itemFindUniqueMock,
      count: itemCountMock,
    },
  },
}));

// Mock image URL service
await mock.module('../../src/modules/user/services/image.service', () => ({
  getImageUrlMap: mock(
    (): Promise<Map<number, string>> =>
      Promise.resolve(new Map([[1, 'https://cos.example.com/item1.jpg']])),
  ),
  getImageUrls: mock(
    (): Promise<string[]> => Promise.resolve(['https://cos.example.com/item1.jpg']),
  ),
  createImageUploadPolicy: mock(() => Promise.resolve({})),
  confirmUploadedImage: mock(() => Promise.resolve({})),
  getImage: mock(() => Promise.resolve(null)),
  buildImageUrl: mock(() => ''),
  validateOwnedImageIds: mock(() => Promise.resolve({ ok: true, value: undefined })),
  validateOwnedProfileAvatarImageId: mock(() => Promise.resolve(true)),
}));

const { browseItems } = await import('../../src/modules/user/services/item-browse.service');
const { getMyItemDetail } = await import('../../src/modules/user/services/item-management.service');

beforeEach(() => {
  itemFindManyMock.mockClear();
  itemCountMock.mockClear();
  itemFindUniqueMock.mockClear();
});

// ── Tests ───────────────────────────────────────────────────────────

describe('Item 契约：GET /user/items (browse)', () => {
  test('列表项包含前端 ItemSummary 全部字段', async () => {
    const result = await browseItems({ sort: 'newest', page: 1, pageSize: 20 });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.list.length).toBeGreaterThan(0);
    const first = result.value.list[0] as unknown as Record<string, unknown>;

    const missing = missingFields(first, ITEM_SUMMARY_SHAPE);
    expect(missing).toEqual([]);
  });
});

describe('Item 契约：GET /user/my/items/:id (卖家商品详情)', () => {
  test('详情包含前端 ItemDetail 全部字段（含 off_shelf_reason）', async () => {
    const seller: AuthenticatedUser = {
      userId: 2 as UserId,
      nickname: 'seller',
      jwt: 'fake.jwt',
      token: { sub: '2', role: 'user', username: 'seller' },
    };
    const result = await getMyItemDetail(seller, 1 as ItemId);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    const value = result.value as unknown as Record<string, unknown>;
    const missing = missingFields(value, ITEM_DETAIL_SHAPE);
    expect(missing).toEqual([]);
  });
});
