import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { OrderId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { OrderListItemDto, OrderDetailDto, OrderStatus } from '../dto';
import { prisma } from '../../../database/db-client';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { Prisma } from '../../../database/schema/client';
import { writeLog } from './operation-log.service';
import { serializeAmount } from '../../../utils/amount';
import { logger } from '../../../utils/logger';
import { sendOrderEvent } from '../../user/services/order.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListOrdersQuery extends PageQuery {
  status?: OrderStatus | 'all';
  keyword?: string;
}

export async function listOrdersForAdmin(
  q: ListOrdersQuery,
): Promise<Result<Paginated<OrderListItemDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);
  const where: Prisma.OrderWhereInput = {};
  if (q.status !== undefined && q.status !== 'all') {
    where.status = q.status;
  }
  if (q.keyword !== undefined) {
    where.item = { name: { contains: q.keyword } };
  }

  const [total, orders] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      ...toPrismaPagination(page),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        itemId: true,
        buyerId: true,
        sellerId: true,
        status: true,
        createdAt: true,
        item: {
          select: {
            name: true,
            price: true,
          },
        },
        escrowAccount: {
          select: { status: true },
        },
      },
    }),
  ]);

  return {
    ok: true,
    value: {
      list: orders.map((order) => ({
        order_id: order.id,
        item_id: order.itemId,
        item_name: order.item.name,
        buyer_id: order.buyerId,
        seller_id: order.sellerId,
        status: order.status,
        price: serializeAmount(order.item.price),
        created_at: Math.floor(order.createdAt.getTime() / 1000),
        escrow_status: order.escrowAccount?.status ?? null,
      })),
      pagination: buildPagination(page, total),
    },
  };
}

export async function getOrderDetailForAdmin(
  orderId: OrderId,
): Promise<Result<OrderDetailDto, 'not_found' | 'internal_error'>> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      itemId: true,
      buyerId: true,
      sellerId: true,
      status: true,
      endReason: true,
      closedByAdminId: true,
      createdAt: true,
      item: {
        select: { name: true, price: true },
      },
      buyer: { select: { nickname: true } },
      seller: { select: { nickname: true } },
      escrowAccount: {
        select: { amount: true, status: true },
      },
    },
  });

  if (order === null) {
    return { ok: false, error: 'not_found' };
  }

  return {
    ok: true,
    value: {
      order_id: order.id,
      item_id: order.itemId,
      item_name: order.item.name,
      buyer_id: order.buyerId,
      seller_id: order.sellerId,
      status: order.status,
      price: serializeAmount(order.item.price),
      created_at: Math.floor(order.createdAt.getTime() / 1000),
      end_reason: order.endReason,
      closed_by_admin_id: order.closedByAdminId,
      escrow_status: order.escrowAccount?.status ?? null,
      escrow_amount: order.escrowAccount ? serializeAmount(order.escrowAccount.amount) : null,
      buyer_nickname: order.buyer.nickname,
      seller_nickname: order.seller.nickname,
    },
  };
}

export interface CloseOrderInput {
  reason: string;
}

export async function closeOrder(
  actor: AuthenticatedAdmin,
  orderId: OrderId,
  input: CloseOrderInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, itemId: true },
  });
  if (order === null) {
    return { ok: false, error: 'not_found' };
  }
  if (order.status !== 'pending_payment' && order.status !== 'disputed') {
    return { ok: false, error: 'conflict' };
  }

  await prisma.order.update({
    where: { id: orderId },
    data: {
      status: 'closed',
      endReason: input.reason,
      closedByAdminId: actor.adminId,
    },
  });
  // 关闭 pending_payment 订单时恢复商品状态 reserved → on_sale
  if (order.status === 'pending_payment') {
    await prisma.item.update({
      where: { id: order.itemId },
      data: { status: 'on_sale' },
    });
  }
  await writeLog({
    adminId: actor.adminId,
    action: 'order_close',
    targetType: 'order',
    targetId: orderId,
    meta: { reason: input.reason },
  });

  void sendOrderEvent(orderId, actor.adminId, 'order_closed');

  return { ok: true, value: undefined };
}

// ─── 争议管理 ───────────────────────────────────────────────────────

export interface MarkDisputedInput {
  reason: string;
}

export async function markDisputed(
  actor: AuthenticatedAdmin,
  orderId: OrderId,
  input: MarkDisputedInput,
): Promise<Result<OrderDetailDto, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          itemId: true,
          buyerId: true,
          sellerId: true,
          status: true,
          item: { select: { name: true, price: true } },
        },
      });
      if (order === null) return { ok: false, error: 'not_found' } as const;
      if (order.status !== 'escrowed' && order.status !== 'shipped') {
        return { ok: false, error: 'conflict' } as const;
      }

      await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'disputed',
          disputeReason: input.reason,
        },
      });

      await tx.escrowAccount.updateMany({
        where: { orderId, status: 'held' },
        data: { status: 'frozen' },
      });

      return {
        ok: true,
        value: {
          order_id: order.id,
          item_id: order.itemId,
          item_name: order.item.name,
          buyer_id: order.buyerId,
          seller_id: order.sellerId,
          status: 'disputed' as const,
          price: serializeAmount(order.item.price),
          created_at: Math.floor(Date.now() / 1000),
          end_reason: null,
          closed_by_admin_id: null,
        },
      } as const;
    });

    if (result.ok) {
      await writeLog({
        adminId: actor.adminId,
        action: 'order_mark_disputed',
        targetType: 'order',
        targetId: orderId,
        meta: { reason: input.reason },
      });
    }

    return result;
  } catch (err) {
    logger.error({ err, orderId, adminId: actor.adminId }, 'Failed to mark disputed');
    return { ok: false, error: 'internal_error' };
  }
}

export interface ResolveDisputeInput {
  dispute_result: 'rejected_continue' | 'complete_order' | 'refund_buyer' | 'platform_closed';
  admin_note?: string;
  fund_action?: 'refund_buyer' | 'complete_order';
}

export async function resolveDispute(
  actor: AuthenticatedAdmin,
  orderId: OrderId,
  input: ResolveDisputeInput,
): Promise<Result<OrderDetailDto, 'not_found' | 'conflict' | 'invalid_params' | 'internal_error'>> {
  // 参数校验
  if (input.dispute_result === 'platform_closed') {
    if (input.fund_action === undefined) {
      return { ok: false, error: 'invalid_params' };
    }
  } else {
    if (input.fund_action !== undefined) {
      return { ok: false, error: 'invalid_params' };
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          itemId: true,
          buyerId: true,
          sellerId: true,
          status: true,
          item: { select: { name: true, price: true, status: true } },
        },
      });
      if (order === null) return { ok: false, error: 'not_found' } as const;
      if (order.status !== 'disputed') return { ok: false, error: 'conflict' } as const;

      const escrow = await tx.escrowAccount.findUnique({
        where: { orderId },
        select: { id: true, amount: true, status: true, buyerId: true, sellerId: true },
      });

      // 确定订单/托管/商品目标状态
      let orderStatus: string;
      let escrowStatus: string;
      let itemStatus: string | null = null;

      switch (input.dispute_result) {
        case 'rejected_continue':
          orderStatus = 'escrowed';
          escrowStatus = 'held';
          break;
        case 'complete_order':
          orderStatus = 'completed';
          escrowStatus = 'released';
          itemStatus = 'sold';
          break;
        case 'refund_buyer':
          orderStatus = 'refunded';
          escrowStatus = 'refunded';
          itemStatus = 'on_sale';
          break;
        case 'platform_closed':
          orderStatus = 'closed';
          escrowStatus = input.fund_action === 'refund_buyer' ? 'refunded' : 'released';
          itemStatus = 'off_shelf';
          break;
      }

      // 执行资金操作
      if (escrow !== null && (escrowStatus === 'refunded' || escrowStatus === 'released')) {
        if (escrowStatus === 'refunded') {
          // 退款给买家
          const buyerWallet = await tx.wallet.findUnique({
            where: { userId: escrow.buyerId },
            select: { userId: true, availableBalance: true },
          });
          if (buyerWallet !== null) {
            const newBalance = buyerWallet.availableBalance + escrow.amount;
            await tx.wallet.update({
              where: { userId: buyerWallet.userId },
              data: { availableBalance: newBalance },
            });
            await tx.walletTransaction.create({
              data: {
                walletUserId: buyerWallet.userId,
                orderId,
                type: 'refund',
                amount: escrow.amount,
                balanceAfter: newBalance,
                reason: `争议裁决退款: ${input.dispute_result}`,
              },
            });
          }
        } else {
          // 结算给卖家
          const sellerWallet = await tx.wallet.findUnique({
            where: { userId: escrow.sellerId },
            select: { userId: true, availableBalance: true },
          });
          if (sellerWallet !== null) {
            const newBalance = sellerWallet.availableBalance + escrow.amount;
            await tx.wallet.update({
              where: { userId: sellerWallet.userId },
              data: { availableBalance: newBalance },
            });
            await tx.walletTransaction.create({
              data: {
                walletUserId: sellerWallet.userId,
                orderId,
                type: 'settlement',
                amount: escrow.amount,
                balanceAfter: newBalance,
                reason: `争议裁决结算: ${input.dispute_result}`,
              },
            });
          }
        }
      }

      // 更新托管状态
      if (escrow !== null) {
        await tx.escrowAccount.update({
          where: { orderId },
          data: { status: escrowStatus as 'held' | 'released' | 'refunded' | 'frozen' | 'closed' },
        });
      }

      // 更新订单
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: orderStatus as 'escrowed' | 'completed' | 'refunded' | 'closed',
          disputeResult: input.dispute_result,
          endReason: input.admin_note ?? null,
          ...(input.dispute_result === 'platform_closed' ? { closedByAdminId: actor.adminId } : {}),
        },
      });

      // 更新商品状态
      if (itemStatus !== null) {
        await tx.item.update({
          where: { id: order.itemId },
          data: {
            status: itemStatus as 'sold' | 'on_sale' | 'off_shelf',
            ...(itemStatus === 'off_shelf'
              ? { offShelfReason: 'admin_violation', offShelfPreviousStatus: order.item.status }
              : {}),
          },
        });
      }

      return {
        ok: true,
        value: {
          order_id: order.id,
          item_id: order.itemId,
          item_name: order.item.name,
          buyer_id: order.buyerId,
          seller_id: order.sellerId,
          status: orderStatus as OrderStatus,
          price: serializeAmount(order.item.price),
          created_at: Math.floor(Date.now() / 1000),
          end_reason: input.admin_note ?? null,
          closed_by_admin_id: input.dispute_result === 'platform_closed' ? actor.adminId : null,
        },
      } as const;
    });

    if (result.ok) {
      await writeLog({
        adminId: actor.adminId,
        action: 'order_resolve_dispute',
        targetType: 'order',
        targetId: orderId,
        meta: {
          dispute_result: input.dispute_result,
          fund_action: input.fund_action,
          admin_note: input.admin_note,
        },
      });

      const eventMap: Record<string, string> = {
        completed: 'dispute_resolved_complete',
        refunded: 'dispute_resolved_refund',
        closed: 'dispute_resolved_close',
      };
      const event = eventMap[result.value.status];
      if (event) {
        void sendOrderEvent(
          orderId,
          actor.adminId,
          event as
            | 'dispute_resolved_complete'
            | 'dispute_resolved_refund'
            | 'dispute_resolved_close',
        );
      }
    }

    return result;
  } catch (err) {
    logger.error({ err, orderId, adminId: actor.adminId }, 'Failed to resolve dispute');
    return { ok: false, error: 'internal_error' };
  }
}
