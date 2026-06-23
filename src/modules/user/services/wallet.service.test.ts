import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

// Wallet now uses Int cents — mock returns plain numbers, not Decimal objects
const walletFindUniqueMock = mock(
  (): Promise<{
    availableBalance: number;
    frozenBalance: number;
    status: string;
  } | null> =>
    Promise.resolve({
      availableBalance: 10000,
      frozenBalance: 0,
      status: 'active',
    }),
);

const walletTxnCountMock = mock((): Promise<number> => Promise.resolve(0));
const walletTxnFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    wallet: { findUnique: walletFindUniqueMock },
    walletTransaction: {
      count: walletTxnCountMock,
      findMany: walletTxnFindManyMock,
    },
  },
}));

const { getWalletBalance, listWalletTransactions } = await import('./wallet.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '1', role: 'user', username: 'tester' },
};

beforeEach(() => {
  walletFindUniqueMock.mockClear();
  walletFindUniqueMock.mockImplementation(() =>
    Promise.resolve({
      availableBalance: 10000,
      frozenBalance: 0,
      status: 'active',
    }),
  );
  walletTxnCountMock.mockReset();
  walletTxnFindManyMock.mockReset();
  walletTxnCountMock.mockImplementation(() => Promise.resolve(0));
  walletTxnFindManyMock.mockImplementation(() => Promise.resolve([]));
});

describe('getWalletBalance', () => {
  test('returns balance and status when wallet exists', async () => {
    const result = await getWalletBalance(actor);

    expect(result).toEqual({
      ok: true,
      value: {
        available_balance: '100.00',
        frozen_balance: '0.00',
        status: 'active',
      },
    });
    expect(walletFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(walletFindUniqueMock).toHaveBeenCalledWith({
      where: { userId: 1 },
      select: { availableBalance: true, frozenBalance: true, status: true },
    });
  });

  test('wallet not found → not_found', async () => {
    walletFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await getWalletBalance(actor);

    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('frozen wallet → returns status frozen', async () => {
    walletFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        availableBalance: 5000,
        frozenBalance: 0,
        status: 'frozen',
      }),
    );

    const result = await getWalletBalance(actor);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.available_balance).toBe('50.00');
      expect(result.value.status).toBe('frozen');
    }
  });

  test('Prisma throws → internal_error', async () => {
    walletFindUniqueMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await getWalletBalance(actor);

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});

// ─── listWalletTransactions ────────────────────────────────────────────

describe('listWalletTransactions', () => {
  test('returns empty paginated list by default', async () => {
    const result = await listWalletTransactions(actor, {});

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toEqual([]);
      expect(result.value.pagination.total).toBe(0);
      expect(result.value.pagination.page).toBe(1);
    }
  });

  test('applies type filter to where clause', async () => {
    await listWalletTransactions(actor, { type: 'payment_hold' });

    expect(walletTxnCountMock).toHaveBeenCalledTimes(1);
    const countArgs = (walletTxnCountMock.mock.calls[0] as unknown[] | undefined)?.[0] as {
      where?: { walletUserId?: number; type?: string };
    };
    expect(countArgs?.where?.type).toBe('payment_hold');
    expect(countArgs?.where?.walletUserId).toBe(actor.userId);
  });

  test('does not apply type filter when not provided', async () => {
    await listWalletTransactions(actor, {});

    const countArgs = (walletTxnCountMock.mock.calls[0] as unknown[] | undefined)?.[0] as {
      where?: { walletUserId?: number; type?: string };
    };
    expect(countArgs?.where?.type).toBeUndefined();
  });

  test('returns mapped transactions', async () => {
    walletTxnCountMock.mockImplementation(() => Promise.resolve(2));
    walletTxnFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          id: 1,
          walletUserId: 1,
          orderId: null,
          type: 'admin_adjust',
          amount: 100000,
          balanceAfter: 100000,
          reason: '初始余额',
          createdAt: new Date('2026-01-01'),
        },
        {
          id: 2,
          walletUserId: 1,
          orderId: 42,
          type: 'payment_hold',
          amount: 39900,
          balanceAfter: 60100,
          reason: null,
          createdAt: new Date('2026-01-02'),
        },
      ]),
    );

    const result = await listWalletTransactions(actor, {});

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toHaveLength(2);
      expect(result.value.list[0]?.type).toBe('admin_adjust');
      expect(result.value.list[0]?.amount).toBe('1000.00');
      expect(result.value.list[1]?.amount).toBe('399.00');
      expect(result.value.pagination.total).toBe(2);
    }
  });

  test('applies pagination (skip/take) from query', async () => {
    await listWalletTransactions(actor, { page: 2, pageSize: 10 });

    expect(walletTxnFindManyMock).toHaveBeenCalledTimes(1);
    const args = (walletTxnFindManyMock.mock.calls[0] as unknown[] | undefined)?.[0] as {
      skip?: number;
      take?: number;
    };
    expect(args?.skip).toBe(10);
    expect(args?.take).toBe(10);
  });

  test('Prisma throws → internal_error', async () => {
    walletTxnCountMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await listWalletTransactions(actor, {});

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
