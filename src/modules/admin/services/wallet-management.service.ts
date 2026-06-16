// 管理员钱包管理 service —— 调整余额 / 查看流水
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { UserId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { prisma } from '../../../database/db-client';
import { parseAmount, serializeAmount } from '../../../utils/amount';
import { writeLog } from './operation-log.service';
import type {
  GlobalTransactionDto,
  WalletAdjustResultDto,
  WalletBalanceDto,
  WalletDetailDto,
  WalletListItemDto,
  WalletTransactionDto,
  WalletTransactionType,
} from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface AdjustWalletInput {
  amount: string;
  reason: string;
}

export async function getUserWallet(
  userId: UserId,
): Promise<Result<WalletBalanceDto, 'not_found' | 'internal_error'>> {
  try {
    const wallet = await prisma.wallet.findUnique({
      where: { userId },
      select: { availableBalance: true, frozenBalance: true, status: true },
    });
    if (wallet === null) return { ok: false, error: 'not_found' };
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

export async function adjustWallet(
  actor: AuthenticatedAdmin,
  userId: UserId,
  input: AdjustWalletInput,
): Promise<Result<WalletAdjustResultDto, 'not_found' | 'invalid_params' | 'internal_error'>> {
  const parseResult = parseAmount(input.amount);
  if (!parseResult.ok) return { ok: false, error: 'invalid_params' };

  const amountCents = parseResult.value;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({
        where: { userId },
        select: { userId: true, availableBalance: true },
      });
      if (wallet === null) return { ok: false, error: 'not_found' } as const;

      const newBalance = wallet.availableBalance + amountCents;
      if (newBalance < 0) return { ok: false, error: 'invalid_params' } as const;

      await tx.wallet.update({
        where: { userId },
        data: { availableBalance: newBalance },
      });

      await tx.walletTransaction.create({
        data: {
          walletUserId: userId,
          type: 'admin_adjust',
          amount: amountCents,
          balanceAfter: newBalance,
          reason: input.reason,
        },
      });

      return {
        ok: true,
        value: {
          previous_balance: serializeAmount(wallet.availableBalance),
          new_balance: serializeAmount(newBalance),
          adjust_amount: input.amount,
        },
      } as const;
    });

    if (result.ok) {
      await writeLog({
        adminId: actor.adminId,
        action: 'wallet_adjust',
        targetType: 'wallet',
        targetId: userId,
        meta: { amount: input.amount, reason: input.reason },
      });
    }

    return result;
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export interface ListWalletTransactionsQuery extends PageQuery {
  type?: string;
  order_id?: number;
}

export async function listWalletTransactions(
  userId: UserId,
  q: ListWalletTransactionsQuery,
): Promise<Result<Paginated<WalletTransactionDto>, 'not_found' | 'internal_error'>> {
  const page = normalizePageQuery({ page: q.page, pageSize: q.pageSize });

  try {
    const wallet = await prisma.wallet.findUnique({
      where: { userId },
      select: { userId: true },
    });
    if (wallet === null) return { ok: false, error: 'not_found' };

    const where: Record<string, unknown> = { walletUserId: userId };
    if (q.type !== undefined) where['type'] = q.type;
    if (q.order_id !== undefined) where['orderId'] = q.order_id;

    const [total, transactions] = await Promise.all([
      prisma.walletTransaction.count({ where }),
      prisma.walletTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          id: true,
          type: true,
          amount: true,
          balanceAfter: true,
          reason: true,
          orderId: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: transactions.map((t) => ({
          transaction_id: t.id,
          type: t.type as WalletTransactionType,
          amount: serializeAmount(t.amount),
          balance_after: serializeAmount(t.balanceAfter),
          reason: t.reason,
          order_id: t.orderId,
          created_at: Math.floor(t.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── Wallet list ──────────────────────────────────────────────────────

export interface ListWalletsQuery extends PageQuery {
  status?: string;
  keyword?: string;
}

export async function listWallets(
  q: ListWalletsQuery,
): Promise<Result<Paginated<WalletListItemDto>, 'internal_error'>> {
  const page = normalizePageQuery({ page: q.page, pageSize: q.pageSize });
  try {
    const where: Record<string, unknown> = {};
    if (q.status && q.status !== 'all') {
      where['status'] = q.status;
    }

    const [total, wallets] = await Promise.all([
      prisma.wallet.count({ where }),
      prisma.wallet.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          userId: true,
          availableBalance: true,
          frozenBalance: true,
          status: true,
          updatedAt: true,
          user: { select: { nickname: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: wallets.map((w) => ({
          user_id: w.userId,
          nickname: w.user.nickname,
          available_balance: serializeAmount(w.availableBalance),
          frozen_balance: serializeAmount(w.frozenBalance),
          status: w.status,
          updated_at: Math.floor(w.updatedAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── Wallet detail (with nickname) ────────────────────────────────────

export async function getWalletDetail(
  userId: UserId,
): Promise<Result<WalletDetailDto, 'not_found' | 'internal_error'>> {
  try {
    const wallet = await prisma.wallet.findUnique({
      where: { userId },
      select: {
        userId: true,
        availableBalance: true,
        frozenBalance: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        user: { select: { nickname: true } },
      },
    });
    if (wallet === null) return { ok: false, error: 'not_found' };
    return {
      ok: true,
      value: {
        user_id: wallet.userId,
        nickname: wallet.user.nickname,
        available_balance: serializeAmount(wallet.availableBalance),
        frozen_balance: serializeAmount(wallet.frozenBalance),
        status: wallet.status,
        created_at: Math.floor(wallet.createdAt.getTime() / 1000),
        updated_at: Math.floor(wallet.updatedAt.getTime() / 1000),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── Global transaction list ──────────────────────────────────────────

export interface ListAllTransactionsQuery extends PageQuery {
  type?: string;
  order_id?: number;
  user_id?: number;
}

export async function listAllTransactions(
  q: ListAllTransactionsQuery,
): Promise<Result<Paginated<GlobalTransactionDto>, 'internal_error'>> {
  const page = normalizePageQuery({ page: q.page, pageSize: q.pageSize });
  try {
    const where: Record<string, unknown> = {};
    if (q.type !== undefined) where['type'] = q.type;
    if (q.order_id !== undefined) where['orderId'] = q.order_id;
    if (q.user_id !== undefined) where['walletUserId'] = q.user_id;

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
          transaction_id: t.id,
          user_id: t.walletUserId,
          order_id: t.orderId,
          type: t.type as WalletTransactionType,
          amount: serializeAmount(t.amount),
          balance_after: serializeAmount(t.balanceAfter),
          reason: t.reason,
          created_at: Math.floor(t.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
