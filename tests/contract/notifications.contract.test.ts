/**
 * SystemNotification 端点契约测试。
 * 验证 listNotifications 返回的 DTO 包含前端 NotificationItem 期望的全部字段。
 * 不连接数据库（mock Prisma）。
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { UserId } from '../../src/utils/ids';
import type { AuthenticatedUser } from '../../src/middleware/auth-user';
import { SYSTEM_NOTIFICATION_SHAPE, missingFields } from './shapes';

// ── Mock Prisma ──────────────────────────────────────────────────────
const mockNotification = {
  id: 1,
  event: 'item_approved',
  content: '你的商品已通过审核，已上架',
  itemId: 10,
  readAt: null as Date | null,
  createdAt: new Date('2026-06-20T00:00:00Z'),
};

const findManyMock = mock(
  (): Promise<(typeof mockNotification)[]> => Promise.resolve([mockNotification]),
);
const countMock = mock((): Promise<number> => Promise.resolve(1));

await mock.module('../../src/database/db-client', () => ({
  prisma: {
    systemNotification: {
      findMany: findManyMock,
      count: countMock,
    },
  },
}));

const { listNotifications } = await import('../../src/modules/user/services/notification.service');

const actor: AuthenticatedUser = {
  userId: 2 as UserId,
  nickname: 'seller',
  jwt: 'fake.jwt',
  token: { sub: '2', role: 'user', username: 'seller' },
};

beforeEach(() => {
  findManyMock.mockClear();
  countMock.mockClear();
});

// ── Tests ───────────────────────────────────────────────────────────
describe('Notification 契约：GET /user/notifications', () => {
  test('列表项包含前端 NotificationItem 全部字段', async () => {
    const result = await listNotifications(actor, { page: 1, pageSize: 20 });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.list.length).toBeGreaterThan(0);
    const first = result.value.list[0] as unknown as Record<string, unknown>;
    expect(missingFields(first, SYSTEM_NOTIFICATION_SHAPE)).toEqual([]);
  });

  test('readAt 为 null 时 is_read 为 false', async () => {
    const result = await listNotifications(actor, { page: 1, pageSize: 20 });
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.list[0]?.is_read).toBe(false);
  });

  test('readAt 非空时 is_read 为 true', async () => {
    findManyMock.mockResolvedValueOnce([{ ...mockNotification, readAt: new Date() }]);
    const result = await listNotifications(actor, { page: 1, pageSize: 20 });
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.list[0]?.is_read).toBe(true);
  });

  test('包含分页信息', async () => {
    const result = await listNotifications(actor, { page: 1, pageSize: 20 });
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.pagination).toMatchObject({ page: 1, total: 1 });
  });
});
