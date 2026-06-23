// 钱包 service —— 查询钱包余额（课程演示用模拟钱包，非真实支付）。

import { prisma } from '../../../database/db-client';
import type { Result } from '../../../utils/result';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { WalletBalanceDto } from '../dto';
import { serializeAmount } from '../../../utils/amount';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';

export type WalletError = 'not_found' | 'internal_error';

/**
 * 获取当前登录用户的钱包余额。
 * 钱包在登录时自动创建（initial_balance=DEMO_WALLET_INITIAL_BALANCE），此处只做查询。
 */
export async function getWalletBalance(
  actor: AuthenticatedUser,
): Promise<Result<WalletBalanceDto, WalletError>> {
  try {
    const wallet = await prisma.wallet.findUnique({
      where: { userId: actor.userId },
      select: {
        availableBalance: true,
        frozenBalance: true,
        status: true,
      },
    });

    if (wallet === null) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        available_balance: serializeAmount(wallet.availableBalance),
        frozen_balance: serializeAmount(wallet.frozenBalance),
        status: wallet.status,
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 钱包流水 ────────────────────────────────────────────────────────

export interface ListWalletTransactionsQuery {
  page?: number;
  pageSize?: number;
  page_size?: number;
  type?: string;
}

export interface WalletTransactionDto {
  id: number;
  wallet_user_id: number;
  order_id: number | null;
  type: string;
  amount: string; // "18.50" 格式
  balance_after: string; // "18.50" 格式
  reason: string | null;
  created_at: number;
}

export async function listWalletTransactions(
  actor: AuthenticatedUser,
  q: ListWalletTransactionsQuery,
): Promise<
  Result<
    {
      list: WalletTransactionDto[];
      pagination: { page: number; page_size: number; total: number; total_pages: number };
    },
    'internal_error'
  >
> {
  const resolvedPageSize = q.pageSize ?? q.page_size;
  const page = normalizePageQuery({
    ...(q.page === undefined ? {} : { page: q.page }),
    ...(resolvedPageSize === undefined ? {} : { pageSize: resolvedPageSize }),
  });
  try {
    const where: Record<string, unknown> = { walletUserId: actor.userId };
    if (q.type !== undefined) {
      where['type'] = q.type;
    }

    const [total, transactions] = await Promise.all([
      prisma.walletTransaction.count({ where }),
      prisma.walletTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          id: true,
          walletUserId: true,
          orderId: true,
          type: true,
          amount: true,
          balanceAfter: true,
          reason: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: transactions.map((t) => ({
          id: t.id,
          wallet_user_id: t.walletUserId,
          order_id: t.orderId,
          type: t.type,
          amount: serializeAmount(t.amount),
          balance_after: serializeAmount(t.balanceAfter),
          reason: t.reason,
          created_at: Math.floor(t.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    return { ok: false, error: 'internal_error' };
  }
}
