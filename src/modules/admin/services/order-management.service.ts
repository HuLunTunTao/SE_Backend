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
        price: Number(order.item.price),
        created_at: Math.floor(order.createdAt.getTime() / 1000),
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
      closedReason: true,
      closedByAdminId: true,
      createdAt: true,
      item: {
        select: {
          name: true,
          price: true,
        },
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
      price: Number(order.item.price),
      created_at: Math.floor(order.createdAt.getTime() / 1000),
      closed_reason: order.closedReason,
      closed_by_admin_id: order.closedByAdminId,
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
    select: { id: true, status: true },
  });
  if (order === null) {
    return { ok: false, error: 'not_found' };
  }
  if (order.status === 'completed' || order.status === 'cancelled' || order.status === 'closed') {
    return { ok: false, error: 'conflict' };
  }

  await prisma.order.update({
    where: { id: orderId },
    data: {
      status: 'closed',
      closedReason: input.reason,
      closedByAdminId: actor.adminId,
    },
  });
  await writeLog({
    adminId: actor.adminId,
    action: 'order_close',
    targetType: 'order',
    targetId: orderId,
    meta: { reason: input.reason },
  });

  return { ok: true, value: undefined };
}
