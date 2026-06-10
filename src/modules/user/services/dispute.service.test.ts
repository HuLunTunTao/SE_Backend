// 争议服务测试 —— createDispute（包含托管 updateMany count 校验）
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { OrderId, UserId } from '../../../utils/ids';

const orderFindUniqueMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));

// 事务内 mock
const txOrderUpdateMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));
const txEscrowUpdateManyMock = mock(
  (): Promise<{ count: number }> => Promise.resolve({ count: 1 }),
);

const txClient = {
  order: { update: txOrderUpdateMock },
  escrowAccount: { updateMany: txEscrowUpdateManyMock },
};

const transactionMock = mock(
  <T>(fn: (tx: typeof txClient) => Promise<T>): Promise<T> => fn(txClient),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    order: { findUnique: orderFindUniqueMock },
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

const { createDispute } = await import('./dispute.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'buyer',
  jwt: 'tok',
  token: { sub: '1', role: 'user', username: 'buyer' },
};

const orderId = 42 as OrderId;

beforeEach(() => {
  orderFindUniqueMock.mockReset();
  txOrderUpdateMock.mockReset();
  txEscrowUpdateManyMock.mockReset();
  ensureUserCanWriteMock.mockReset();
  transactionMock.mockClear();

  orderFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  txOrderUpdateMock.mockImplementation(() => Promise.resolve({}));
  txEscrowUpdateManyMock.mockImplementation(() => Promise.resolve({ count: 1 }));
  ensureUserCanWriteMock.mockImplementation(() =>
    Promise.resolve({ ok: true, value: undefined }),
  );
});

describe('createDispute', () => {
  test('empty reason → invalid_params', async () => {
    const result = await createDispute(actor, orderId, { dispute_reason: '   ' });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(orderFindUniqueMock).not.toHaveBeenCalled();
  });

  test('order not found → not_found', async () => {
    const result = await createDispute(actor, orderId, {
      dispute_reason: '商品与描述不符',
    });

    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor neither buyer nor seller → forbidden', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, buyerId: 99, sellerId: 88, status: 'escrowed' }),
    );

    const result = await createDispute(actor, orderId, {
      dispute_reason: '商品与描述不符',
    });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('order not in escrowed/shipped → conflict', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, buyerId: 1, sellerId: 5, status: 'pending_payment' }),
    );

    const result = await createDispute(actor, orderId, {
      dispute_reason: '商品与描述不符',
    });

    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('success: escrowed → disputed, escrow held → frozen', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, buyerId: 1, sellerId: 5, status: 'escrowed' }),
    );

    const result = await createDispute(actor, orderId, {
      dispute_reason: '商品与描述不符',
      description: '详细说明',
      evidence_image_ids: [1, 2],
    });

    expect(result).toEqual({
      ok: true,
      value: { order_id: 42, status: 'disputed', escrow_status: 'frozen' },
    });
    expect(txOrderUpdateMock).toHaveBeenCalledTimes(1);
    expect(txEscrowUpdateManyMock).toHaveBeenCalledWith({
      where: { orderId: 42, status: 'held' },
      data: { status: 'frozen' },
    });
  });

  test('success: shipped order can also be disputed', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, buyerId: 1, sellerId: 5, status: 'shipped' }),
    );

    const result = await createDispute(actor, orderId, {
      dispute_reason: '未收到货',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('disputed');
    }
  });

  test('escrow not held → transaction rollback, returns internal_error', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 42, buyerId: 1, sellerId: 5, status: 'escrowed' }),
    );
    // 托管状态不是 held —— updateMany 返回 count=0
    txEscrowUpdateManyMock.mockImplementation(() => Promise.resolve({ count: 0 }));

    const result = await createDispute(actor, orderId, {
      dispute_reason: '商品与描述不符',
    });

    // 事务内抛异常 → 被外层 catch 捕获 → internal_error
    expect(result).toEqual({ ok: false, error: 'internal_error' });
    // 订单更新不应生效（事务回滚），但 mock 层面 txOrderUpdate 仍被调用
    // 关键断言：updateMany 被调用，且 count=0 触发了回滚
    expect(txEscrowUpdateManyMock).toHaveBeenCalledTimes(1);
  });

  test('user write-guard blocks → forbidden', async () => {
    ensureUserCanWriteMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'not_found' }),
    );

    const result = await createDispute(actor, orderId, {
      dispute_reason: '测试',
    });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(orderFindUniqueMock).not.toHaveBeenCalled();
  });
});
