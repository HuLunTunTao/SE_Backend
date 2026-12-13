import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { OrderId, UserId } from '../../../utils/ids';

// ── Int helpers (cents, replacing old Decimal mocks) ─────────────────────

// ── Transaction mocks ──────────────────────────────────────────────────

const txOrderFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txItemFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txWalletFindUnique = mock(
  (): Promise<unknown> =>
    Promise.resolve({ userId: 3, availableBalance: 100000, status: 'active' }),
);
const txWalletUpdate = mock((): Promise<unknown> => Promise.resolve({}));
const txWalletTransactionCreate = mock((): Promise<unknown> => Promise.resolve({}));
const txEscrowFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txEscrowCreate = mock((): Promise<unknown> => Promise.resolve({}));
const txEscrowUpdate = mock((): Promise<unknown> => Promise.resolve({}));
const txOrderUpdate = mock(
  (): Promise<unknown> =>
    Promise.resolve({
      id: 42,
      status: 'escrowed',
      paidAt: new Date('2026-01-01'),
      paymentTxnId: 'MOCK-PAY-xxx',
    }),
);
const txItemUpdate = mock((): Promise<unknown> => Promise.resolve({}));
const txUserFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txItemUpdateMany = mock((): Promise<{ count: number }> => Promise.resolve({ count: 1 }));
const txOrderCount = mock((): Promise<number> => Promise.resolve(0));
const txOrderCreate = mock((): Promise<unknown> => Promise.resolve({}));

const TX = {
  user: { findUnique: txUserFindUnique },
  item: { findUnique: txItemFindUnique, updateMany: txItemUpdateMany, update: txItemUpdate },
  order: {
    findUnique: txOrderFindUnique,
    count: txOrderCount,
    create: txOrderCreate,
    update: txOrderUpdate,
  },
  wallet: { findUnique: txWalletFindUnique, update: txWalletUpdate },
  walletTransaction: { create: txWalletTransactionCreate },
  escrowAccount: { findUnique: txEscrowFindUnique, create: txEscrowCreate, update: txEscrowUpdate },
};

const transactionMock = mock(<T>(fn: (tx: typeof TX) => Promise<T>): Promise<T> => fn(TX));

// ── Out-of-transaction mocks ────────────────────────────────────────────

const orderFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const orderFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));

// ── Prisma mock ─────────────────────────────────────────────────────────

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

await mock.module('../../../database/schema/client', () => ({
  Prisma: { TransactionIsolationLevel: { Serializable: 'Serializable' } },
}));

// ── Dependency mocks ────────────────────────────────────────────────────

const ensureUserCanWriteMock = mock(
  (
    a: AuthenticatedUser,
  ): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> => {
    if (a.token.role === 'guest') return Promise.resolve({ ok: false, error: 'forbidden' });
    return Promise.resolve({ ok: true, value: undefined });
  },
);

await mock.module('./user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

await mock.module('./image.service', () => ({
  getImageUrlMap: (): Promise<Map<number, string>> => Promise.resolve(new Map<number, string>()),
}));

await mock.module('../../ai/services/user-interest-embedding.service', () => ({
  enqueueUserInterestTask: mock((): Promise<void> => Promise.resolve()),
}));

// ── Service under test ──────────────────────────────────────────────────

const { payOrder, refundPaidOrderInTx, settleEscrowToSellerInTx } =
  await import('./payment.service');

// 测试用事务客户端 mock 仅实现被测分支用到的方法,转换为函数所需的事务客户端类型。
const TX_CLIENT = TX as unknown as Parameters<typeof refundPaidOrderInTx>[0];

// ── Fixtures ────────────────────────────────────────────────────────────

const actor: AuthenticatedUser = {
  userId: 3 as UserId,
  nickname: 'Alice',
  jwt: 'user.jwt',
  token: { sub: '3', role: 'user', username: 'Alice' },
};
const guestActor: AuthenticatedUser = {
  userId: 3 as UserId,
  nickname: 'guest',
  jwt: 'guest.jwt',
  token: { sub: '3', role: 'guest', username: 'guest' },
};
const orderId = 42 as OrderId;

const ALL_PAYMENT_MOCKS = [
  txOrderFindUnique,
  txItemFindUnique,
  txWalletFindUnique,
  txWalletUpdate,
  txWalletTransactionCreate,
  txEscrowFindUnique,
  txEscrowCreate,
  txEscrowUpdate,
  txOrderUpdate,
  txItemUpdate,
  txUserFindUnique,
  txItemUpdateMany,
  txOrderCount,
  txOrderCreate,
  transactionMock,
  orderFindUniqueMock,
  orderFindManyMock,
  orderCountMock,
  ensureUserCanWriteMock,
];

// ── Shared mock data for getMyOrderDetail (called after payOrder success) ─
const PAID_ORDER_DETAIL = {
  id: 42,
  itemId: 100,
  buyerId: 3,
  sellerId: 5,
  status: 'escrowed',
  endReason: null,
  paidAt: new Date('2026-01-01'),
  paymentTxnId: 'MOCK-PAY-existing',
  refundedAt: null,
  priceAtOrder: 9900,
  quantity: 1,
  proposedPrice: null,
  bargainNote: null,
  handoverMethod: null,
  handoverLocation: null,
  remark: null,
  sellerNote: null,
  shippedAt: null,
  shippingMethod: null,
  shippingLocation: null,
  shippingNote: null,
  shippingEvidenceImageIds: [],
  disputeReason: null,
  disputeDescription: null,
  disputeEvidenceImageIds: [],
  disputeResult: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  escrowAccount: { amount: 9900, status: 'held' },
  item: { name: 'bike', category: 'sports', price: 9900, imageIds: [] },
  buyer: { id: 3, nickname: 'Alice', contact: 'wechat:alice' },
  seller: { id: 5, nickname: 'Bob', contact: null },
  review: null,
};

beforeEach(() => {
  for (const m of ALL_PAYMENT_MOCKS) m.mockReset();

  // Defaults (all amounts in cents)
  txOrderFindUnique.mockImplementation(() => Promise.resolve(null));
  txItemFindUnique.mockImplementation(() => Promise.resolve(null));
  txEscrowFindUnique.mockImplementation(() => Promise.resolve(null));
  txWalletFindUnique.mockImplementation(() =>
    Promise.resolve({ userId: 3, availableBalance: 100000, status: 'active' }),
  );
  txWalletUpdate.mockImplementation(() => Promise.resolve({}));
  txWalletTransactionCreate.mockImplementation(() => Promise.resolve({}));
  txEscrowCreate.mockImplementation(() => Promise.resolve({}));
  txEscrowUpdate.mockImplementation(() => Promise.resolve({}));
  txItemUpdate.mockImplementation(() => Promise.resolve({}));
  txOrderUpdate.mockImplementation(() =>
    Promise.resolve({
      id: 42,
      status: 'escrowed',
      paidAt: new Date('2026-01-01'),
      paymentTxnId: 'MOCK-PAY-xxx',
    }),
  );
  txOrderCreate.mockImplementation(() =>
    Promise.resolve({
      id: 42,
      itemId: 100,
      buyerId: 3,
      sellerId: 5,
      status: 'pending_payment',
      priceAtOrder: 9900,
      createdAt: new Date('2026-01-01'),
    }),
  );
  txUserFindUnique.mockImplementation(() => Promise.resolve(null));
  txItemUpdateMany.mockImplementation(() => Promise.resolve({ count: 1 }));
  txOrderCount.mockImplementation(() => Promise.resolve(0));
  ensureUserCanWriteMock.mockImplementation((a: AuthenticatedUser) => {
    if (a.token.role === 'guest') return Promise.resolve({ ok: false, error: 'forbidden' });
    return Promise.resolve({ ok: true, value: undefined });
  });
  transactionMock.mockImplementation(<T>(fn: (tx: typeof TX) => Promise<T>): Promise<T> => fn(TX));

  // getMyOrderDetail mock (called after successful transaction)
  orderFindUniqueMock.mockImplementation(() => Promise.resolve(PAID_ORDER_DETAIL));
});

// ── payOrder ────────────────────────────────────────────────────────────

describe('payOrder', () => {
  test('guest actor → forbidden (no DB call)', async () => {
    const result = await payOrder(guestActor, orderId);
    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  test('order not found → not_found', async () => {
    const result = await payOrder(actor, orderId);
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('actor is not the buyer → forbidden', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 999,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 9900,
      }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'forbidden' });
  });

  test('order not pending_payment → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'escrowed',
        paidAt: new Date(),
        priceAtOrder: 9900,
      }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'conflict' });
  });

  test('order already paid + escrow exists → idempotent 200', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: new Date(),
        paymentTxnId: 'MOCK-PAY-existing',
        priceAtOrder: 9900,
      }),
    );
    txEscrowFindUnique.mockImplementation(() => Promise.resolve({ id: 1, amount: 9900 }));
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: 90100, status: 'active' }),
    );
    const result = await payOrder(actor, orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('escrowed');
      expect(result.value.escrow_amount).toBe('99.00');
      expect(result.value.payment_txn_id).toBe('MOCK-PAY-existing');
    }
  });

  test('item not reserved → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 9900,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'on_sale', price: 9900 }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'conflict' });
  });

  test('wallet not found → wallet_not_found', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 9900,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 9900 }),
    );
    txWalletFindUnique.mockImplementation(() => Promise.resolve(null));
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'wallet_not_found' });
  });

  test('wallet frozen → wallet_unavailable', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 9900,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 9900 }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: 100000, status: 'frozen' }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'wallet_unavailable' });
  });

  test('insufficient balance → insufficient_balance', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 50000,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 50000 }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: 10000, status: 'active' }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'insufficient_balance' });
  });

  test('existing escrow (without paidAt) → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 9900,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 9900 }),
    );
    txEscrowFindUnique.mockImplementation(() => Promise.resolve({ id: 1 }));
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'conflict' });
  });

  test('success → debits wallet, creates escrow, transitions order + item', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 9900,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 9900 }),
    );

    const result = await payOrder(actor, orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('escrowed');
      expect(result.value.escrow_amount).toBe('99.00');
      expect(result.value.payment_txn_id).toMatch(/^MOCK-PAY-/);
    }
    expect(txWalletUpdate).toHaveBeenCalledTimes(1);
    expect(txEscrowCreate).toHaveBeenCalledTimes(1);
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
    expect(txItemUpdate).toHaveBeenCalledTimes(1);
  });
});

// ── settleEscrowToSellerInTx ────────────────────────────────────────────

describe('settleEscrowToSellerInTx', () => {
  test('escrow not held → conflict', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: 9900, status: 'refunded' }),
    );
    const result = await settleEscrowToSellerInTx(TX_CLIENT, orderId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('seller wallet not found → wallet_not_found', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: 9900, status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() => Promise.resolve(null));
    const result = await settleEscrowToSellerInTx(TX_CLIENT, orderId);
    expect(result).toEqual({ ok: false, error: 'wallet_not_found' });
  });

  test('seller wallet frozen → wallet_unavailable', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: 9900, status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 5, availableBalance: 20000, status: 'frozen' }),
    );
    const result = await settleEscrowToSellerInTx(TX_CLIENT, orderId);
    expect(result).toEqual({ ok: false, error: 'wallet_unavailable' });
  });

  test('success → releases escrow, credits seller wallet', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: 9900, status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 5, availableBalance: 20000, status: 'active' }),
    );
    const result = await settleEscrowToSellerInTx(TX_CLIENT, orderId);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(txWalletUpdate).toHaveBeenCalledTimes(1);
    expect(txEscrowUpdate).toHaveBeenCalledTimes(1);
    const txnArgs = (txWalletTransactionCreate.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { data?: { type?: string } }
      | undefined;
    expect(txnArgs?.data?.type).toBe('settlement');
  });
});

// ── refundPaidOrderInTx ─────────────────────────────────────────────────

describe('refundPaidOrderInTx', () => {
  test('escrow held → restores buyer balance, writes refund tx, frees escrow', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, amount: 9900, status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: 10000, status: 'active' }),
    );
    await refundPaidOrderInTx(TX_CLIENT, orderId);
    expect(txWalletUpdate).toHaveBeenCalledTimes(1);
    expect(txEscrowUpdate).toHaveBeenCalledTimes(1);
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
    const txnArgs = (txWalletTransactionCreate.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { data?: { type?: string } }
      | undefined;
    expect(txnArgs?.data?.type).toBe('refund');
  });

  test('escrow not found → skips refund, still sets refundedAt', async () => {
    await refundPaidOrderInTx(TX_CLIENT, orderId);
    expect(txWalletUpdate).not.toHaveBeenCalled();
    expect(txEscrowUpdate).not.toHaveBeenCalled();
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
  });

  test('escrow not held → skips refund', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, amount: 9900, status: 'refunded' }),
    );
    await refundPaidOrderInTx(TX_CLIENT, orderId);
    expect(txWalletTransactionCreate).not.toHaveBeenCalled();
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
  });

  test('buyer wallet missing → skips balance restore, still frees escrow', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, amount: 9900, status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() => Promise.resolve(null));
    await refundPaidOrderInTx(TX_CLIENT, orderId);
    expect(txWalletUpdate).not.toHaveBeenCalled();
    expect(txEscrowUpdate).toHaveBeenCalledTimes(1);
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
  });
});
