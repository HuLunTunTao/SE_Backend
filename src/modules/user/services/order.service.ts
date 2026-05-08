// 订单 service —— 下单 / 列表 / 详情 / 状态流转。
// 状态机（参见 docs/产品抽象.md 第三节）：
//   pending  --(seller confirm)--> trading
//   pending  --(buyer/seller cancel)--> closed   item: on_sale
//   trading  --(buyer/seller cancel)--> closed   item: on_sale
//   trading  --(buyer complete)--> completed     item: sold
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
import { refundPaidOrderInTx } from './payment.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 下单 ────────────────────────────────────────────────────────────

/**
 * 买家对在售商品下单。
 *
 * 实现：
 *  1) prisma.item.findUnique；不存在 → 'not_found'
 *  2) item.status !== 'on_sale' → 'conflict'
 *  3) item.sellerId === actor.userId → 'invalid_params'（不能买自己的）
 *  4) 该商品已存在 status in {pending, trading} 的订单 → 'conflict'
 *     （ER 图里说"同一时刻只能有一条进行中的订单"）
 *  5) actor.status banned → 'forbidden'
 *  6) prisma.order.create({ data: { itemId, buyerId: actor.userId, sellerId: item.sellerId, status: 'pending' } })
 *     注意：是否要在此刻就把 item 锁成 trading？产品抽象里是"卖家确认后"才转 trading，
 *     所以这里 item 保持 on_sale，但要靠步骤 4 的并发查重防止重复下单。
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
  // 游客（认证未完成）禁止下单。早于事务返回，避免无谓的 DB 往返。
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
            select: { id: true, sellerId: true, status: true },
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
            status: { in: ['pending', 'trading'] },
          },
        });
        if (activeOrderCount > 0) {
          return { ok: false, error: 'conflict' } as const;
        }

        const order = await tx.order.create({
          data: {
            itemId,
            buyerId: actor.userId,
            sellerId: item.sellerId,
            status: 'pending',
          },
          select: {
            id: true,
            itemId: true,
            buyerId: true,
            sellerId: true,
            status: true,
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
            status: 'pending',
            created_at: toUnixSeconds(order.createdAt),
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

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
 *  3) include item: { name, price, images }，counterparty 用 buyer/seller relation
 *  4) item_cover = item.images[0] ?? null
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
              images: true,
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

    return {
      ok: true,
      value: {
        list: orders.map((order) => toOrderListItemDto(order, actor.userId)),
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
        closedReason: true,
        paidAt: true,
        paymentTxnId: true,
        refundedAt: true,
        createdAt: true,
        updatedAt: true,
        item: {
          select: {
            name: true,
            price: true,
            images: true,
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
    });

    if (order === null || (order.buyerId !== actor.userId && order.sellerId !== actor.userId)) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        ...toOrderListItemDto(order, actor.userId),
        closed_reason: order.status === 'closed' ? order.closedReason : null,
        paid_at: order.paidAt === null ? null : toUnixSeconds(order.paidAt),
        payment_txn_id: order.paymentTxnId,
        refunded_at: order.refundedAt === null ? null : toUnixSeconds(order.refundedAt),
      },
    };
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to get user order detail');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 状态流转 ────────────────────────────────────────────────────────

/**
 * 卖家确认接单：pending → trading；同时 Item.status: on_sale → trading。
 *
 * 实现（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) order.sellerId !== actor.userId → 'forbidden'
 *  3) status !== 'pending' → 'conflict'
 *  4) order.paidAt === null → 'conflict'（核心 gate：未付款订单卖家不能接单）
 *  5) tx.order.update({ status: 'trading' })
 *     tx.item.update({ where: { id: itemId }, data: { status: 'trading' } })
 *  6) 返回 OrderTransitionDto
 */
export async function confirmOrderBySeller(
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

    return await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          sellerId: true,
          itemId: true,
          status: true,
          paidAt: true,
          item: { select: { status: true } },
        },
      });
      if (order === null) {
        return { ok: false, error: 'not_found' } as const;
      }
      if (order.sellerId !== actor.userId) {
        return { ok: false, error: 'forbidden' } as const;
      }
      if (order.status !== 'pending') {
        return { ok: false, error: 'conflict' } as const;
      }
      if (order.paidAt === null) {
        return { ok: false, error: 'conflict' } as const;
      }
      if (order.item.status !== 'on_sale') {
        return { ok: false, error: 'conflict' } as const;
      }

      const [updatedOrder, updatedItem] = await Promise.all([
        tx.order.update({
          where: { id: orderId },
          data: { status: 'trading' },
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
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to confirm order');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 取消订单。
 *  - pending 阶段：买家或卖家任一方均可取消 → closed；item 保持 on_sale（无需变更）
 *  - trading 阶段：买家或卖家任一方均可协商取消 → closed；item 回到 on_sale
 *  - completed / closed：'conflict'
 *
 * 实现（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) actor 既不是 buyer 也不是 seller → 'forbidden'
 *  3) status 非 'pending' / 'trading' → 'conflict'
 *  4) tx.order.update({ status: 'closed', closedReason: input.reason ?? '用户取消' })
 *  5) 若原 status === 'trading'：tx.item.update({ status: 'on_sale' })
 *     若原 status === 'pending'：item 本来就是 on_sale，不动
 *  6) 若 paidAt !== null && refundedAt === null：在同一事务里调 refundPaidOrderInTx 模拟退款
 *  7) 返回 OrderTransitionDto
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
    return await prisma.$transaction(async (tx) => {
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
      if (order.buyerId !== actor.userId && order.sellerId !== actor.userId) {
        return { ok: false, error: 'forbidden' } as const;
      }
      if (order.status !== 'pending' && order.status !== 'trading') {
        return { ok: false, error: 'conflict' } as const;
      }

      const closedReason = normalizeClosedReason(input.reason);
      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'closed',
          closedReason,
        },
        select: { id: true, status: true, itemId: true },
      });

      if (order.paidAt !== null && order.refundedAt === null) {
        await refundPaidOrderInTx(tx, orderId);
      }

      let itemStatus = order.item.status;
      if (order.status === 'trading' && order.item.status === 'trading') {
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
  } catch (err) {
    logger.error({ err, orderId, userId: actor.userId }, 'Failed to cancel order');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 买家确认收货：trading → completed；同时 Item.status: trading → sold。
 *
 * 实现（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) order.buyerId !== actor.userId → 'forbidden'
 *  3) status !== 'trading' → 'conflict'
 *  4) tx.order.update({ status: 'completed' })
 *     tx.item.update({ where: { id: itemId }, data: { status: 'sold' } })
 *  5) 返回 OrderTransitionDto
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

    return await prisma.$transaction(async (tx) => {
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
      if (order.status !== 'trading') {
        return { ok: false, error: 'conflict' } as const;
      }
      if (order.item.status !== 'trading') {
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
    images: string[];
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

function toOrderListItemDto(order: OrderListRecord, actorUserId: number): MyOrderListItemDto {
  const role = order.buyerId === actorUserId ? 'buyer' : 'seller';
  const counterparty = role === 'buyer' ? order.seller : order.buyer;

  return {
    order_id: order.id,
    item_id: order.itemId,
    item_name: order.item.name,
    item_cover: order.item.images[0] ?? null,
    price: Number(order.item.price),
    role,
    counterparty: toOrderCounterpartyDto(counterparty, order.status),
    status: order.status,
    created_at: toUnixSeconds(order.createdAt),
    updated_at: toUnixSeconds(order.updatedAt),
  };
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
  return orderStatus === 'trading' || orderStatus === 'completed';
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
