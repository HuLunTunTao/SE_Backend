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
import type { WalletAdjustResultDto, WalletTransactionDto, WalletTransactionType } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface AdjustWalletInput {
  amount: string;
  reason: string;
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
    if (q.type !== undefined) where.type = q.type;
    if (q.order_id !== undefined) where.orderId = q.order_id;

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
