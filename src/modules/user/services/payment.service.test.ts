import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { OrderId, UserId } from '../../../utils/ids';

// ── Decimal-like helper ────────────────────────────────────────────────

function dec(value: number) {
  const toNum = (v: number | { valueOf(): number }) => (typeof v === 'number' ? v : v.valueOf());
  return {
    lessThan(other: number | { valueOf(): number }): boolean {
      return value < toNum(other);
    },
    minus(other: number | { valueOf(): number }) {
      return dec(value - toNum(other));
    },
    plus(other: number | { valueOf(): number }) {
      return dec(value + toNum(other));
    },
    toString(): string {
      return String(value);
    },
    valueOf(): number {
      return value;
    },
    [Symbol.toPrimitive](): number {
      return value;
    },
  };
}

// ── Transaction mocks ──────────────────────────────────────────────────

const txOrderFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txItemFindUnique = mock((): Promise<unknown> => Promise.resolve(null));
const txWalletFindUnique = mock(
  (): Promise<unknown> =>
    Promise.resolve({ userId: 3, availableBalance: dec(1000), status: 'normal' }),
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

// ── Out-of-transaction mocks (for compatibility with order.service.mock) ──

const orderFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const orderFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const orderCountMock = mock((): Promise<number> => Promise.resolve(0));

// ── Prisma mock (SUPERSET: includes order.* for cross-test compatibility) ──

await mock.module('../../../database/db-client', () => ({
  prisma: {
    $transaction: transactionMock,
    order: { findUnique: orderFindUniqueMock, findMany: orderFindManyMock, count: orderCountMock },
  },
}));

await mock.module('../../../database/schema/client', () => ({
  Prisma: { TransactionIsolationLevel: { Serializable: 'Serializable' } },
}));

// ── Dependency mock ───────────────────────────────────────────────────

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

// ── Service under test ────────────────────────────────────────────────

const { payOrder, refundPaidOrderInTx, settleEscrowToSellerInTx } =
  await import('./payment.service');

// ── Fixtures ──────────────────────────────────────────────────────────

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

beforeEach(() => {
  for (const m of ALL_PAYMENT_MOCKS) m.mockReset();

  // Defaults
  txOrderFindUnique.mockImplementation(() => Promise.resolve(null));
  txItemFindUnique.mockImplementation(() => Promise.resolve(null));
  txEscrowFindUnique.mockImplementation(() => Promise.resolve(null));
  txWalletFindUnique.mockImplementation(() =>
    Promise.resolve({ userId: 3, availableBalance: dec(1000), status: 'normal' }),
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
      priceAtOrder: 99,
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
});

// ── payOrder ──────────────────────────────────────────────────────────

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
        priceAtOrder: 99,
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
        priceAtOrder: 99,
      }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'conflict' });
  });

  test('order already paid → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: new Date(),
        priceAtOrder: 99,
      }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'conflict' });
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
        priceAtOrder: 99,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'on_sale', price: 99 }),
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
        priceAtOrder: 99,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 99 }),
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
        priceAtOrder: 99,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 99 }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: dec(1000), status: 'frozen' }),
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
        priceAtOrder: 500,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 500 }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: dec(100), status: 'normal' }),
    );
    expect(await payOrder(actor, orderId)).toEqual({ ok: false, error: 'insufficient_balance' });
  });

  test('existing escrow → conflict', async () => {
    txOrderFindUnique.mockImplementation(() =>
      Promise.resolve({
        id: 42,
        buyerId: 3,
        sellerId: 5,
        itemId: 100,
        status: 'pending_payment',
        paidAt: null,
        priceAtOrder: 99,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 99 }),
    );
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, sellerId: 5, amount: dec(99), status: 'held' }),
    );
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
        priceAtOrder: 99,
      }),
    );
    txItemFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'reserved', price: 99 }),
    );

    const result = await payOrder(actor, orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.status).toBe('escrowed');
      expect(result.value.wallet_balance).toBe(901);
      expect(result.value.escrow_amount).toBe(99);
      expect(result.value.payment_txn_id).toMatch(/^MOCK-PAY-/);
    }
    expect(txWalletUpdate).toHaveBeenCalledTimes(1);
    expect(txEscrowCreate).toHaveBeenCalledTimes(1);
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
    expect(txItemUpdate).toHaveBeenCalledTimes(1);
  });
});

// ── settleEscrowToSellerInTx ──────────────────────────────────────────

describe('settleEscrowToSellerInTx', () => {
  test('escrow not held → conflict', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: dec(99), status: 'refunded' }),
    );
    const result = await settleEscrowToSellerInTx(TX, orderId);
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('seller wallet not found → wallet_not_found', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: dec(99), status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() => Promise.resolve(null));
    const result = await settleEscrowToSellerInTx(TX, orderId);
    expect(result).toEqual({ ok: false, error: 'wallet_not_found' });
  });

  test('seller wallet frozen → wallet_unavailable', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: dec(99), status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 5, availableBalance: dec(200), status: 'frozen' }),
    );
    const result = await settleEscrowToSellerInTx(TX, orderId);
    expect(result).toEqual({ ok: false, error: 'wallet_unavailable' });
  });

  test('success → releases escrow, credits seller wallet', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, sellerId: 5, amount: dec(99), status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 5, availableBalance: dec(200), status: 'normal' }),
    );
    const result = await settleEscrowToSellerInTx(TX, orderId);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(txWalletUpdate).toHaveBeenCalledTimes(1);
    expect(txEscrowUpdate).toHaveBeenCalledTimes(1);
    const txnArgs = txWalletTransactionCreate.mock.calls[0]?.[0] as
      | { data?: { type?: string } }
      | undefined;
    expect(txnArgs?.data?.type).toBe('settlement');
  });
});

// ── refundPaidOrderInTx ───────────────────────────────────────────────

describe('refundPaidOrderInTx', () => {
  test('escrow held → restores buyer balance, writes refund tx, frees escrow', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, amount: dec(99), status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() =>
      Promise.resolve({ userId: 3, availableBalance: dec(100), status: 'normal' }),
    );
    await refundPaidOrderInTx(TX, orderId);
    expect(txWalletUpdate).toHaveBeenCalledTimes(1);
    expect(txEscrowUpdate).toHaveBeenCalledTimes(1);
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
    const txnArgs = txWalletTransactionCreate.mock.calls[0]?.[0] as
      | { data?: { type?: string } }
      | undefined;
    expect(txnArgs?.data?.type).toBe('refund');
  });

  test('escrow not found → skips refund, still sets refundedAt', async () => {
    await refundPaidOrderInTx(TX, orderId);
    expect(txWalletUpdate).not.toHaveBeenCalled();
    expect(txEscrowUpdate).not.toHaveBeenCalled();
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
  });

  test('escrow not held → skips refund', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, amount: dec(99), status: 'refunded' }),
    );
    await refundPaidOrderInTx(TX, orderId);
    expect(txWalletTransactionCreate).not.toHaveBeenCalled();
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
  });

  test('buyer wallet missing → skips balance restore, still frees escrow', async () => {
    txEscrowFindUnique.mockImplementation(() =>
      Promise.resolve({ id: 1, buyerId: 3, amount: dec(99), status: 'held' }),
    );
    txWalletFindUnique.mockImplementation(() => Promise.resolve(null));
    await refundPaidOrderInTx(TX, orderId);
    expect(txWalletUpdate).not.toHaveBeenCalled();
    expect(txEscrowUpdate).toHaveBeenCalledTimes(1);
    expect(txOrderUpdate).toHaveBeenCalledTimes(1);
  });
});
