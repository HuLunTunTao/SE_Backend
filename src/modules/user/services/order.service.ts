// 订单 service —— 下单 / 列表 / 详情 / 状态流转。
// 状态机（MVP-1 目标）：
//   pending_payment --(buyer pay)--> escrowed   item: reserved→trading
//   pending_payment --(buyer/seller cancel)--> cancelled  item: reserved→on_sale
//   escrowed        --(buyer/seller cancel)--> refunded   item: trading→on_sale  (mock refund)
//   escrowed        --(seller ship)--> shipped            item: trading
//   shipped         --(buyer complete)--> completed       item: trading→sold
// 每次状态流转都要在事务里联动 Item.status，避免半态。

import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import type { Result } from '../../../utils/result';
import { logger } from '../../../utils/logger';
import type { ItemId, OrderId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { toUnixSeconds } from '../../../utils/time';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type {
  MyOrderListItemDto,
  MyOrderDetailDto,
  OrderCreatedDto,
  OrderTransitionDto,
  MyOrderRoleFilter,
  MyOrderStatusFilter,
  OrderCounterpartyDto,
  OrderStatus,
  ItemStatus,
} from '../dto';
import { ensureUserCanWrite } from './user-write-guard.service';
import { refundPaidOrderInTx, settleEscrowToSellerInTx } from './payment.service';
import { getImageUrlMap } from './image.service';
import { serializeAmount } from '../../../utils/amount';
import { sendSystemMessage, findOrCreateConversation } from './chat/system-message.service';
import type { SystemEvent } from './chat/system-events';
import { enqueueUserInterestTask } from '../../ai/services/user-interest-embedding.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export async function sendOrderEvent(
  orderId: number,
  senderId: number,
  event: SystemEvent,
): Promise<void> {
  try {
    const o = await prisma.order.findUnique({
      where: { id: orderId },
      select: { buyerId: true, sellerId: true, itemId: true },
    });
    if (o === null) return;
    const convId = await findOrCreateConversation(o.buyerId, o.sellerId, o.itemId);
    if (convId === null) return;
    void sendSystemMessage({ conversationId: convId, senderId, systemEvent: event, orderId });
  } catch {
    // silently ignore system message failures
  }
}

// ─── 下单 ────────────────────────────────────────────────────────────

/**
 * 买家对在售商品下单。
 *
 * 实现（事务）：
 *  1) 校验买家身份、用户状态
 *  2) 查商品，校验 on_sale
 *  3) 校验非自购
 *  4) 校验无有效订单（pending_payment | escrowed | shipped | disputed）
 *  5) 条件更新商品状态 on_sale → reserved（防并发）
 *  6) 创建订单，status=pending_payment，写入价格快照
 */
export async function createOrder(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<
  Result<
    OrderCreatedDto,
    'invalid_params' | 'not_found' | 'forbidden' | 'conflict' | 'internal_error'
  >
> {
  if (actor.token.role === 'guest') {
    return { ok: false, error: 'forbidden' };
  }

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const [actorRecord, item] = await Promise.all([
          tx.user.findUnique({
            where: { id: actor.userId },
            select: { status: true, bannedUntil: true },
          }),
          tx.item.findUnique({
            where: { id: itemId },
            select: { id: true, sellerId: true, status: true, price: true },
          }),
        ]);

        if (item === null) {
          return { ok: false, error: 'not_found' } as const;
        }
        if (item.status !== 'on_sale') {
          return { ok: false, error: 'conflict' } as const;
        }
        if (item.sellerId === actor.userId) {
          return { ok: false, error: 'invalid_params' } as const;
        }
        if (
          actorRecord === null ||
          (actorRecord.status === 'banned' &&
            (actorRecord.bannedUntil === null || actorRecord.bannedUntil > new Date()))
        ) {
          return { ok: false, error: 'forbidden' } as const;
        }

        const activeOrderCount = await tx.order.count({
          where: {
            itemId,
            status: { in: ['pending_payment', 'escrowed', 'shipped', 'disputed'] },
          },
        });
        if (activeOrderCount > 0) {
          return { ok: false, error: 'conflict' } as const;
        }

        // 条件更新商品状态：只在 on_sale 时才能锁定，防并发
        const updateResult = await tx.item.updateMany({
          where: { id: itemId, status: 'on_sale' },
          data: { status: 'reserved' },
        });
        if (updateResult.count === 0) {
          return { ok: false, error: 'conflict' } as const;
        }

        const order = await tx.order.create({
          data: {
            itemId,
            buyerId: actor.userId,
            sellerId: item.sellerId,
            status: 'pending_payment',
            priceAtOrder: item.price,
          },
          select: {
            id: true,
            itemId: true,
            buyerId: true,
            sellerId: true,
            status: true,
            priceAtOrder: true,
            createdAt: true,
          },
        });

        return {
          ok: true,
          value: {
            order_id: order.id,
            item_id: order.itemId,
            buyer_id: order.buyerId,
            seller_id: order.sellerId,
            status: 'pending_payment',
            price_at_order: serializeAmount(order.priceAtOrder ?? item.price),
            created_at: toUnixSeconds(order.createdAt),
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    if (result.ok) {
      void sendOrderEvent(result.value.order_id, result.value.buyer_id, 'order_created');
    }

    return result;
  } catch (err) {
    if (isSerializableConflict(err)) {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, itemId, userId: actor.userId }, 'Failed to create order');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 列表 / 详情 ─────────────────────────────────────────────────────

export interface ListMyOrdersQuery extends PageQuery {
  role?: MyOrderRoleFilter;
  status?: MyOrderStatusFilter;
}

/**
 * 我的订单列表（默认 role=all，包含买家和卖家身份的订单）。
 *
 * 实现：
 *  1) where 按 role 拼：
 *     - 'buyer'  → buyerId=userId
 *     - 'seller' → sellerId=userId
 *     - 'all'/undefined → OR: [{buyerId},{sellerId}]
 *  2) status 非 'all' 时追加 status filter
 *  3) include item: { name, price, imageIds }，counterparty 用 buyer/seller relation
 *  4) item_cover = item.imageIds[0] 对应 URL
 *  5) role 字段：order.buyerId === actor.userId ? 'buyer' : 'seller'
 *  6) counterparty.contact 在 status='trading'/'completed' 时返回真实值，其它返回 null
 */
export async function listMyOrders(
  actor: AuthenticatedUser,
  q: ListMyOrdersQuery,
): Promise<Result<Paginated<MyOrderListItemDto>, 'internal_error'>> {
  try {
    const page = normalizePageQuery(q);
    const where: Prisma.OrderWhereInput = toOrderRoleWhere(actor.userId, q.role);
    if (q.status !== undefined && q.status !== 'all') {
      where.status = q.status;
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
          updatedAt: true,
          item: {
            select: {
              name: true,
              price: true,
              imageIds: true,
            },
          },
          buyer: {
            select: {
              id: true,
              nickname: true,
              contact: true,
            },
          },
          seller: {
            select: {
              id: true,
              nickname: true,
              contact: true,
            },
          },
        },
      }),
    ]);

    const coverUrlMap = await getImageUrlMap(
      orders.flatMap((order) => order.item.imageIds.slice(0, 1)),
    );

    return {
      ok: true,
      value: {
        list: orders.map((order) => toOrderListItemDto(order, actor.userId, coverUrlMap)),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to list user orders');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 订单详情。仅本人为买家或卖家可读，否则 'not_found'（避免泄露存在性）。
 *
 * 实现：
 *  1) findUnique + include item, buyer, seller
 *  2) order.buyerId !== actor.userId && order.sellerId !== actor.userId → 'not_found'
 *  3) closed_reason 在 status='closed' 时填实际值，否则 null
 *  4) 模拟支付字段（paid_at / payment_txn_id / refunded_at）原样回传给本人
 */
export async function getMyOrderDetail(
  actor: AuthenticatedUser,
  orderId: OrderId,
): Promise<Result<MyOrderDetailDto, 'not_found' | 'internal_error'>> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        itemId: true,
        buyerId: true,
        sellerId: true,
        status: true,
        endReason: true,
        paidAt: true,
        paymentTxnId: true,
        refundedAt: true,
        priceAtOrder: true,
        quantity: true,
        proposedPrice: true,
        bargainNote: true,
        handoverMethod: true,
        handoverLocation: true,
        remark: true,
        sellerNote: true,
        shippedAt: true,
        shippingMethod: true,
        shippingLocation: true,
        shippingNote: true,
        shippingEvidenceImageIds: true,
        disputeReason: true,
        disputeDescription: true,
        disputeEvidenceImageIds: true,
        disputeResult: true,
        createdAt: true,
        updatedAt: true,
        escrowAccount: {
          select: { amount: true, status: true },
        },
        item: {
          select: {
            name: true,
            category: true,
            price: true,
            imageIds: true,
          },
        },
        buyer: {
          select: {
            id: true,
            nickname: true,
            contact: true,
          },
        },
        seller: {
          select: {
            id: true,
            nickname: true,
            contact: true,
          },
        },
        review: {
          select: {
            id: true,
            descriptionScore: true,
            communicationScore: true,
            fulfillmentScore: true,
            content: true,
            createdAt: true,
          },
        },
      },
    });

    if (order === null || (order.buyerId !== actor.userId && order.sellerId !== actor.userId)) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        ...toOrderListItemDto(
          order,
          actor.userId,
          await getImageUrlMap(order.item.imageIds.slice(0, 1)),
        ),
        end_reason: order.endReason,
        item_category: order.item.category,
        paid_at: order.paidAt === null ? null : toUnixSeconds(order.paidAt),
        payment_txn_id: order.paymentTxnId,
        refunded_at: order.refundedAt === null ? null : toUnixSeconds(order.refundedAt),
        quantity: order.quantity,
        proposed_price: order.proposedPrice === null ? null : serializeAmount(order.proposedPrice),
        bargain_note: order.bargainNote,
        handover_method: order.handoverMethod,
        handover_location: order.handoverLocation,
        remark: order.remark,
        seller_note: order.sellerNote,
        shipped_at: order.shippedAt === null ? null : toUnixSeconds(order.shippedAt),
        shipping_method: order.shippingMethod,
        shipping_location: order.shippingLocation,
        shipping_note: order.shippingNote,
        shipping_evidence_image_ids: order.shippingEvidenceImageIds,
        dispute_reason: order.disputeReason,
        dispute_description: order.disputeDescription,
        dispute_evidence_image_ids: order.disputeEvidenceImageIds,
        dispute_result: order.disputeResult,
        escrow_amount:
          order.escrowAccount === null || order.escrowAccount === undefined
            ? null
            : serializeAmount(order.escrowAccount.amount),
        escrow_status: order.escrowAccount?.status ?? null,
        review:
          order.review === null
            ? null
            : {
                review_id: order.review.id,
                description_score: order.review.descriptionScore,
                communication_score: order.review.communicationScore,
                fulfillment_score: order.review.fulfillmentScore,
                content: order.review.content,
                created_at: toUnixSeconds(order.review.createdAt),
              },
      },
    };
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to get user order detail');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 状态流转 ────────────────────────────────────────────────────────

/**
 * 卖家确认接单：escrowed → shipped（MVP-1 后续阶段，暂时保留兼容）。
 *
 * 在 MVP-1 第一段中，付款后订单自动进入 escrowed，商品自动进入 trading，
 * 卖家确认步骤暂时简化为：escrowed → shipped（后续发货流程再用）。
 * 当前阶段此接口保留但不再作为主流程必需步骤。
 */
export async function confirmOrderBySeller(
  actor: AuthenticatedUser,
  orderId: OrderId,
): Promise<Result<MyOrderDetailDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>> {
  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }

    let shipBuyerId = 0;
    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          sellerId: true,
          buyerId: true,
          itemId: true,
          status: true,
          paidAt: true,
          item: { select: { status: true } },
        },
      });
      if (order === null) {
        return { ok: false, error: 'not_found' } as const;
      }
      shipBuyerId = order.buyerId;
      if (order.sellerId !== actor.userId) {
        return { ok: false, error: 'forbidden' } as const;
      }
      if (order.status !== 'escrowed') {
        return { ok: false, error: 'conflict' } as const;
      }
      if (order.paidAt === null) {
        return { ok: false, error: 'conflict' } as const;
      }
      if (order.item.status !== 'trading') {
        return { ok: false, error: 'conflict' } as const;
      }

      const [updatedOrder, updatedItem] = await Promise.all([
        tx.order.update({
          where: { id: orderId },
          data: { status: 'shipped', shippedAt: new Date() },
          select: { id: true, status: true, itemId: true },
        }),
        tx.item.update({
          where: { id: order.itemId },
          data: { status: 'trading' },
          select: { status: true },
        }),
      ]);

      return {
        ok: true,
        value: toOrderTransitionDto(
          updatedOrder.id,
          updatedOrder.status,
          updatedOrder.itemId,
          updatedItem.status,
        ),
      } as const;
    });

    if (result.ok) {
      void sendOrderEvent(orderId, actor.userId, 'order_shipped');
      if (shipBuyerId > 0) void enqueueUserInterestTask(shipBuyerId);
      // 返回完整订单详情，包含 shipped_at
      return getMyOrderDetail(actor, orderId);
    }

    return result;
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to confirm order');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 取消订单。
 *  - pending_payment 阶段：买家或卖家任一方均可取消 → cancelled；item: reserved → on_sale
 *  - escrowed 阶段：买家或卖家任一方均可协商取消 → refunded；item: trading → on_sale（mock refund）
 *  - 其它状态：'conflict'
 *
 * 实现（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) actor 既不是 buyer 也不是 seller → 'forbidden'
 *  3) status 非 'pending_payment' / 'escrowed' → 'conflict'
 *  4) tx.order.update({ status: pending_payment -> cancelled, escrowed -> refunded })
 *  5) 若原 status === 'escrowed'：tx.item.update({ status: 'on_sale' })，mock refund
 *     若原 status === 'pending_payment'：item.status reserved → on_sale
 *  6) 返回 OrderTransitionDto
 */
export interface CancelOrderInput {
  reason?: string;
}

export async function cancelOrder(
  actor: AuthenticatedUser,
  orderId: OrderId,
  input: CancelOrderInput,
): Promise<Result<OrderTransitionDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>> {
  try {
    let cancelBuyerId = 0;
    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          buyerId: true,
          sellerId: true,
          itemId: true,
          status: true,
          paidAt: true,
          refundedAt: true,
          item: { select: { status: true } },
        },
      });
      if (order === null) {
        return { ok: false, error: 'not_found' } as const;
      }
      cancelBuyerId = order.buyerId;
      if (order.buyerId !== actor.userId && order.sellerId !== actor.userId) {
        return { ok: false, error: 'forbidden' } as const;
      }
      if (
        order.status !== 'pending_payment' &&
        order.status !== 'escrowed' &&
        order.status !== 'shipped'
      ) {
        return { ok: false, error: 'conflict' } as const;
      }
      // Spec(05/03):shipped 时买家不可单方取消(只能确认收货或发起争议),
      // 仅卖家可主动取消并认定退款。前端虽已隐藏买家入口,此处补后端强校验防绕过。
      if (order.status === 'shipped' && order.sellerId !== actor.userId) {
        return { ok: false, error: 'forbidden' } as const;
      }

      const endReason = normalizeClosedReason(input.reason);
      const nextOrderStatus: OrderStatus =
        order.status === 'pending_payment' ? 'cancelled' : 'refunded';
      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: {
          status: nextOrderStatus,
          endReason,
        },
        select: { id: true, status: true, itemId: true },
      });

      // 如果已付款（escrowed），mock 退款：恢复余额 + 写流水 + 释放托管
      if (order.paidAt !== null && order.refundedAt === null) {
        await refundPaidOrderInTx(tx, orderId);
      }

      let itemStatus = order.item.status;
      // reserved → on_sale（pending_payment 阶段取消）或 trading → on_sale（escrowed 阶段取消）
      if (order.item.status === 'reserved' || order.item.status === 'trading') {
        const updatedItem = await tx.item.update({
          where: { id: order.itemId },
          data: { status: 'on_sale' },
          select: { status: true },
        });
        itemStatus = updatedItem.status;
      }

      return {
        ok: true,
        value: toOrderTransitionDto(
          updatedOrder.id,
          updatedOrder.status,
          updatedOrder.itemId,
          itemStatus,
        ),
      } as const;
    });

    if (result.ok) {
      const status = result.value.status;
      void sendOrderEvent(
        orderId,
        actor.userId,
        status === 'refunded' ? 'order_refunded' : 'order_cancelled',
      );
      if (cancelBuyerId > 0) void enqueueUserInterestTask(cancelBuyerId);
    }

    return result;
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to cancel order');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 买家确认收货：shipped → completed；同时 Item.status: trading → sold，并释放模拟托管给卖家。
 *
 * 实现（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) order.buyerId !== actor.userId → 'forbidden'
 *  3) status !== 'shipped' → 'conflict'
 *  4) settleEscrowToSellerInTx：托管 held → released，卖家钱包入账并写 settlement 流水
 *  5) tx.order.update({ status: 'completed' })
 *     tx.item.update({ where: { id: itemId }, data: { status: 'sold' } })
 *  6) 返回 OrderTransitionDto
 */
export async function completeOrderByBuyer(
  actor: AuthenticatedUser,
  orderId: OrderId,
): Promise<Result<OrderTransitionDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>> {
  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }

    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          buyerId: true,
          itemId: true,
          status: true,
          item: { select: { status: true } },
        },
      });
      if (order === null) {
        return { ok: false, error: 'not_found' } as const;
      }
      if (order.buyerId !== actor.userId) {
        return { ok: false, error: 'forbidden' } as const;
      }
      if (order.status !== 'shipped') {
        return { ok: false, error: 'conflict' } as const;
      }
      if (order.item.status !== 'trading') {
        return { ok: false, error: 'conflict' } as const;
      }

      const settlementResult = await settleEscrowToSellerInTx(tx, orderId);
      if (!settlementResult.ok) {
        return { ok: false, error: 'conflict' } as const;
      }

      const [updatedOrder, updatedItem] = await Promise.all([
        tx.order.update({
          where: { id: orderId },
          data: { status: 'completed' },
          select: { id: true, status: true, itemId: true },
        }),
        tx.item.update({
          where: { id: order.itemId },
          data: { status: 'sold' },
          select: { status: true },
        }),
      ]);

      return {
        ok: true,
        value: toOrderTransitionDto(
          updatedOrder.id,
          updatedOrder.status,
          updatedOrder.itemId,
          updatedItem.status,
        ),
      } as const;
    });

    if (result.ok) {
      void sendOrderEvent(orderId, actor.userId, 'order_completed');
      void enqueueUserInterestTask(actor.userId);
    }

    return result;
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to complete order');
    return { ok: false, error: 'internal_error' };
  }
}

interface OrderListRecord {
  id: number;
  itemId: number;
  buyerId: number;
  sellerId: number;
  status: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
  item: {
    name: string;
    price: unknown;
    imageIds: number[];
  };
  buyer: {
    id: number;
    nickname: string;
    contact: string | null;
  };
  seller: {
    id: number;
    nickname: string;
    contact: string | null;
  };
}

function toOrderRoleWhere(
  userId: number,
  role: MyOrderRoleFilter | undefined,
): Prisma.OrderWhereInput {
  switch (role) {
    case 'buyer':
      return { buyerId: userId };
    case 'seller':
      return { sellerId: userId };
    case 'all':
    case undefined:
      return { OR: [{ buyerId: userId }, { sellerId: userId }] };
  }
}

function toOrderListItemDto(
  order: OrderListRecord,
  actorUserId: number,
  imageUrlMap: Map<number, string>,
): MyOrderListItemDto {
  const role = order.buyerId === actorUserId ? 'buyer' : 'seller';
  const counterparty = role === 'buyer' ? order.seller : order.buyer;

  return {
    order_id: order.id,
    item_id: order.itemId,
    item_name: order.item.name,
    item_cover: getFirstImageUrl(order.item.imageIds, imageUrlMap),
    price: serializeAmount(order.item.price as number),
    role,
    counterparty: toOrderCounterpartyDto(counterparty, order.status),
    status: order.status,
    created_at: toUnixSeconds(order.createdAt),
    updated_at: toUnixSeconds(order.updatedAt),
  };
}

function getFirstImageUrl(
  imageIds: readonly number[],
  imageUrlMap: Map<number, string>,
): string | null {
  const firstImageId = imageIds[0];
  return firstImageId === undefined ? null : (imageUrlMap.get(firstImageId) ?? null);
}

function toOrderCounterpartyDto(
  user: OrderListRecord['buyer'],
  orderStatus: OrderStatus,
): OrderCounterpartyDto {
  return {
    user_id: user.id,
    nickname: user.nickname,
    contact: canSeeCounterpartyContact(orderStatus) ? user.contact : null,
  };
}

function canSeeCounterpartyContact(orderStatus: OrderStatus): boolean {
  return (
    orderStatus === 'escrowed' ||
    orderStatus === 'shipped' ||
    orderStatus === 'disputed' ||
    orderStatus === 'completed' ||
    orderStatus === 'refunded' ||
    orderStatus === 'closed'
  );
}

function normalizeClosedReason(reason: string | undefined): string {
  if (reason === undefined || reason.trim().length === 0) {
    return '用户取消';
  }

  return reason.trim();
}

function toOrderTransitionDto(
  orderId: number,
  orderStatus: OrderStatus,
  itemId: number,
  itemStatus: ItemStatus,
): OrderTransitionDto {
  return {
    order_id: orderId,
    status: orderStatus,
    item_id: itemId,
    item_status: itemStatus,
  };
}

function isSerializableConflict(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
}
