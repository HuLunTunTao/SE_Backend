// 管理员商品审核服务测试 —— offShelfItem / restoreItem
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { AdminId, ItemId } from '../../../utils/ids';

const itemFindUniqueMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));
const itemUpdateMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));
const systemNotificationCreateMock = mock(
  (_args?: unknown): Promise<unknown> => Promise.resolve({}),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    item: {
      findUnique: itemFindUniqueMock,
      update: itemUpdateMock,
      count: mock((): Promise<number> => Promise.resolve(0)),
      findMany: mock((): Promise<unknown[]> => Promise.resolve([])),
    },
    systemNotification: {
      create: systemNotificationCreateMock,
    },
  },
}));

const writeLogMock = mock((): Promise<void> => Promise.resolve());

await mock.module('./operation-log.service', () => ({
  writeLog: writeLogMock,
}));

await mock.module('../../user/services/image.service', () => ({
  getImageUrls: mock((): Promise<string[]> => Promise.resolve([])),
}));

const { offShelfItem, restoreItem } = await import('./item-moderation.service');

const admin: AuthenticatedAdmin = {
  adminId: 1 as AdminId,
  username: 'admin',
  jwt: 'tok',
  token: { sub: '1', role: 'admin', username: 'admin' },
};

beforeEach(() => {
  itemFindUniqueMock.mockReset();
  itemUpdateMock.mockReset();
  writeLogMock.mockReset();
  systemNotificationCreateMock.mockReset();
  itemFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  itemUpdateMock.mockImplementation(() => Promise.resolve({}));
  systemNotificationCreateMock.mockImplementation(() => Promise.resolve({}));
});

// ─── offShelfItem ─────────────────────────────────────────────────────

describe('offShelfItem', () => {
  const itemId = 100 as ItemId;

  test('下架后向卖家写入系统通知（item_off_shelf），不再走私聊会话', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'on_sale', sellerId: 200 }),
    );

    await offShelfItem(admin, itemId, {});

    // createSystemNotification 在 offShelfItem 返回前已同步触发 prisma.systemNotification.create
    expect(systemNotificationCreateMock).toHaveBeenCalledTimes(1);
    const createArg = systemNotificationCreateMock.mock.calls[0]?.[0] as {
      data?: { recipientId?: number; event?: string; itemId?: number };
    };
    expect(createArg?.data?.recipientId).toBe(200); // 收件人=卖家，不是 adminId
    expect(createArg?.data?.event).toBe('item_off_shelf');
    expect(createArg?.data?.itemId).toBe(100);
  });

  test('writes admin_violation reason and offShelfPreviousStatus for on_sale item', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100, status: 'on_sale' }));
    let updateArgs: unknown;
    itemUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });

    const result = await offShelfItem(admin, itemId, {});

    expect(result).toEqual({ ok: true, value: undefined });
    expect(writeLogMock).toHaveBeenCalledTimes(1);
    expect(itemUpdateMock).toHaveBeenCalledTimes(1);

    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['status']).toBe('off_shelf');
    expect(args?.data?.['offShelfReason']).toBe('admin_violation');
    expect(args?.data?.['offShelfPreviousStatus']).toBe('on_sale');
  });

  test('writes offShelfPreviousStatus for trading item', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100, status: 'trading' }));
    let updateArgs: unknown;
    itemUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });

    const result = await offShelfItem(admin, itemId, {});

    expect(result).toEqual({ ok: true, value: undefined });
    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['status']).toBe('off_shelf');
    expect(args?.data?.['offShelfPreviousStatus']).toBe('trading');
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('passes reason to writeLog meta when provided', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100, status: 'on_sale' }));

    await offShelfItem(admin, itemId, { reason: '违规商品' });

    expect(writeLogMock).toHaveBeenCalledTimes(1);
    const calls = writeLogMock.mock.calls as unknown as [{ meta?: { reason?: string } }][];
    expect(calls[0]?.[0]?.meta?.reason).toBe('违规商品');
  });

  test('item not found → not_found', async () => {
    const result = await offShelfItem(admin, itemId, {});

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  test('already off_shelf → conflict', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100, status: 'off_shelf' }));

    const result = await offShelfItem(admin, itemId, {});

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  test('pending_review item → conflict', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'pending_review' }),
    );

    const result = await offShelfItem(admin, itemId, {});

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('sold item → conflict', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100, status: 'sold' }));

    const result = await offShelfItem(admin, itemId, {});

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });
});

// ─── restoreItem ──────────────────────────────────────────────────────

describe('restoreItem', () => {
  const itemId = 200 as ItemId;

  test('normal restore: off_shelf → on_sale when previous status was on_sale', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 200, status: 'off_shelf', offShelfPreviousStatus: 'on_sale' }),
    );
    let updateArgs: unknown;
    itemUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });

    const result = await restoreItem(admin, itemId);

    expect(result).toEqual({ ok: true, value: undefined });
    expect(itemUpdateMock).toHaveBeenCalledTimes(1);
    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['status']).toBe('on_sale');
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('sold restore: offShelfPreviousStatus is sold → restore to sold', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 200, status: 'off_shelf', offShelfPreviousStatus: 'sold' }),
    );
    let updateArgs: unknown;
    itemUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });

    const result = await restoreItem(admin, itemId);

    expect(result).toEqual({ ok: true, value: undefined });
    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['status']).toBe('sold');
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('item not found → not_found', async () => {
    const result = await restoreItem(admin, itemId);

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });

  test('item not off_shelf → conflict', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 200, status: 'on_sale', offShelfPreviousStatus: null }),
    );

    const result = await restoreItem(admin, itemId);

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(itemUpdateMock).not.toHaveBeenCalled();
  });
});
