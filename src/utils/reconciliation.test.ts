// 对账辅助函数测试 —— reconcileWallet / reconcileEscrow
import { beforeEach, describe, expect, mock, test } from 'bun:test';

const walletFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const walletTxnFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const escrowFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const orderFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const walletTxnFindFirstMock = mock((): Promise<unknown> => Promise.resolve(null));

await mock.module('../database/db-client', () => ({
  prisma: {
    wallet: { findUnique: walletFindUniqueMock },
    walletTransaction: {
      findMany: walletTxnFindManyMock,
      findFirst: walletTxnFindFirstMock,
    },
    escrowAccount: { findUnique: escrowFindUniqueMock },
    order: { findUnique: orderFindUniqueMock },
  },
}));

const { reconcileWallet, reconcileEscrow } = await import('./reconciliation');

beforeEach(() => {
  walletFindUniqueMock.mockReset();
  walletTxnFindManyMock.mockReset();
  escrowFindUniqueMock.mockReset();
  orderFindUniqueMock.mockReset();
  walletTxnFindFirstMock.mockReset();
  // 默认返回值
  walletFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  walletTxnFindManyMock.mockImplementation(() => Promise.resolve([]));
  escrowFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  orderFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  walletTxnFindFirstMock.mockImplementation(() => Promise.resolve(null));
});

// ─── reconcileWallet ──────────────────────────────────────────────────

describe('reconcileWallet', () => {
  test('wallet not found → walletTotal=0, ok=true (no transactions)', async () => {
    const result = await reconcileWallet(1);

    expect(result.ok).toBe(true);
    expect(result.userId).toBe(1);
    expect(result.walletTotal).toBe(0);
    expect(result.diff).toBe(0);
    expect(walletFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  test('balance matches transactions → ok=true, diff=0', async () => {
    walletFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ availableBalance: 5000, frozenBalance: 2000 }),
    );
    walletTxnFindManyMock.mockImplementation(() =>
      Promise.resolve([
        { type: 'payment_hold', amount: 3000 },
        { type: 'settlement', amount: 8000 },
      ]),
    );

    const result = await reconcileWallet(1);

    expect(result.ok).toBe(true);
    expect(result.diff).toBe(0);
    expect(result.walletTotal).toBe(7000);
    expect(result.txnPaymentHold).toBe(3000);
    expect(result.txnSettlement).toBe(8000);
    // expectedAvailable = 8000 - 3000 = 5000
    expect(result.expectedAvailable).toBe(5000);
    // availableBalance(5000) - expectedAvailable(5000) = 0
    expect(result.diff).toBe(0);
  });

  test('mixed transaction types are counted separately', async () => {
    walletFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ availableBalance: 10000, frozenBalance: 0 }),
    );
    walletTxnFindManyMock.mockImplementation(() =>
      Promise.resolve([
        { type: 'payment_hold', amount: 1000 },
        { type: 'payment_hold', amount: 500 },
        { type: 'settlement', amount: 3000 },
        { type: 'refund', amount: 2000 },
        { type: 'admin_adjust', amount: 500 },
      ]),
    );

    const result = await reconcileWallet(1);

    expect(result.txnPaymentHold).toBe(1500);
    expect(result.txnSettlement).toBe(3000);
    expect(result.txnRefund).toBe(2000);
    expect(result.txnAdminAdjust).toBe(500);
    // expectedAvailable = 3000 + 2000 + 500 - 1500 = 4000
    expect(result.expectedAvailable).toBe(4000);
    // availableBalance(10000) - expectedAvailable(4000) = 6000
    expect(result.diff).toBe(6000);
    expect(result.ok).toBe(false);
  });

  test('diff detected → ok=false with non-zero diff', async () => {
    walletFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ availableBalance: 9999, frozenBalance: 0 }),
    );
    walletTxnFindManyMock.mockImplementation(() =>
      Promise.resolve([{ type: 'settlement', amount: 10000 }]),
    );

    const result = await reconcileWallet(1);

    expect(result.ok).toBe(false);
    expect(result.diff).toBe(-1);
  });

  test('zero-balance wallet with no transactions → ok=true', async () => {
    walletFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ availableBalance: 0, frozenBalance: 0 }),
    );

    const result = await reconcileWallet(1);

    expect(result.ok).toBe(true);
    expect(result.walletTotal).toBe(0);
    expect(result.diff).toBe(0);
  });
});

// ─── reconcileEscrow ──────────────────────────────────────────────────

describe('reconcileEscrow', () => {
  test('no escrow + pending_payment → ok=true', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'pending_payment', priceAtOrder: 5000 }),
    );

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(true);
    expect(result.escrowStatus).toBe('none');
    expect(result.issue).toBeNull();
  });

  test('no escrow + non-pending status → ok=false, issue=missing_escrow', async () => {
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'shipped', priceAtOrder: 5000 }),
    );

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(false);
    expect(result.issue).toBe('missing_escrow');
    expect(result.escrowStatus).toBe('none');
  });

  test('no escrow + order not found → ok=true (pending_payment assumed)', async () => {
    const result = await reconcileEscrow(999);

    expect(result.ok).toBe(true);
    expect(result.orderStatus).toBe('unknown');
    expect(result.issue).toBeNull();
  });

  test('escrow amount matches order price + payment txn exists → ok=true', async () => {
    escrowFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ amount: 5000, status: 'held' }),
    );
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'escrowed', priceAtOrder: 5000 }),
    );
    walletTxnFindFirstMock.mockImplementation(() =>
      Promise.resolve({ type: 'payment_hold', amount: 5000 }),
    );

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(true);
    expect(result.issue).toBeNull();
    expect(result.escrowStatus).toBe('held');
    expect(result.escrowAmount).toBe(5000);
    expect(result.walletTxnType).toBe('payment_hold');
  });

  test('escrow amount != order price → issue: escrow_amount_mismatch_price', async () => {
    escrowFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ amount: 3000, status: 'held' }),
    );
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'escrowed', priceAtOrder: 5000 }),
    );
    walletTxnFindFirstMock.mockImplementation(() =>
      Promise.resolve({ type: 'payment_hold', amount: 5000 }),
    );

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(false);
    expect(result.issue).toBe('escrow_amount_mismatch_price');
  });

  test('held escrow without payment txn → issue: held_escrow_without_payment_txn', async () => {
    escrowFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ amount: 5000, status: 'held' }),
    );
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'escrowed', priceAtOrder: 5000 }),
    );

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(false);
    expect(result.issue).toBe('held_escrow_without_payment_txn');
  });

  test('both issues combined with semicolon', async () => {
    escrowFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ amount: 100, status: 'held' }),
    );
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'escrowed', priceAtOrder: 5000 }),
    );
    // no payment txn

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(false);
    expect(result.issue).toBe('escrow_amount_mismatch_price; held_escrow_without_payment_txn');
  });

  test('escrow status released with matching records → ok=true', async () => {
    escrowFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ amount: 5000, status: 'released' }),
    );
    orderFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'completed', priceAtOrder: 5000 }),
    );
    walletTxnFindFirstMock.mockImplementation(() =>
      Promise.resolve({ type: 'payment_hold', amount: 5000 }),
    );

    const result = await reconcileEscrow(42);

    expect(result.ok).toBe(true);
    expect(result.escrowStatus).toBe('released');
    expect(result.orderStatus).toBe('completed');
  });
});
