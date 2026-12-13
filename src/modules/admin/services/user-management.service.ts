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
  UserEmailUnverifyResultDto,
  PunishmentDto,
  ItemListItemDto,
  UserOrderListItemDto,
  UserStatus,
  ItemStatus,
  OrderRole,
} from '../dto';

import { prisma } from '../../../database/db-client';
import { unixSecondsFromNow } from '../../../utils/time';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { Prisma } from '../../../database/schema/client';
import { writeLog } from './operation-log.service';
import { logger } from '../../../utils/logger';
import { serializeAmount } from '../../../utils/amount';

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
  const page = normalizePageQuery(q);
  const where: Prisma.UserWhereInput = {};
  if (q.status !== undefined) {
    where.status = q.status;
  }
  if (q.keyword !== undefined) {
    where.nickname = { contains: q.keyword };
  }

  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      ...toPrismaPagination(page),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        nickname: true,
        status: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    ok: true,
    value: {
      list: users.map((user) => ({
        user_id: user.id,
        nickname: user.nickname,
        status: user.status,
        created_at: Math.floor(user.createdAt.getTime() / 1000),
      })),
      pagination: buildPagination(page, total),
    },
  };
}

export async function getUserDetail(
  userId: UserId,
): Promise<Result<UserDetailDto, 'not_found' | 'internal_error'>> {
  // 1) findUnique；null → not_found
  // 2) 聚合统计：
  //    - on_sale_amount: Item count where sellerId = userId AND status = 'on_sale'
  //    - sold_amount:    Item count where sellerId = userId AND status = 'sold'
  //    - total_sales:    sum(Order.price) where sellerId = userId AND status = 'completed'
  //    可以 Prisma aggregate 三连 + Promise.all
  // 3) ban 相关字段：如果 status = banned 就带 bannedReason / bannedUntil，否则 null
  const queryResult = await prisma.user.findUnique({
    where: { id: userId },
  });
  if (queryResult === null) {
    return { ok: false, error: 'not_found' };
  }
  const [onSaleAmount, soldAmount, completedSalesOrders] = await Promise.all([
    prisma.item.count({ where: { sellerId: userId, status: 'on_sale' } }),
    prisma.item.count({ where: { sellerId: userId, status: 'sold' } }),
    prisma.order.findMany({
      where: { sellerId: userId, status: 'completed' },
      select: { item: { select: { price: true } } },
    }),
  ]);
  const totalSales = completedSalesOrders.reduce((sum, order) => sum + order.item.price, 0);
  const {
    id,
    openId,
    nickname,
    avatar,
    contact,
    status,
    bannedReason,
    bannedUntil,
    lastLoginAt,
    createdAt,
    updatedAt,
  } = queryResult;
  return {
    ok: true,
    value: {
      user_id: id,
      open_id: openId,
      nickname: nickname,
      avatar: avatar,
      contact: contact,
      status,
      banned_reason: status === 'banned' ? bannedReason : null,
      banned_until:
        status === 'banned' && bannedUntil ? Math.floor(bannedUntil.getTime() / 1000) : null,
      created_at: Math.floor(createdAt.getTime() / 1000),
      on_sale_amount: onSaleAmount,
      sold_amount: soldAmount,
      total_sales: serializeAmount(totalSales),
      last_login_at: lastLoginAt ? Math.floor(lastLoginAt.getTime() / 1000) : null,
      updated_at: updatedAt ? Math.floor(updatedAt.getTime() / 1000) : null,
    },
  };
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
  // 1) 查 user；null → not_found
  // 2) 已经 banned 且未到期 → conflict（接口文档 409"状态冲突，如重复封禁"）
  // 3) 计算 bannedUntil：duration === -1 → null；否则 unixSecondsFromNow(duration) → Date
  // 4) 事务：
  //    a) update User: status='banned', bannedReason, bannedUntil
  //    b) insert Punishment
  //    c) writeLog('user_ban', 'user', userId, meta={reason, duration})
  // 5) 返回 DTO（bannedUntil 转 unix 秒或 null）
  const bannedUntil = input.duration === -1 ? null : unixSecondsFromNow(input.duration);
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (user === null) {
      return { ok: false, error: 'not_found' } as const;
    }
    if (user.status === 'banned' && (user.bannedUntil === null || user.bannedUntil > new Date())) {
      return { ok: false, error: 'conflict' } as const;
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        status: 'banned',
        bannedReason: input.reason,
        bannedUntil: bannedUntil === null ? null : new Date(bannedUntil * 1000),
      },
    });
    await tx.punishment.create({
      data: {
        userId,
        reason: input.reason,
        duration: input.duration,
        adminId: actor.adminId,
      },
    });
    return {
      ok: true,
      value: {
        user_id: userId,
        status: 'banned',
        banned_until: bannedUntil,
      },
    } as const;
  });
  if (result.ok) {
    await writeLog({
      adminId: actor.adminId,
      action: 'user_ban',
      targetType: 'user',
      targetId: userId,
      meta: { reason: input.reason, duration: input.duration },
    });
  }
  return result;
}

export async function unbanUser(
  actor: AuthenticatedAdmin,
  userId: UserId,
): Promise<Result<UserUnbanResultDto, 'not_found' | 'conflict' | 'internal_error'>> {
  // 1) 查 user；null → not_found
  // 2) status !== 'banned' → conflict
  // 3) 事务：update + writeLog('user_unban', ...)
  //    注意：bannedReason / bannedUntil 要清为 null
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (user === null) {
      return { ok: false, error: 'not_found' } as const;
    }
    if (user.status !== 'banned') {
      return { ok: false, error: 'conflict' } as const;
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        status: 'active',
        bannedReason: null,
        bannedUntil: null,
      },
    });
    return {
      ok: true,
      value: {
        user_id: userId,
        status: 'active',
      },
    } as const;
  });
  if (result.ok) {
    await writeLog({
      adminId: actor.adminId,
      action: 'user_unban',
      targetType: 'user',
      targetId: userId,
    });
  }
  return result;
}

/**
 * 撤销用户邮箱验证状态(调试用):置空 email + emailVerifiedAt,并删除该用户的全部
 * 认证申诉记录(否则曾申诉通过的账号撤销后,前端查最近申诉仍显示"已申诉",无法重新认证)。
 * 幂等——用户不存在返回 not_found,否则始终成功(即便本就未验证)。
 * 注意:JWT 无状态,用户当前 token 仍为 'user' 角色直到过期/重新登录;
 * 重新登录时会按 emailVerifiedAt 重新判定为 'guest'。
 */
export async function revokeEmailVerification(
  actor: AuthenticatedAdmin,
  userId: UserId,
): Promise<Result<UserEmailUnverifyResultDto, 'not_found' | 'internal_error'>> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (user === null) {
      return { ok: false, error: 'not_found' };
    }
    const [, deletedAppeals] = await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: { email: null, emailVerifiedAt: null },
      }),
      prisma.verificationAppeal.deleteMany({ where: { userId } }),
    ]);
    await writeLog({
      adminId: actor.adminId,
      action: 'user_email_unverify',
      targetType: 'user',
      targetId: userId,
      meta: { deletedAppeals: deletedAppeals.count },
    });
    return {
      ok: true,
      value: { user_id: userId, email: null, email_verified_at: null },
    };
  } catch (err) {
    logger.error({ err, userId }, 'Failed to revoke email verification');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 处罚 / 商品 / 订单 列表 ──────────────────────────────────────────

export async function listUserPunishments(
  userId: UserId,
  page: PageQuery,
): Promise<Result<Paginated<PunishmentDto>, 'not_found' | 'internal_error'>> {
  // 1) 先验 user 存在；不存在 → not_found（即便没有处罚记录，user 不存在也要 404）
  // 2) findMany + count，orderBy createdAt desc
  const userQueryResult = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (userQueryResult === null) {
    return { ok: false, error: 'not_found' };
  }

  const pageQuery = normalizePageQuery(page);
  const where = { userId };
  const [total, punishments] = await Promise.all([
    prisma.punishment.count({ where }),
    prisma.punishment.findMany({
      where,
      ...toPrismaPagination(pageQuery),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        reason: true,
        duration: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    ok: true,
    value: {
      list: punishments.map((punishment) => ({
        punishment_id: punishment.id,
        reason: punishment.reason,
        duration: punishment.duration,
        created_at: Math.floor(punishment.createdAt.getTime() / 1000),
      })),
      pagination: buildPagination(pageQuery, total),
    },
  };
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
  const userQueryResult = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });

  if (userQueryResult === null) {
    return { ok: false, error: 'not_found' };
  }

  const page = normalizePageQuery(q);
  const where: Prisma.ItemWhereInput = {
    sellerId: userId,
  };
  if (q.status !== undefined && q.status !== 'all') {
    where.status = q.status;
  }
  if (q.keyword !== undefined) {
    where.name = { contains: q.keyword };
  }

  const [total, items] = await Promise.all([
    prisma.item.count({ where }),
    prisma.item.findMany({
      where,
      ...toPrismaPagination(page),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        category: true,
        status: true,
        price: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    ok: true,
    value: {
      list: items.map((item) => ({
        item_id: item.id,
        name: item.name,
        category: item.category,
        status: item.status,
        price: serializeAmount(item.price),
        created_at: Math.floor(item.createdAt.getTime() / 1000),
      })),
      pagination: buildPagination(page, total),
    },
  };
}

export interface ListUserOrdersQuery extends PageQuery {
  /** 'all' 表示 buyer 或 seller 都算。 */
  role: OrderRole | 'all';
}

export async function listUserOrders(
  userId: UserId,
  q: ListUserOrdersQuery,
): Promise<Result<Paginated<UserOrderListItemDto>, 'not_found' | 'internal_error'>> {
  const userQueryResult = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });

  if (userQueryResult === null) {
    return { ok: false, error: 'not_found' };
  }

  const page = normalizePageQuery(q);
  const where: Prisma.OrderWhereInput =
    q.role === 'buyer'
      ? { buyerId: userId }
      : q.role === 'seller'
        ? { sellerId: userId }
        : { OR: [{ buyerId: userId }, { sellerId: userId }] };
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
        role: order.buyerId === userId ? 'buyer' : 'seller',
        status: order.status,
        price: serializeAmount(order.item.price),
        created_at: Math.floor(order.createdAt.getTime() / 1000),
      })),
      pagination: buildPagination(page, total),
    },
  };
}
