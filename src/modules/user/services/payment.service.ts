// 模拟支付 service —— 不接入真实 SDK / 网关，只在本地落一条 mock 流水。
// 状态约束：
//   - payOrder：仅当 order.status === 'pending' && paidAt === null 时允许；重复支付直接 'conflict'
//   - refundPaidOrderInTx：必须在调用方事务内执行，避免和 cancelOrder 拆事务

import { randomUUID } from 'node:crypto';

import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import type { Result } from '../../../utils/result';
import type { OrderId } from '../../../utils/ids';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import { toUnixSeconds } from '../../../utils/time';
import type { OrderPaymentDto } from '../dto';
import { ensureUserCanWrite } from './user-write-guard.service';

export type PayOrderError = 'not_found' | 'forbidden' | 'conflict' | 'internal_error';

/**
 * 买家对 pending 未付订单发起模拟支付。事务里完成"校验 + 写流水"，避免重复支付竞态。
 */
export async function payOrder(
  actor: AuthenticatedUser,
  orderId: OrderId,
): Promise<Result<OrderPaymentDto, PayOrderError>> {
  const writeGuardResult = await ensureUserCanWrite(actor.userId);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  try {
    return await prisma.$transaction(
      async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, buyerId: true, status: true, paidAt: true },
        });
        if (order === null) {
          return { ok: false, error: 'not_found' } as const;
        }
        if (order.buyerId !== actor.userId) {
          return { ok: false, error: 'forbidden' } as const;
        }
        if (order.status !== 'pending') {
          return { ok: false, error: 'conflict' } as const;
        }
        if (order.paidAt !== null) {
          return { ok: false, error: 'conflict' } as const;
        }

        const paymentTxnId = `MOCK-PAY-${randomUUID()}`;
        const updated = await tx.order.update({
          where: { id: orderId },
          data: { paidAt: new Date(), paymentTxnId },
          select: { id: true, status: true, paidAt: true, paymentTxnId: true },
        });

        if (updated.paidAt === null || updated.paymentTxnId === null) {
          return { ok: false, error: 'internal_error' } as const;
        }

        logger.info({ orderId, paymentTxnId }, 'Mock payment captured');

        return {
          ok: true,
          value: {
            order_id: updated.id,
            status: updated.status,
            paid_at: toUnixSeconds(updated.paidAt),
            payment_txn_id: updated.paymentTxnId,
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (isSerializableConflict(err)) {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, orderId }, 'Failed to capture mock payment');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 内部 helper：取消已付款订单时模拟"原路退款"。
 * 必须在外层 cancelOrder 的事务里调用，本函数不开新事务；失败直接 throw 让外层回滚。
 */
export async function refundPaidOrderInTx(
  tx: Prisma.TransactionClient,
  orderId: OrderId,
): Promise<void> {
  await tx.order.update({
    where: { id: orderId },
    data: { refundedAt: new Date() },
  });
  logger.info({ orderId }, 'Mock refund issued');
}

function isSerializableConflict(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
}
