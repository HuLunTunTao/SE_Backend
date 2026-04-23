/* eslint-disable @typescript-eslint/require-await -- skeleton: 实现时会 await prisma */
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { ItemId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { ItemListItemDto, ItemDetailDto, ItemStatus } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 列表 / 详情 ──────────────────────────────────────────────────────

export interface ListItemsQuery extends PageQuery {
  status?: ItemStatus | 'all';
  category?: string;
  keyword?: string;
}

export async function listItemsForAdmin(
  q: ListItemsQuery,
): Promise<Result<Paginated<ItemListItemDto>, 'internal_error'>> {
  void q;
  // TODO
  // 1) 构造 where（status 'all' → 不过滤；category 精确匹配；name contains keyword）
  // 2) count + findMany
  throw new Error('unimplemented');
}

export async function getItemDetailForAdmin(
  itemId: ItemId,
): Promise<Result<ItemDetailDto, 'not_found' | 'internal_error'>> {
  void itemId;
  // TODO
  // 1) findUnique；null → not_found
  // 2) Prisma Decimal price → number（.toNumber() 或显式转换，避免返给前端 { "price": { "s":1,... } }）
  throw new Error('unimplemented');
}

// ─── 审核 ─────────────────────────────────────────────────────────────

export interface ReviewItemInput {
  action: 'approve' | 'reject';
  reason?: string;
}

export async function reviewItem(
  actor: AuthenticatedAdmin,
  itemId: ItemId,
  input: ReviewItemInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  void actor;
  void itemId;
  void input;
  // TODO
  // 状态机约束：只有当前状态 === 'pending_review' 的才能被审核。
  // 1) 查 item；null → not_found
  // 2) status !== 'pending_review' → conflict
  // 3) 事务：
  //    - approve → status='on_sale'，reviewedByAdminId=actor.id
  //    - reject  → status='rejected'，reviewedByAdminId=actor.id
  //    - writeLog('item_review', 'item', itemId, meta={action, reason})
  throw new Error('unimplemented');
}

// ─── 下架 / 恢复 ──────────────────────────────────────────────────────

export interface OffShelfItemInput {
  reason?: string;
}

export async function offShelfItem(
  actor: AuthenticatedAdmin,
  itemId: ItemId,
  input: OffShelfItemInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  void actor;
  void itemId;
  void input;
  // TODO
  // 允许下架的源状态：on_sale / trading
  //   - trading 下架要不要同时关联订单处理？—— 看产品决定，先留 TODO
  // 1) 查 item；null → not_found
  // 2) 状态不在白名单 → conflict
  // 3) update status='off_shelf'；writeLog('item_off_shelf', ...)
  throw new Error('unimplemented');
}

export async function restoreItem(
  actor: AuthenticatedAdmin,
  itemId: ItemId,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  void actor;
  void itemId;
  // TODO
  // 1) 查 item；null → not_found
  // 2) status !== 'off_shelf' → conflict
  // 3) 恢复到哪？约定恢复为 'on_sale'（已经人工审核过的），writeLog('item_restore', ...)
  throw new Error('unimplemented');
}
