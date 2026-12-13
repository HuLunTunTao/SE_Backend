import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { ItemId, OrderId, UserId } from '../../../utils/ids';

// ── Transaction mocks ──────────────────────────────────────────────────

const txUserFindUnique = mock(
  (): Promise<{ status: string; bannedUntil: Date | null } | null> =>
    Promise.resolve({ status: 'active', bannedUntil: null }),
);
const txItemFindUnique = mock(
  (): Promise<{ id: number; sellerId: number; status: string; price: number } | null> =>
    Promise.resolve(null),
);
const txItemUpdateMany = mock((): Promise<{ count: number }> => Promise.resolve({ count: 1 }));
const txItemUpdate = mock(
  (): Promise<{ status: string }> => Promise.resolve({ status: 'on_sale' }),
);
const txOrderFindUnique = mock(
  (): Promise<{
    id: number;
    buyerId?: number;
    sellerId?: number;
    itemId: number;
    status: string;
    paidAt?: Date | null;
    refundedAt?: Date | null;
    priceAtOrder?: number | null;
    item: { status: string };
  } | null> => Promise.resolve(null),
);
const txOrderCount = mock((): Promise<number> => Promise.resolve(0));
const txOrderCreate = mock(
  (): Promise<{
    id: number;
    itemId: number;
    buyerId: number;
    sellerId: number;
    status: string;
    priceAtOrder: number;
    createdAt: Date;
  }> =>
    Promise.resolve({
      id: 42,
      itemId: 100,
      buyerId: 3,
      sellerId: 5,
      status: 'pending_payment',
      priceAtOrder: 9950,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }),
);
const txOrderUpdate = mock(
  (): Promise<{ id: number; status: string; itemId: number }> =>
    Promise.resolve({ id: 42, status: 'shipped', itemId: 100 }),
);

// Payment-compat tx mocks (unused by order, but needed for cross-test compat)
const txWalletFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txWalletUpdate = mock((): Promise<unknown> => Promise.resolve({}));
const txWalletTransactionCreate = mock((): Promise<unknown> => Promise.resolve({}));
const txEscrowFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txEscrowCreate = mock((): Promise<unknown> => Promise.resolve({}));
const txEscrowUpdate = mock((): Promise<unknown> => Promise.resolve({}));

const TX = {
  user: { findUnique: txUserFindUnique },
  item: { findUnique: txItemFindUnique, updateMany: txItemUpdateMany, update: txItemUpdate },
  order: {
    findUnique: txOrderFindUnique,
    count: txOrderCount,
    create: txOrderCreate,
    update: txOrderUpdate,
  },
  // Payment-compat (needed when payment.mock wins):
  wallet: { findUnique: txWalletFindUnique, update: txWalletUpdate },
  walletTransaction: { create: txWalletTransactionCreate },
  escrowAccount: { findUnique: txEscrowFindUnique, create: txEscrowCreate, update: txEscrowUpdate },
};

const transactionMock = mock(<T>(fn: (tx: typeof TX) => Promise<T>): Promise<T> => fn(TX));

// ── Out-of-transaction mocks ──────────────────────────────────────────

const orderFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const orderFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));

// ── Prisma mock (SUPERSET: includes wallet/escrow for compat) ─────────

await mock.module('../../../database/db-client', () => ({
  prisma: {
    $transaction: transactionMock,
    $queryRawUnsafe: mock((): Promise<unknown[]> => Promise.resolve([])),
    order: { findUnique: orderFindUniqueMock, findMany: orderFindManyMock, count: orderCountMock },
    conversation: {
      findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
      findUnique: mock((): Promise<unknown> => Promise.resolve({ userAId: 3, userBId: 5 })),
      create: mock((): Promise<unknown> => Promise.resolve({ id: 1 })),
      update: mock((): Promise<unknown> => Promise.resolve({ id: 1 })),
    },
    message: { create: mock((): Promise<unknown> => Promise.resolve({ id: 1 })) },
  },
}));

// ── Dependency service mocks ──────────────────────────────────────────

const ensureUserCanWriteMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('./user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

const refundPaidOrderInTxMock = mock((): Promise<void> => Promise.resolve());
const settleEscrowToSellerInTxMock = mock(
  (): Promise<{ ok: true; value: undefined }> => Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('./payment.service', () => ({
  refundPaidOrderInTx: refundPaidOrderInTxMock,
  settleEscrowToSellerInTx: settleEscrowToSellerInTxMock,
}));

await mock.module('./image.service', () => ({
  getImageUrlMap: (): Promise<Map<number, string>> => Promise.resolve(new Map<number, string>()),
}));

await mock.module('../../ai/services/user-interest-embedding.service', () => ({
  enqueueUserInterestTask: mock((): Promise<void> => Promise.resolve()),
}));

// ── Service under test ────────────────────────────────────────────────

const {
  createOrder,
  listMyOrders,
  getMyOrderDetail,
  confirmOrderBySeller,
  cancelOrder,
  completeOrderByBuyer,
} = await import('./order.service');

// ── Fixtures ──────────────────────────────────────────────────────────

const guestActor: AuthenticatedUser = {
  userId: 3 as UserId,
  nickname: 'guest',
  jwt: 'guest.jwt',
  token: { sub: '3', role: 'guest', username: 'guest' },
};
const userActor: AuthenticatedUser = {
  userId: 3 as UserId,
  nickname: 'Alice',
  jwt: 'user.jwt',
  token: { sub: '3', role: 'user', username: 'Alice' },
};
const sellerActor: AuthenticatedUser = {
  userId: 5 as UserId,
  nickname: 'Bob',
  jwt: 'seller.jwt',
  token: { sub: '5', role: 'user', username: 'Bob' },
};
const itemId = 100 as ItemId;
const orderId = 42 as OrderId;

const ALL_ORDER_MOCKS = [
  txUserFindUnique,
  txItemFindUnique,
  txItemUpdateMany,
  txItemUpdate,
  txOrderFindUnique,
  txOrderCount,
  txOrderCreate,
  txOrderUpdate,
  txWalletFindUnique,
  txWalletUpdate,
  txWalletTransactionCreate,
  txEscrowFindUnique,
  txEscrowCreate,
  txEscrowUpdate,
  orderFindUniqueMock,
  orderFindManyMock,
  orderCountMock,
  ensureUserCanWriteMock,
  refundPaidOrderInTxMock,
  settleEscrowToSellerInTxMock,
  transactionMock,
];

// ── Shared mock data for getMyOrderDetail ─────────────────────────────

const BASE_ORDER_DETAIL = {
  id: 42,
  itemId: 100,
  buyerId: 3,
  sellerId: 5,
  status: 'escrowed' as string,
  endReason: null,
  paidAt: new Date('2026-01-01'),
  paymentTxnId: 'MOCK-PAY-xxx',
  refundedAt: null,
  priceAtOrder: 9900,
  quantity: 1,
  proposedPrice: null,
  bargainNote: null,
  handoverMethod: null,
  handoverLocation: null,
  remark: null,
  sellerNote: null,
  shippedAt: null as Date | null,
  shippingMethod: null,
  shippingLocation: null,
  shippingNote: null,
  shippingEvidenceImageIds: [] as number[],
  disputeReason: null,
  disputeDescription: null,
  disputeEvidenceImageIds: [] as number[],
  disputeResult: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  escrowAccount: null as { amount: number; status: string } | null,
  item: { name: 'bike', category: 'sports', price: 9900, imageIds: [] as number[] },
  buyer: { id: 3, nickname: 'Alice', contact: 'wechat:alice' },
  seller: { id: 5, nickname: 'Bob', contact: null },
  review: null,
};

beforeEach(() => {
  for (const m of ALL_ORDER_MOCKS) m.mockReset();

  // Defaults
  txUserFindUnique.mockImplementation(() =>
    Promise.resolve({ status: 'active', bannedUntil: null }),
  );
  txItemFindUnique.mockImplementation(() => Promise.resolve(null));
  txItemUpdateMany.mockImplementation(() => Promise.resolve({ count: 1 }));
  txItemUpdate.mockImplementation(() => Promise.resolve({ status: 'on_sale' }));
  txOrderFindUnique.mockImplementation(() => Promise.resolve(null));
  txOrderCount.mockImplementation(() => Promise.resolve(0));
  txOrderCreate.mockImplementation(() =>
    Promise.resolve({
      id: 42,
      itemId: 100,
      buyerId: 3,
      sellerId: 5,
      status: 'pending_payment',
      priceAtOrder: 9950,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }),
  );
  txOrderUpdate.mockImplementation(() =>
    Promise.resolve({ id: 42, status: 'shipped', itemId: 100 }),
  );
  orderFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  orderFindManyMock.mockImplementation(() => Promise.resolve([]));
  orderCountMock.mockImplementation(() => Promise.resolve(0));
  ensureUserCanWriteMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
  refundPaidOrderInTxMock.mockImplementation(() => Promise.resolve());
  settleEscrowToSellerInTxMock.mockImplementation(() =>
    Promise.resolve({ ok: true, value: undefined }),
  );
  transactionMock.mockImplementation(<T>(fn: (tx: typeof TX) => Promise<T>): Promise<T> => fn(TX));
});

// ── createOrder ───────────────────────────────────────────────────────

describe('createOrder', () => {
  test('guest actor → forbidden (no DB call)', async () => {
    const result = await createOrder(guestActor, itemId);
    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  test('item not found → not_found', async () => {
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('item not on_sale → conflict', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 5, status: 'reserved', price: 5000 }),
    );
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('self-purchase → invalid_params', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 3, status: 'on_sale', price: 5000 }),
    );
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('buyer is banned → forbidden', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 5, status: 'on_sale', price: 5000 }),
    );
    txUserFindUnique.mockImplementation(() =>
      Promise.resolve({ status: 'banned', bannedUntil: new Date(Date.now() + 86_400_000) }),
    );
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('buyer record not found → forbidden', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 5, status: 'on_sale', price: 5000 }),
    );
    txUserFindUnique.mockImplementation(() => Promise.resolve(null));
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('active order already exists → conflict', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 5, status: 'on_sale', price: 5000 }),
    );
    txOrderCount.mockImplementation(() => Promise.resolve(2));
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('conditional item update fails (concurrent) → conflict', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 5, status: 'on_sale', price: 5000 }),
    );
    txItemUpdateMany.mockImplementation(() => Promise.resolve({ count: 0 }));
    const result = await createOrder(userActor, itemId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('success → creates order, locks item, returns DTO', async () => {
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 5, status: 'on_sale', price: 9950 }),
    );
    const result = await createOrder(userActor, itemId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.order_id).toBe(42);
      expect(result.value.status).toBe('pending_payment');
      expect(result.value.price_at_order).toBe('99.50');
      expect(result.value.created_at).toBeGreaterThan(0);
    }
    expect(txItemUpdateMany).toHaveBeenCalledWith({
      where: { id: 100, status: 'on_sale' },
      data: { status: 'reserved' },
    });
    const createArgs = (txOrderCreate.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { data?: { status?: string } }
      | undefined;
    expect(createArgs?.data?.status).toBe('pending_payment');
  });
});

// ── listMyOrders ──────────────────────────────────────────────────────

describe('listMyOrders', () => {
  test('returns paginated list', async () => {
    orderCountMock.mockImplementation(() => Promise.resolve(1));
    orderFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          id: 42,
          itemId: 100,
          buyerId: 3,
          sellerId: 5,
          status: 'pending_payment',
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
          item: { name: '自行车', price: 9950, imageIds: [] },
          buyer: { id: 3, nickname: 'Alice', contact: null },
          seller: { id: 5, nickname: 'Bob', contact: null },
        },
      ]),
    );
    const result = await listMyOrders(userActor, { page: 1, pageSize: 20, role: 'buyer' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toHaveLength(1);
      expect(result.value.list[0]?.role).toBe('buyer');
      expect(result.value.pagination.total).toBe(1);
    }
  });

  test('filters by status', async () => {
    await listMyOrders(userActor, { page: 1, pageSize: 20, status: 'completed' });
    const args = (orderFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { where?: { status?: string } }
      | undefined;
    expect(args?.where?.status).toBe('completed');
  });

  test('returns internal_error when Prisma throws', async () => {
    orderCountMock.mockImplementation(() => Promise.reject(new Error('db down')));
    const result = await listMyOrders(userActor, { page: 1, pageSize: 20 });
    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});

// ── getMyOrderDetail ──────────────────────────────────────────────────

describe('getMyOrderDetail', () => {
  test('order not found → not_found', async () => {
    const result = await getMyOrderDetail(userActor, orderId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor is neither buyer nor seller → not_found', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        ...BASE_ORDER_DETAIL,
        buyerId: 99,
        sellerId: 88,
        status: 'pending_payment',
        paidAt: null,
        paymentTxnId: null,
        priceAtOrder: 50,
        item: { name: 'bike', category: 'sports', price: 5000, imageIds: [] },
        buyer: { id: 99, nickname: 'X', contact: null },
        seller: { id: 88, nickname: 'Y', contact: null },
      }),
    );
    const result = await getMyOrderDetail(userActor, orderId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('returns detail when actor is buyer', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        ...BASE_ORDER_DETAIL,
        status: 'escrowed',
        priceAtOrder: 50,
        item: { name: 'bike', category: 'sports', price: 5000, imageIds: [] },
      }),
    );
    const result = await getMyOrderDetail(userActor, orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.paid_at).toBeGreaterThan(0);
      expect(result.value.payment_txn_id).toBe('MOCK-PAY-xxx');
    }
  });
});

// ── confirmOrderBySeller ──────────────────────────────────────────────

describe('confirmOrderBySeller', () => {
  test('order not found → not_found', async () => {
    const result = await confirmOrderBySeller(sellerActor, orderId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor is not the seller → forbidden', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        sellerId: 999,
        itemId: 100,
        status: 'escrowed',
        paidAt: new Date(),
        item: { status: 'trading' },
      }),
    );
    const result = await confirmOrderBySeller(sellerActor, orderId);
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('order not in escrowed status → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: new Date(),
        item: { status: 'reserved' },
      }),
    );
    const result = await confirmOrderBySeller(sellerActor, orderId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('success → shipped', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        sellerId: 5,
        itemId: 100,
        status: 'escrowed',
        paidAt: new Date(),
        item: { status: 'trading' },
      }),
    );
    txItemUpdate.mockImplementation(() => Promise.resolve({ status: 'trading' }));
    // getMyOrderDetail is called after the transaction succeeds
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        ...BASE_ORDER_DETAIL,
        status: 'shipped',
        shippedAt: new Date(),
        escrowAccount: { amount: 9900, status: 'held' },
      }),
    );
    const result = await confirmOrderBySeller(sellerActor, orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('shipped');
      expect(result.value.shipped_at).toBeGreaterThan(0);
    }
    // Verify transaction-side effects
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
    const callArgs = (txOrderUpdate.mock.calls[0] as unknown[] | undefined)?.[0] as {
      where?: { id?: number };
      data?: { status?: string; shippedAt?: Date };
    };
    expect(callArgs?.data?.status).toBe('shipped');
    expect(callArgs?.data?.shippedAt).toBeInstanceOf(Date);
  });
});

// ── cancelOrder ───────────────────────────────────────────────────────

describe('cancelOrder', () => {
  test('order not found → not_found', async () => {
    const result = await cancelOrder(userActor, orderId, {});
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor is neither buyer nor seller → forbidden', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 99,
        sellerId: 88,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        refundedAt: null,
        item: { status: 'reserved' },
      }),
    );
    const result = await cancelOrder(userActor, orderId, {});
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('order not in cancellable state → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'completed',
        paidAt: null,
        refundedAt: null,
        item: { status: 'sold' },
      }),
    );
    const result = await cancelOrder(userActor, orderId, {});
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('cancel pending_payment → cancelled, item restored', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        refundedAt: null,
        item: { status: 'reserved' },
      }),
    );
    txOrderUpdate.mockImplementation(() =>
      Promise.resolve({ id: 42, status: 'cancelled', itemId: 100 }),
    );
    const result = await cancelOrder(userActor, orderId, { reason: '不想要了' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('cancelled');
      expect(result.value.item_status).toBe('on_sale');
    }
    expect(refundPaidOrderInTxMock).not.toHaveBeenCalled();
  });

  test('cancel escrowed → refunded, refund called', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'escrowed',
        paidAt: new Date(),
        refundedAt: null,
        item: { status: 'trading' },
      }),
    );
    txOrderUpdate.mockImplementation(() =>
      Promise.resolve({ id: 42, status: 'refunded', itemId: 100 }),
    );
    const result = await cancelOrder(userActor, orderId, { reason: '协商取消' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('refunded');
      expect(result.value.item_status).toBe('on_sale');
    }
    expect(refundPaidOrderInTxMock).toHaveBeenCalledTimes(1);
  });

  test('buyer cannot cancel shipped order → forbidden', async () => {
    // Spec:shipped 时买家不可单方取消,只能确认收货或发起争议
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'shipped',
        paidAt: new Date(),
        refundedAt: null,
        item: { status: 'trading' },
      }),
    );
    const result = await cancelOrder(userActor, orderId, {});
    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(refundPaidOrderInTxMock).not.toHaveBeenCalled();
  });

  test('seller can cancel shipped order → refunded', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'shipped',
        paidAt: new Date(),
        refundedAt: null,
        item: { status: 'trading' },
      }),
    );
    txOrderUpdate.mockImplementation(() =>
      Promise.resolve({ id: 42, status: 'refunded', itemId: 100 }),
    );
    const result = await cancelOrder(sellerActor, orderId, { reason: '主动退款' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('refunded');
      expect(result.value.item_status).toBe('on_sale');
    }
    expect(refundPaidOrderInTxMock).toHaveBeenCalledTimes(1);
  });
});

// ── completeOrderByBuyer ──────────────────────────────────────────────

describe('completeOrderByBuyer', () => {
  test('order not found → not_found', async () => {
    const result = await completeOrderByBuyer(userActor, orderId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor is not the buyer → forbidden', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 999,
        itemId: 100,
        status: 'shipped',
        item: { status: 'trading' },
      }),
    );
    const result = await completeOrderByBuyer(userActor, orderId);
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('order not shipped → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        itemId: 100,
        status: 'escrowed',
        item: { status: 'trading' },
      }),
    );
    const result = await completeOrderByBuyer(userActor, orderId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('success → completed, item sold, settlement called', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        itemId: 100,
        status: 'shipped',
        item: { status: 'trading' },
      }),
    );
    txOrderUpdate.mockImplementation(() =>
      Promise.resolve({ id: 42, status: 'completed', itemId: 100 }),
    );
    txItemUpdate.mockImplementation(() => Promise.resolve({ status: 'sold' }));
    const result = await completeOrderByBuyer(userActor, orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('completed');
      expect(result.value.item_status).toBe('sold');
    }
    expect(settleEscrowToSellerInTxMock).toHaveBeenCalledTimes(1);
  });
});
