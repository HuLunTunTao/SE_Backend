// 交易争议 service —— 买卖双方在 escrowed/shipped 状态下发起争议。
//
// 设计：
//   - 仅订单的买家或卖家可发起争议
//   - 仅 escrowed 或 shipped 状态允许
//   - 发起后订单 → disputed，托管 held → frozen
//   - 商品保持 trading

import { prisma } from '../../../database/db-client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { OrderId } from '../../../utils/ids';
import { ensureUserCanWrite } from './user-write-guard.service';
import { sendOrderEvent } from './order.service';

export type DisputeError =
  | 'invalid_params'
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'internal_error';

export interface CreateDisputeInput {
  dispute_reason: string;
  description?: string;
  evidence_image_ids?: number[];
}

export interface DisputeCreatedDto {
  order_id: number;
  status: string;
  escrow_status: string;
}

export async function createDispute(
  actor: AuthenticatedUser,
  orderId: OrderId,
  input: CreateDisputeInput,
): Promise<Result<DisputeCreatedDto, DisputeError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  if (!input.dispute_reason.trim()) {
    return { ok: false, error: 'invalid_params' };
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, buyerId: true, sellerId: true, status: true },
    });

    if (order === null) return { ok: false, error: 'not_found' };
    if (order.buyerId !== actor.userId && order.sellerId !== actor.userId) {
      return { ok: false, error: 'forbidden' };
    }
    if (order.status !== 'escrowed' && order.status !== 'shipped') {
      return { ok: false, error: 'conflict' };
    }

    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'disputed',
          disputeReason: input.dispute_reason.trim(),
          disputeDescription: input.description?.trim() ?? null,
          disputeEvidenceImageIds: input.evidence_image_ids ?? [],
        },
      });

      const escrowResult = await tx.escrowAccount.updateMany({
        where: { orderId, status: 'held' },
        data: { status: 'frozen' },
      });
      if (escrowResult.count === 0) {
        throw new Error('ESCROW_NOT_HELD');
      }
    });

    void sendOrderEvent(orderId, actor.userId, 'order_disputed');

    return {
      ok: true,
      value: { order_id: orderId, status: 'disputed', escrow_status: 'frozen' },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId, orderId }, 'Failed to create dispute');
    return { ok: false, error: 'internal_error' };
  }
}
