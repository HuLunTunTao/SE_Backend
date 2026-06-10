import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

// Prisma Decimal mock for balance values
const decimalMock = (value: number) => ({
  availableBalance: {
    // Prisma Decimal → Number() conversion
    toString: () => String(value),
    valueOf: () => value,
    [Symbol.toPrimitive]: () => value,
  },
  frozenBalance: {
    toString: () => '0',
    valueOf: () => 0,
    [Symbol.toPrimitive]: () => 0,
  },
});

const walletFindUniqueMock = mock(
  (): Promise<{
    availableBalance: { toString(): string };
    frozenBalance: { toString(): string };
    status: string;
  } | null> =>
    Promise.resolve({
      ...decimalMock(100),
      status: 'normal',
    }),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    wallet: { findUnique: walletFindUniqueMock },
  },
}));

const { getWalletBalance } = await import('./wallet.service');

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
      ...decimalMock(100),
      status: 'normal',
    }),
  );
});

describe('getWalletBalance', () => {
  test('returns balance and status when wallet exists', async () => {
    const result = await getWalletBalance(actor);

    expect(result).toEqual({
      ok: true,
      value: {
        available_balance: 100,
        frozen_balance: 0,
        status: 'normal',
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
        ...decimalMock(50),
        status: 'frozen',
      }),
    );

    const result = await getWalletBalance(actor);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.available_balance).toBe(50);
      expect(result.value.status).toBe('frozen');
    }
  });

  test('Prisma throws → internal_error', async () => {
    walletFindUniqueMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await getWalletBalance(actor);

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
