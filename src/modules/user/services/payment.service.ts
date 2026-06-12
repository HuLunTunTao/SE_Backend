// 模拟支付 service —— 不接入真实 SDK / 网关，使用模拟钱包扣减 + 模拟托管。
// 状态约束：
//   - payOrder：仅当 order.status === 'pending_payment' && paidAt === null 时允许
//   - 事务内完成：钱包扣款 + 钱包流水 + 托管创建 + 订单状态 + 商品状态
//   - refundPaidOrderInTx：必须在调用方事务内执行，模拟退款恢复余额
//   - settleEscrowToSellerInTx：必须在调用方事务内执行，模拟结算给卖家
//
// 金额全部使用整数分；API 层通过 amount.ts 工具与两位小数字符串互转。

import { randomUUID } from 'node:crypto';

import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import type { Result } from '../../../utils/result';
import type { OrderId } from '../../../utils/ids';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import { toUnixSeconds } from '../../../utils/time';
import { serializeAmount } from '../../../utils/amount';
import type { OrderPaymentDto } from '../dto';
import { ensureUserCanWrite } from './user-write-guard.service';
import { sendOrderEvent } from './order.service';

export type PayOrderError =
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'wallet_not_found'
  | 'wallet_unavailable'
  | 'insufficient_balance'
  | 'internal_error';

export type EscrowTransferError = 'conflict' | 'wallet_not_found' | 'wallet_unavailable';

/**
 * 买家对 pending_payment 未付订单发起模拟钱包付款。
 * 事务内完成：余额校验 → 扣减 → 写流水 → 创建托管 → 订单 escrowed → 商品 trading。
 * 幂等：若已付款成功（paidAt !== null 且托管已存在），返回当前结果（200）。
 */
export async function payOrder(
  actor: AuthenticatedUser,
  orderId: OrderId,
): Promise<Result<OrderPaymentDto, PayOrderError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // 1. 查订单
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            buyerId: true,
            sellerId: true,
            itemId: true,
            status: true,
            paidAt: true,
            paymentTxnId: true,
            priceAtOrder: true,
          },
        });
        if (order === null) {
          return { ok: false, error: 'not_found' } as const;
        }
        if (order.buyerId !== actor.userId) {
          return { ok: false, error: 'forbidden' } as const;
        }
        if (order.status !== 'pending_payment') {
          return { ok: false, error: 'conflict' } as const;
        }

        // 2. 幂等检查：已付款且托管已存在 → 返回当前结果
        if (order.paidAt !== null) {
          const existingEscrow = await tx.escrowAccount.findUnique({
            where: { orderId },
            select: { id: true, amount: true },
          });
          if (existingEscrow !== null) {
            const wallet = await tx.wallet.findUnique({
              where: { userId: actor.userId },
              select: { availableBalance: true },
            });
            return {
              ok: true,
              value: {
                order_id: order.id,
                status: 'escrowed' as const,
                paid_at: toUnixSeconds(order.paidAt),
                payment_txn_id: order.paymentTxnId ?? '',
                wallet_balance: serializeAmount(wallet?.availableBalance ?? 0),
                escrow_amount: serializeAmount(existingEscrow.amount),
              },
            } as const;
          }
        }

        if (order.paidAt !== null) {
          return { ok: false, error: 'conflict' } as const;
        }

        // 3. 查商品状态
        const item = await tx.item.findUnique({
          where: { id: order.itemId },
          select: { id: true, status: true, price: true },
        });
        if (item?.status !== 'reserved') {
          return { ok: false, error: 'conflict' } as const;
        }

        // 4. 查买家钱包
        const wallet = await tx.wallet.findUnique({
          where: { userId: actor.userId },
          select: { userId: true, availableBalance: true, status: true },
        });
        if (wallet === null) {
          return { ok: false, error: 'wallet_not_found' } as const;
        }
        if (wallet.status !== 'active') {
          return { ok: false, error: 'wallet_unavailable' } as const;
        }

        // 5. 计算订单金额（优先用价格快照）
        const orderAmount: number = order.priceAtOrder ?? item.price;
        const balance: number = wallet.availableBalance;
        if (balance < orderAmount) {
          return { ok: false, error: 'insufficient_balance' } as const;
        }

        // 6. 幂等检查：是否已有托管记录（防并发）
        const existingEscrow = await tx.escrowAccount.findUnique({
          where: { orderId },
          select: { id: true },
        });
        if (existingEscrow !== null) {
          return { ok: false, error: 'conflict' } as const;
        }

        // 7. 扣减余额
        const newBalance: number = balance - orderAmount;
        await tx.wallet.update({
          where: { userId: actor.userId },
          data: { availableBalance: newBalance },
        });

        // 8. 写钱包流水
        const paymentTxnId = `MOCK-PAY-${randomUUID()}`;
        await tx.walletTransaction.create({
          data: {
            walletUserId: actor.userId,
            orderId,
            type: 'payment_hold',
            amount: orderAmount,
            balanceAfter: newBalance,
            reason: `订单 #${String(orderId)} 付款`,
          },
        });

        // 9. 创建托管记录
        await tx.escrowAccount.create({
          data: {
            orderId,
            buyerId: order.buyerId,
            sellerId: order.sellerId,
            amount: orderAmount,
            status: 'held',
          },
        });

        // 10. 更新订单状态
        const updatedOrder = await tx.order.update({
          where: { id: orderId },
          data: { status: 'escrowed', paidAt: new Date(), paymentTxnId },
          select: { id: true, status: true, paidAt: true, paymentTxnId: true },
        });

        // 11. 更新商品状态
        await tx.item.update({
          where: { id: order.itemId },
          data: { status: 'trading' },
        });

        if (updatedOrder.paidAt === null || updatedOrder.paymentTxnId === null) {
          return { ok: false, error: 'internal_error' } as const;
        }

        logger.info({ orderId, paymentTxnId }, 'Simulated wallet payment + escrow created');

        return {
          ok: true,
          value: {
            order_id: updatedOrder.id,
            status: updatedOrder.status,
            paid_at: toUnixSeconds(updatedOrder.paidAt),
            payment_txn_id: updatedOrder.paymentTxnId,
            wallet_balance: serializeAmount(newBalance),
            escrow_amount: serializeAmount(orderAmount),
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    if (result.ok) {
      void sendOrderEvent(orderId, actor.userId, 'order_paid');
    }

    return result;
  } catch (err) {
    if (isSerializableConflict(err)) {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, orderId }, 'Failed to process simulated wallet payment');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 内部 helper：取消已付款订单时模拟"退款"。
 * 恢复买家钱包余额 + 写 refund 流水 + 释放托管。
 * 必须在外层 cancelOrder 的事务里调用，本函数不开新事务；失败直接 throw 让外层回滚。
 * 退款缺任一步都会造成买家余额/托管状态不一致，因此异常必须冒泡并回滚整个取消事务。
 */
export async function refundPaidOrderInTx(
  tx: Prisma.TransactionClient,
  orderId: OrderId,
): Promise<void> {
  // 查托管记录获取退款金额
  const escrow = await tx.escrowAccount.findUnique({
    where: { orderId },
    select: { id: true, buyerId: true, amount: true, status: true },
  });

  if (escrow !== null && escrow.status === 'held') {
    // 恢复买家余额（不检查 wallet.status，退款允许绕过冻结）
    const wallet = await tx.wallet.findUnique({
      where: { userId: escrow.buyerId },
      select: { availableBalance: true },
    });
    if (wallet !== null) {
      const restoredBalance: number = wallet.availableBalance + escrow.amount;
      await tx.wallet.update({
        where: { userId: escrow.buyerId },
        data: { availableBalance: restoredBalance },
      });
      // 写退款流水
      await tx.walletTransaction.create({
        data: {
          walletUserId: escrow.buyerId,
          orderId,
          type: 'refund',
          amount: escrow.amount,
          balanceAfter: restoredBalance,
          reason: `订单 #${String(orderId)} 退款`,
        },
      });
    }
    // 释放托管
    await tx.escrowAccount.update({
      where: { orderId },
      data: { status: 'refunded' },
    });
  }

  await tx.order.update({
    where: { id: orderId },
    data: { refundedAt: new Date() },
  });
  logger.info({ orderId }, 'Simulated refund issued (wallet balance restored)');
}

/**
 * 内部 helper：买家确认收货时模拟"结算"。
 * 托管 held → released，卖家钱包入账并写 settlement 流水。
 * 必须在外层 completeOrder 的事务里调用，本函数不开新事务。
 * 结算的业务前置失败返回 Result，让确认收货路由优雅映射为 conflict/internal error。
 */
export async function settleEscrowToSellerInTx(
  tx: Prisma.TransactionClient,
  orderId: OrderId,
): Promise<Result<void, EscrowTransferError>> {
  const escrow = await tx.escrowAccount.findUnique({
    where: { orderId },
    select: { sellerId: true, amount: true, status: true },
  });

  if (escrow?.status !== 'held') {
    return { ok: false, error: 'conflict' };
  }

  const sellerWallet = await tx.wallet.findUnique({
    where: { userId: escrow.sellerId },
    select: { availableBalance: true, status: true },
  });
  if (sellerWallet === null) {
    return { ok: false, error: 'wallet_not_found' };
  }
  if (sellerWallet.status !== 'active') {
    return { ok: false, error: 'wallet_unavailable' };
  }

  const settledBalance: number = sellerWallet.availableBalance + escrow.amount;
  await tx.wallet.update({
    where: { userId: escrow.sellerId },
    data: { availableBalance: settledBalance },
  });

  await tx.walletTransaction.create({
    data: {
      walletUserId: escrow.sellerId,
      orderId,
      type: 'settlement',
      amount: escrow.amount,
      balanceAfter: settledBalance,
      reason: `订单 #${String(orderId)} 结算`,
    },
  });

  await tx.escrowAccount.update({
    where: { orderId },
    data: { status: 'released' },
  });

  logger.info({ orderId }, 'Simulated escrow released to seller');
  return { ok: true, value: undefined };
}

function isSerializableConflict(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
}
