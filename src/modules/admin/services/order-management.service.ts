/* eslint-disable @typescript-eslint/require-await -- skeleton: 实现时会 await prisma */
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { OrderId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { OrderListItemDto, OrderDetailDto, OrderStatus } from '../dto';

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
  void q;
  // TODO
  // 1) keyword 是对"商品名"模糊匹配还是订单 id？接口文档没说死，默认按 item.name contains
  //    用 where: { item: { name: { contains: keyword } } }
  // 2) include item 拿 name
  throw new Error('unimplemented');
}

export async function getOrderDetailForAdmin(
  orderId: OrderId,
): Promise<Result<OrderDetailDto, 'not_found' | 'internal_error'>> {
  void orderId;
  // TODO
  // 1) findUnique with include: { item: true }
  // 2) null → not_found
  throw new Error('unimplemented');
}

export interface CloseOrderInput {
  reason: string;
}

export async function closeOrder(
  actor: AuthenticatedAdmin,
  orderId: OrderId,
  input: CloseOrderInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  void actor;
  void orderId;
  void input;
  // TODO
  // 不可关闭的状态：completed / closed → conflict
  // 1) 查 order；null → not_found
  // 2) 状态校验
  // 3) 事务：
  //    - update order: status='closed', closedByAdminId=actor.id, closedReason=input.reason
  //    - 如果关联 item 当前是 trading，要不要回写成 on_sale？看产品约定，先留 TODO
  //    - writeLog('order_close', 'order', orderId, meta={reason})
  throw new Error('unimplemented');
}
