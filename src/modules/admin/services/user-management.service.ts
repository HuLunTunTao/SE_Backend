/* eslint-disable @typescript-eslint/require-await -- skeleton: 实现时会 await prisma */
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { UserId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type {
  UserListItemDto,
  UserDetailDto,
  UserBanResultDto,
  UserUnbanResultDto,
  PunishmentDto,
  ItemListItemDto,
  UserOrderListItemDto,
  UserStatus,
  ItemStatus,
  OrderRole,
} from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 列表 / 详情 ──────────────────────────────────────────────────────

export interface ListUsersQuery extends PageQuery {
  status?: UserStatus;
  keyword?: string;
}

export async function listUsers(
  q: ListUsersQuery,
): Promise<Result<Paginated<UserListItemDto>, 'internal_error'>> {
  void q;
  // TODO
  // 1) 构造 where：status + username contains keyword（Prisma: mode: 'insensitive' 想要的话）
  // 2) Promise.all([count, findMany(skip/take, orderBy createdAt desc)])
  // 3) 返回 { list, pagination: buildPagination(q, total) }
  throw new Error('unimplemented');
}

export async function getUserDetail(
  userId: UserId,
): Promise<Result<UserDetailDto, 'not_found' | 'internal_error'>> {
  void userId;
  // TODO
  // 1) findUnique；null → not_found
  // 2) 聚合统计：
  //    - on_sale_amount: Item count where sellerId = userId AND status = 'on_sale'
  //    - sold_amount:    Item count where sellerId = userId AND status = 'sold'
  //    - total_sales:    sum(Order.price) where sellerId = userId AND status = 'completed'
  //    可以 Prisma aggregate 三连 + Promise.all
  // 3) ban 相关字段：如果 status = banned 就带 bannedReason / bannedUntil，否则 null
  throw new Error('unimplemented');
}

// ─── 封禁 / 解封 ──────────────────────────────────────────────────────

export interface BanUserInput {
  reason: string;
  /** 单位：天。-1 表示永久。 */
  duration: number;
}

export async function banUser(
  actor: AuthenticatedAdmin,
  userId: UserId,
  input: BanUserInput,
): Promise<Result<UserBanResultDto, 'not_found' | 'conflict' | 'internal_error'>> {
  void actor;
  void userId;
  void input;
  // TODO
  // 1) 查 user；null → not_found
  // 2) 已经 banned 且未到期 → conflict（接口文档 409"状态冲突，如重复封禁"）
  // 3) 计算 bannedUntil：duration === -1 → null；否则 unixSecondsFromNow(duration) → Date
  // 4) 事务：
  //    a) update User: status='banned', bannedReason, bannedUntil
  //    b) insert Punishment
  //    c) writeLog('user_ban', 'user', userId, meta={reason, duration})
  // 5) 返回 DTO（bannedUntil 转 unix 秒或 null）
  throw new Error('unimplemented');
}

export async function unbanUser(
  actor: AuthenticatedAdmin,
  userId: UserId,
): Promise<Result<UserUnbanResultDto, 'not_found' | 'conflict' | 'internal_error'>> {
  void actor;
  void userId;
  // TODO
  // 1) 查 user；null → not_found
  // 2) status !== 'banned' → conflict
  // 3) 事务：update + writeLog('user_unban', ...)
  //    注意：bannedReason / bannedUntil 要清为 null
  throw new Error('unimplemented');
}

// ─── 处罚 / 商品 / 订单 列表 ──────────────────────────────────────────

export async function listUserPunishments(
  userId: UserId,
  page: PageQuery,
): Promise<Result<Paginated<PunishmentDto>, 'not_found' | 'internal_error'>> {
  void userId;
  void page;
  // TODO
  // 1) 先验 user 存在；不存在 → not_found（即便没有处罚记录，user 不存在也要 404）
  // 2) findMany + count，orderBy createdAt desc
  throw new Error('unimplemented');
}

export interface ListUserItemsQuery extends PageQuery {
  /** 'all' 表示不过滤。 */
  status?: ItemStatus | 'all';
  keyword?: string;
}

export async function listUserItems(
  userId: UserId,
  q: ListUserItemsQuery,
): Promise<Result<Paginated<ItemListItemDto>, 'not_found' | 'internal_error'>> {
  void userId;
  void q;
  // TODO
  // 1) 验 user 存在
  // 2) where: { sellerId: userId, status: q.status === 'all' ? undefined : q.status,
  //    name: keyword ? { contains: keyword } : undefined }
  // 3) count + findMany
  throw new Error('unimplemented');
}

export interface ListUserOrdersQuery extends PageQuery {
  /** 'all' 表示 buyer 或 seller 都算。 */
  role: OrderRole | 'all';
}

export async function listUserOrders(
  userId: UserId,
  q: ListUserOrdersQuery,
): Promise<Result<Paginated<UserOrderListItemDto>, 'not_found' | 'internal_error'>> {
  void userId;
  void q;
  // TODO
  // 1) 验 user 存在
  // 2) where:
  //    - role='buyer'  → { buyerId: userId }
  //    - role='seller' → { sellerId: userId }
  //    - role='all'    → { OR: [{ buyerId: userId }, { sellerId: userId }] }
  // 3) include item 来拿 item_name；map 时根据当前 userId 是 buyer/seller 决定 role 字段
  //    注意：role='all' 时每条记录的 role 要按实际关系算，不是 q.role
  throw new Error('unimplemented');
}
