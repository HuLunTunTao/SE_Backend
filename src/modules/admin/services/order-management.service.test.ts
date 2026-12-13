// 管理员订单管理服务测试 —— closeOrder
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { AdminId, OrderId } from '../../../utils/ids';

const orderFindUniqueMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));
const orderUpdateMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));
// 关闭 pending_payment 订单时,service 会调用 prisma.item.update 恢复商品 reserved → on_sale
const itemUpdateMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    order: {
      findUnique: orderFindUniqueMock,
      update: orderUpdateMock,
      count: mock((): Promise<number> => Promise.resolve(0)),
      findMany: mock((): Promise<unknown[]> => Promise.resolve([])),
    },
    item: {
      update: itemUpdateMock,
    },
  },
}));

const writeLogMock = mock((): Promise<void> => Promise.resolve());

await mock.module('./operation-log.service', () => ({
  writeLog: writeLogMock,
}));

const { closeOrder } = await import('./order-management.service');

const admin: AuthenticatedAdmin = {
  adminId: 1 as AdminId,
  username: 'admin',
  jwt: 'tok',
  token: { sub: '1', role: 'admin', username: 'admin' },
};

beforeEach(() => {
  orderFindUniqueMock.mockReset();
  orderUpdateMock.mockReset();
  itemUpdateMock.mockReset();
  writeLogMock.mockReset();
  orderFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  orderUpdateMock.mockImplementation(() => Promise.resolve({}));
  itemUpdateMock.mockImplementation(() => Promise.resolve({}));
});

// ─── closeOrder ───────────────────────────────────────────────────────

describe('closeOrder', () => {
  const orderId = 1 as OrderId;

  test('pending_payment order → close success', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending_payment', itemId: 7 }),
    );
    let updateArgs: unknown;
    orderUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });
    let itemArgs: unknown;
    itemUpdateMock.mockImplementation((args) => {
      itemArgs = args;
      return Promise.resolve({});
    });

    const result = await closeOrder(admin, orderId, { reason: '违规订单' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(orderUpdateMock).toHaveBeenCalledTimes(1);
    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['status']).toBe('closed');
    expect(args?.data?.['endReason']).toBe('违规订单');
    expect(args?.data?.['closedByAdminId']).toBe(admin.adminId);
    // 关闭 pending_payment 订单后商品 reserved → on_sale(Spec 04 §277 / §217)
    expect(itemUpdateMock).toHaveBeenCalledTimes(1);
    const item = itemArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(item?.where?.id).toBe(7);
    expect(item?.data?.['status']).toBe('on_sale');
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('disputed order → close success (admin intervention)', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'disputed', itemId: 7 }),
    );
    let updateArgs: unknown;
    orderUpdateMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({});
    });

    const result = await closeOrder(admin, orderId, { reason: '争议处理完毕' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(orderUpdateMock).toHaveBeenCalledTimes(1);
    const args = updateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(args?.data?.['status']).toBe('closed');
    // 争议订单关闭时商品保持 trading,不恢复在售(Spec 04 §233)
    expect(itemUpdateMock).not.toHaveBeenCalled();
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('escrowed order → conflict (only pending_payment allowed)', async () => {
    orderFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 1, status: 'escrowed' }));

    const result = await closeOrder(admin, orderId, { reason: 'x' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(orderUpdateMock).not.toHaveBeenCalled();
    expect(writeLogMock).not.toHaveBeenCalled();
  });

  test('shipped order → conflict', async () => {
    orderFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 1, status: 'shipped' }));

    const result = await closeOrder(admin, orderId, { reason: 'x' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(orderUpdateMock).not.toHaveBeenCalled();
  });

  test('completed order → conflict', async () => {
    orderFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 1, status: 'completed' }));

    const result = await closeOrder(admin, orderId, { reason: 'x' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(orderUpdateMock).not.toHaveBeenCalled();
  });

  test('cancelled order → conflict', async () => {
    orderFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 1, status: 'cancelled' }));

    const result = await closeOrder(admin, orderId, { reason: 'x' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('closed order → conflict', async () => {
    orderFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 1, status: 'closed' }));

    const result = await closeOrder(admin, orderId, { reason: 'x' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('order not found → not_found', async () => {
    const result = await closeOrder(admin, orderId, { reason: 'x' });

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(orderUpdateMock).not.toHaveBeenCalled();
  });
});
