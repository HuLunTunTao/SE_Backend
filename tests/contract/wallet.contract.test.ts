/**
 * Wallet 端点契约测试。
 *
 * 验证 getWalletBalance 返回的 DTO
 * 包含前端 WalletBalance 类型期望的全部字段。
 * 验证 WalletStatus 使用 'active' 而非 'normal'。
 */

import { describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedUser } from '../../src/middleware/auth-user';
import type { UserId } from '../../src/utils/ids';
import { WALLET_BALANCE_SHAPE, missingFields } from './shapes';

// ── Mock Prisma ──────────────────────────────────────────────────────

const walletFindUniqueMock = mock(
  (): Promise<{
    availableBalance: number;
    frozenBalance: number;
    status: string;
  } | null> =>
    Promise.resolve({
      availableBalance: 100000,
      frozenBalance: 5000,
      status: 'active',
    }),
);

const walletTxnCountMock = mock((): Promise<number> => Promise.resolve(0));
const walletTxnFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));

await mock.module('../../src/database/db-client', () => ({
  prisma: {
    wallet: { findUnique: walletFindUniqueMock },
    walletTransaction: {
      count: walletTxnCountMock,
      findMany: walletTxnFindManyMock,
    },
  },
}));

const { getWalletBalance, listWalletTransactions } = await import(
  '../../src/modules/user/services/wallet.service'
);

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '1', role: 'user', username: 'tester' },
};

// ── Tests ───────────────────────────────────────────────────────────

describe('Wallet 契约：GET /user/wallet', () => {
  test('响应包含前端 WalletBalance 全部字段', async () => {
    const result = await getWalletBalance(actor);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    const missing = missingFields(
      result.value as unknown as Record<string, unknown>,
      WALLET_BALANCE_SHAPE,
    );
    expect(missing).toEqual([]);
  });

  test('status 使用 active 而非 normal', async () => {
    const result = await getWalletBalance(actor);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.status).toBe('active');
  });

  test('status 为 frozen 时正确返回', async () => {
    walletFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        availableBalance: 0,
        frozenBalance: 5000,
        status: 'frozen',
      }),
    );

    const result = await getWalletBalance(actor);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.status).toBe('frozen');
    expect(result.value.available_balance).toBe('0.00');
    expect(result.value.frozen_balance).toBe('50.00');
  });
});

describe('Wallet 契约：GET /user/wallet/transactions', () => {
  test('空交易列表返回正确结构', async () => {
    const result = await listWalletTransactions(actor, {});

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(Array.isArray(result.value.list)).toBe(true);
    expect(result.value.pagination).toBeDefined();
    expect(result.value.pagination.total).toBe(0);
  });
});
