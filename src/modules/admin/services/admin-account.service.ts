/* eslint-disable @typescript-eslint/require-await -- skeleton: 实现时会 await prisma / bun password */
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { AdminId } from '../../../utils/ids';
import type { AdminCreatedDto, AdminProfileDto } from '../dto';

// Service 层：只负责业务逻辑 + 数据访问，不碰 HTTP / Elysia context。
// handler 拿 Result 后再做状态码映射。

// ─── 读 ───────────────────────────────────────────────────────────────

export async function findAdminProfileById(
  adminId: AdminId,
): Promise<Result<AdminProfileDto, 'not_found' | 'internal_error'>> {
  void adminId;
  // TODO
  // 1) prisma.admin.findUnique({ where: { id: adminId } })
  // 2) null → not_found
  // 3) 映射到 AdminProfileDto（DateTime → unix 秒）
  throw new Error('unimplemented');
}

// ─── 登录凭据校验 ─────────────────────────────────────────────────────

export async function verifyAdminCredentials(
  username: string,
  password: string,
): Promise<Result<{ id: AdminId; username: string }, 'unauthorized'>> {
  void username;
  void password;
  // TODO
  // 1) prisma.admin.findUnique({ where: { username } })
  // 2) 不管找没找到，都走一次 verifyPassword（防用户名枚举 / 时序攻击）
  // 3) 失败统一返回 'unauthorized'，不区分"用户名不存在" vs "密码错"
  // 4) 成功顺手更新 lastLoginAt（可异步 fire-and-forget，失败只 logger.warn）
  throw new Error('unimplemented');
}

// ─── 改密 ─────────────────────────────────────────────────────────────

export async function changeAdminPassword(
  actor: AuthenticatedAdmin,
  oldPassword: string,
  newPassword: string,
): Promise<Result<void, 'unauthorized' | 'invalid_params' | 'internal_error'>> {
  void actor;
  void oldPassword;
  void newPassword;
  // TODO
  // 1) 查当前 admin，verifyPassword(oldPassword, admin.passwordHash)；失败 → unauthorized
  // 2) newPassword !== oldPassword，否则 invalid_params（避免"换了个寂寞"）
  // 3) hashPassword(newPassword) → update
  // 4) 调 revokeAllAdminTokens(actor.id) 让旧 JWT 失效（如果你实现了 DB 版黑名单）
  // 5) operation-log 可选（改自己密码要不要记日志看你们团队约定）
  throw new Error('unimplemented');
}

// ─── Bootstrap：首个 admin ────────────────────────────────────────────

export async function bootstrapFirstAdmin(
  username: string,
  password: string,
): Promise<Result<AdminCreatedDto, 'conflict' | 'internal_error'>> {
  void username;
  void password;
  // TODO
  // 1) prisma.admin.count() 必须为 0；否则 conflict
  //    （竞态：用 transaction + count 或者给 username 加 unique 兜底）
  // 2) 创建 admin，返回 AdminCreatedDto
  throw new Error('unimplemented');
}

// ─── 创建 admin ───────────────────────────────────────────────────────

export async function registerAdmin(
  actor: AuthenticatedAdmin,
  username: string,
  password: string,
): Promise<Result<AdminCreatedDto, 'conflict' | 'internal_error'>> {
  void actor;
  void username;
  void password;
  // TODO
  // 1) try create；捕获 Prisma 的 P2002（unique 冲突）→ conflict
  // 2) writeLog('admin_register', targetType='admin', targetId=新 id)
  throw new Error('unimplemented');
}

// ─── 删除 admin ───────────────────────────────────────────────────────

export async function deleteAdmin(
  actor: AuthenticatedAdmin,
  targetId: AdminId,
): Promise<Result<void, 'not_found' | 'forbidden' | 'internal_error'>> {
  void actor;
  void targetId;
  // TODO
  // 1) targetId === actor.id → forbidden（不允许自删，否则就把自己锁在门外了）
  // 2) 存在性检查 → not_found
  // 3) 可选：admin 表剩最后一个时禁止删，避免系统没管理员
  // 4) 删除 + writeLog
  throw new Error('unimplemented');
}
