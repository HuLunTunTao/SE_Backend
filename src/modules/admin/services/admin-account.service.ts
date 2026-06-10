import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { AdminId } from '../../../utils/ids';
import type { AdminCreatedDto, AdminListItemDto, AdminProfileDto } from '../dto';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { Prisma } from '../../../database/schema/client';
import { prisma } from '../../../database/db-client';
import { verifyPassword, hashPassword } from '../../../middleware/auth-shared';
import { logger } from '../../../utils/logger';
import { writeLog } from './operation-log.service';

// Service 层：只负责业务逻辑 + 数据访问，不碰 HTTP / Elysia context。
// handler 拿 Result 后再做状态码映射。

// ─── 读 ───────────────────────────────────────────────────────────────

export async function findAdminProfileById(
  adminId: AdminId,
): Promise<Result<AdminProfileDto, 'not_found' | 'internal_error'>> {
  // 1) prisma.admin.findUnique({ where: { id: adminId } })
  // 2) null → not_found
  // 3) 映射到 AdminProfileDto（DateTime → unix 秒）
  const queryResult = await prisma.admin.findUnique({
    where: { id: adminId },
  });
  if (queryResult === null) {
    return { ok: false, error: 'not_found' };
  }
  const { id, username, createdAt, lastLoginAt } = queryResult;
  return {
    ok: true,
    value: {
      admin_id: id,
      username,
      created_at: Math.floor(createdAt.getTime() / 1000),
      last_login_at: lastLoginAt ? Math.floor(lastLoginAt.getTime() / 1000) : null,
    },
  };
}

// ─── 登录凭据校验 ─────────────────────────────────────────────────────

export async function verifyAdminCredentials(
  username: string,
  password: string,
): Promise<Result<{ id: AdminId; username: string }, 'unauthorized'>> {
  // 1) prisma.admin.findUnique({ where: { username } })
  // 2) 不管找没找到，都走一次 verifyPassword（防用户名枚举 / 时序攻击）
  // 3) 失败统一返回 'unauthorized'，不区分"用户名不存在" vs "密码错"
  // 4) 成功顺手更新 lastLoginAt（可异步 fire-and-forget，失败只 logger.warn）
  const queryResult = await prisma.admin.findUnique({
    where: { username },
  });
  if (queryResult === null) {
    // 模拟 verifyPassword 的时序（假设 hash 是 bcrypt，平均 100ms）
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { ok: false, error: 'unauthorized' };
  }
  const { id, passwordHash } = queryResult;
  if (!(await verifyPassword(passwordHash, password))) {
    return { ok: false, error: 'unauthorized' };
  }
  // 更新 lastLoginAt（不影响登录流程，失败只记录日志）
  prisma.admin
    .update({
      where: { id },
      data: { lastLoginAt: new Date() },
    })
    .catch((err) => {
      logger.warn({ adminId: id, err }, 'Failed to update admin lastLoginAt');
    });
  const adminId = id as AdminId;
  return { ok: true, value: { id: adminId, username } };
}

// ─── 改密 ─────────────────────────────────────────────────────────────

export async function changeAdminPassword(
  actor: AuthenticatedAdmin,
  oldPassword: string,
  newPassword: string,
): Promise<Result<void, 'unauthorized' | 'invalid_params' | 'internal_error'>> {
  // 1) 查当前 admin，verifyPassword(oldPassword, admin.passwordHash)；失败 → unauthorized
  // 2) newPassword !== oldPassword，否则 invalid_params（避免"换了个寂寞"）
  // 3) hashPassword(newPassword) → update
  // 4) 调 revokeAllAdminTokens(actor.id) 让旧 JWT 失效（如果你实现了 DB 版黑名单）
  // 5) operation-log 可选（改自己密码要不要记日志看你们团队约定）
  const queryResult = await prisma.admin.findUnique({
    where: { id: actor.adminId },
  });
  if (queryResult === null) {
    // 这不太可能发生，除非管理员在改密码的同时被删了；但我们还是优雅地处理一下
    return { ok: false, error: 'internal_error' };
  }
  const { passwordHash } = queryResult;
  if (!(await verifyPassword(passwordHash, oldPassword))) {
    return { ok: false, error: 'unauthorized' };
  }
  if (oldPassword === newPassword) {
    return { ok: false, error: 'invalid_params' };
  }
  const newHash = await hashPassword(newPassword);
  await prisma.admin.update({
    where: { id: actor.adminId },
    data: { passwordHash: newHash },
  });
  await writeLog({
    adminId: actor.adminId,
    action: 'admin_password_change',
    targetType: 'admin',
    targetId: actor.adminId,
  });
  return { ok: true, value: undefined };
}

// ─── Bootstrap：首个 admin ────────────────────────────────────────────

export async function bootstrapFirstAdmin(
  username: string,
  password: string,
): Promise<Result<AdminCreatedDto, 'conflict' | 'internal_error'>> {
  const passwordHash = await hashPassword(password);

  try {
    return await prisma.$transaction(
      async (tx) => {
        const existingCount = await tx.admin.count();
        if (existingCount > 0) {
          return { ok: false, error: 'conflict' } as const;
        }

        const createResult = await tx.admin.create({
          data: {
            username,
            passwordHash,
          },
        });

        return {
          ok: true,
          value: {
            admin_id: createResult.id as AdminId,
            username: createResult.username,
            created_at: Math.floor(createResult.createdAt.getTime() / 1000),
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      (err.code === 'P2002' || err.code === 'P2034')
    ) {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, username }, 'Failed to bootstrap first admin');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 创建 admin ───────────────────────────────────────────────────────

export async function registerAdmin(
  username: string,
  password: string,
  actor: AuthenticatedAdmin,
): Promise<Result<AdminCreatedDto, 'conflict' | 'internal_error'>> {
  // 1) try create；捕获 Prisma 的 P2002（unique 冲突）→ conflict
  // 2) writeLog('admin_register', targetType='admin', targetId=新 id)
  const passwordHash = await hashPassword(password);
  try {
    const createResult = await prisma.admin.create({
      data: {
        username,
        passwordHash,
      },
    });
    await writeLog({
      adminId: actor.adminId,
      action: 'admin_register',
      targetType: 'admin',
      targetId: createResult.id,
    });
    return {
      ok: true,
      value: {
        admin_id: createResult.id as AdminId,
        username: createResult.username,
        created_at: Math.floor(createResult.createdAt.getTime() / 1000),
      },
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, username }, 'Failed to register admin');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 删除 admin ───────────────────────────────────────────────────────

export async function deleteAdmin(
  actor: AuthenticatedAdmin,
  targetId: AdminId,
): Promise<Result<void, 'not_found' | 'forbidden' | 'internal_error'>> {
  // 1) targetId === actor.id → forbidden（不允许自删，否则就把自己锁在门外了）
  // 2) 存在性检查 → not_found
  // 3) 删除 + writeLog
  if (targetId === actor.adminId) {
    return { ok: false, error: 'forbidden' };
  }

  const targetAdmin = await prisma.admin.findUnique({
    where: { id: targetId },
    select: { id: true },
  });

  if (targetAdmin === null) {
    return { ok: false, error: 'not_found' };
  }

  await prisma.admin.delete({
    where: { id: targetId },
  });
  await writeLog({
    adminId: actor.adminId,
    action: 'admin_delete',
    targetType: 'admin',
    targetId,
  });

  return { ok: true, value: undefined };
}

// ─── 管理员列表（P4）────────────────────────────────────────────────

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export async function listAdmins(
  q: PageQuery,
): Promise<Result<Paginated<AdminListItemDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);

  try {
    const [total, admins] = await Promise.all([
      prisma.admin.count(),
      prisma.admin.findMany({
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: { id: true, username: true, createdAt: true, lastLoginAt: true },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: admins.map((a) => ({
          admin_id: a.id,
          username: a.username,
          created_at: Math.floor(a.createdAt.getTime() / 1000),
          last_login_at: a.lastLoginAt === null ? null : Math.floor(a.lastLoginAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
