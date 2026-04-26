// 订单 service —— 下单 / 列表 / 详情 / 状态流转。
// 状态机（参见 docs/产品抽象.md 第三节）：
//   pending  --(seller confirm)--> trading
//   pending  --(buyer/seller cancel)--> closed   item: on_sale
//   trading  --(buyer/seller cancel)--> closed   item: on_sale
//   trading  --(buyer complete)--> completed     item: sold
// 每次状态流转都要在事务里联动 Item.status，避免半态。
//
// 等所有 TODO 填实后，请把下面这行 eslint-disable 移除。
/* eslint-disable @typescript-eslint/require-await */

import type { Result } from '../../../utils/result';
import { unimplemented } from '../../../utils/result';
import type { ItemId, OrderId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type {
  MyOrderListItemDto,
  MyOrderDetailDto,
  OrderCreatedDto,
  OrderTransitionDto,
  MyOrderRoleFilter,
  MyOrderStatusFilter,
} from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 下单 ────────────────────────────────────────────────────────────

/**
 * 买家对在售商品下单。
 *
 * TODO：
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
  _actor: AuthenticatedUser,
  _itemId: ItemId,
): Promise<
  Result<
    OrderCreatedDto,
    'invalid_params' | 'not_found' | 'forbidden' | 'conflict' | 'internal_error'
  >
> {
  return unimplemented();
}

// ─── 列表 / 详情 ─────────────────────────────────────────────────────

export interface ListMyOrdersQuery extends PageQuery {
  role?: MyOrderRoleFilter;
  status?: MyOrderStatusFilter;
}

/**
 * 我的订单列表（默认 role=all，包含买家和卖家身份的订单）。
 *
 * TODO：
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
  _actor: AuthenticatedUser,
  _q: ListMyOrdersQuery,
): Promise<Result<Paginated<MyOrderListItemDto>, 'internal_error'>> {
  return unimplemented();
}

/**
 * 订单详情。仅本人为买家或卖家可读，否则 'not_found'（避免泄露存在性）。
 *
 * TODO：
 *  1) findUnique + include item, buyer, seller
 *  2) order.buyerId !== actor.userId && order.sellerId !== actor.userId → 'not_found'
 *  3) closed_reason 在 status='closed' 时填实际值，否则 null
 */
export async function getMyOrderDetail(
  _actor: AuthenticatedUser,
  _orderId: OrderId,
): Promise<Result<MyOrderDetailDto, 'not_found' | 'internal_error'>> {
  return unimplemented();
}

// ─── 状态流转 ────────────────────────────────────────────────────────

/**
 * 卖家确认接单：pending → trading；同时 Item.status: on_sale → trading。
 *
 * TODO（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) order.sellerId !== actor.userId → 'forbidden'
 *  3) status !== 'pending' → 'conflict'
 *  4) tx.order.update({ status: 'trading' })
 *     tx.item.update({ where: { id: itemId }, data: { status: 'trading' } })
 *  5) 返回 OrderTransitionDto
 */
export async function confirmOrderBySeller(
  _actor: AuthenticatedUser,
  _orderId: OrderId,
): Promise<Result<OrderTransitionDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>> {
  return unimplemented();
}

/**
 * 取消订单。
 *  - pending 阶段：买家或卖家任一方均可取消 → closed；item 保持 on_sale（无需变更）
 *  - trading 阶段：买家或卖家任一方均可协商取消 → closed；item 回到 on_sale
 *  - completed / closed：'conflict'
 *
 * TODO（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) actor 既不是 buyer 也不是 seller → 'forbidden'
 *  3) status 非 'pending' / 'trading' → 'conflict'
 *  4) tx.order.update({ status: 'closed', closedReason: input.reason ?? '用户取消' })
 *  5) 若原 status === 'trading'：tx.item.update({ status: 'on_sale' })
 *     若原 status === 'pending'：item 本来就是 on_sale，不动
 *  6) 返回 OrderTransitionDto
 */
export interface CancelOrderInput {
  reason?: string;
}

export async function cancelOrder(
  _actor: AuthenticatedUser,
  _orderId: OrderId,
  _input: CancelOrderInput,
): Promise<Result<OrderTransitionDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>> {
  return unimplemented();
}

/**
 * 买家确认收货：trading → completed；同时 Item.status: trading → sold。
 *
 * TODO（事务）：
 *  1) findUnique；不存在 → 'not_found'
 *  2) order.buyerId !== actor.userId → 'forbidden'
 *  3) status !== 'trading' → 'conflict'
 *  4) tx.order.update({ status: 'completed' })
 *     tx.item.update({ where: { id: itemId }, data: { status: 'sold' } })
 *  5) 返回 OrderTransitionDto
 */
export async function completeOrderByBuyer(
  _actor: AuthenticatedUser,
  _orderId: OrderId,
): Promise<Result<OrderTransitionDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>> {
  return unimplemented();
}
