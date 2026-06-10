import { Elysia, status, t } from 'elysia';

import { DEMO_WALLET_INITIAL_BALANCE } from '../config/demo-wallet';
import {
  APP_ENV,
  AUTH_JWT_CONFIG,
  DEV_AUTH_CONFIG,
  WECHAT_MINI_PROGRAM_CONFIG,
} from '../config/env';
import { prisma } from '../database/db-client';
import type { UserId } from '../utils/ids';
import {
  AuthJwt,
  authJwtPlugin,
  hashPassword,
  verifyPassword,
  type AuthJwtAdapter,
  type AuthJwtPayload,
} from './auth-shared';
import { buildErrorResponse } from '../utils/api-response';
import { logger } from '../utils/logger';
import type { Result } from '../utils/result';

// ─── 公共 schema ─────────────────────────────────────────────────────

export const userStatusSchema = t.Enum({
  active: 'active',
  banned: 'banned',
});

export const userLoginBodySchema = t.Object({
  code: t.String({ minLength: 1 }),
});

export const userLoginDataSchema = t.Object({
  jwt: t.String({ minLength: 1 }),
  expires_in: t.Integer({ minimum: 1 }),
  user_id: t.Integer({ minimum: 1 }),
  is_new_user: t.Boolean(),
  role: t.Union([t.Literal('guest'), t.Literal('user')]),
});

export const devLoginBodySchema = t.Object({
  user_id: t.Optional(t.Integer({ minimum: 1 })),
  username: t.Optional(t.String({ minLength: 1 })),
  password: t.Optional(t.String({ minLength: 1 })),
});

export type UserLoginBody = typeof userLoginBodySchema.static;
export type UserLoginData = typeof userLoginDataSchema.static;
export type DevLoginBody = typeof devLoginBodySchema.static;

// ─── 错误类型 ────────────────────────────────────────────────────────

export type UserLoginError =
  | 'invalid_code'
  | 'wechat_exchange_failed'
  | 'user_banned'
  | 'internal_error';

export type DevLoginError =
  | 'dev_login_disabled'
  | 'user_not_found'
  | 'user_banned'
  | 'invalid_credentials'
  | 'internal_error';

export type UserAuthorizationError = 'unauthorized' | 'forbidden';

// 用户端 token 可承载的层级。注意：不是 UserRole 全集——admin 走管理端 token，
// 用户端只关心『游客（guest，登录默认）』和『正式用户（user，认证后）』之分。
export type UserTier = 'guest' | 'user';

// ─── identity / context ──────────────────────────────────────────────

export interface UserAccount {
  userId: UserId;
  nickname: string;
}

export interface AuthenticatedUser {
  userId: UserId;
  nickname: string;
  jwt: string;
  token: AuthJwtPayload;
}

export interface UserLoginIssued {
  jwt: string;
  userId: UserId;
  isNewUser: boolean;
  role: UserTier;
}

interface WechatSession {
  openId: string;
}

// ─── revoke 列表（in-memory，与 admin 端一致；上线前换成持久化方案）───

const revokedUserTokens = new Map<string, number | null>();

// ─── 登录与 token 签发 ────────────────────────────────────────────────

/**
 * 用微信 code 换 openId，找/建 User，签发 JWT。
 *
 * 实现：
 *  1) 调微信 `code2Session` (https://api.weixin.qq.com/sns/jscode2session)
 *     拿到 openId / session_key；网络/参数错误 → 'wechat_exchange_failed'。
 *     微信 appid/secret 走 env 配置，别硬编码。
 *  2) prisma.user.findUnique({ where: { openId } })：
 *     - 命中：更新 lastLoginAt，isNewUser = false
 *     - 未命中：create({ openId, nickname: '微信用户' })，isNewUser = true
 *  3) 检查 status：banned 且 bannedUntil 未到期 → 'user_banned'
 *  4) 用 AuthJwt 签发 token，role = 'user'，sub = userId
 */
export async function loginUserAndIssueToken(
  code: string,
  adapter: AuthJwtAdapter,
): Promise<Result<UserLoginIssued, UserLoginError>> {
  if (code.trim().length === 0) {
    return { ok: false, error: 'invalid_code' };
  }

  const sessionResult = await exchangeWechatCode(code);
  if (!sessionResult.ok) {
    return sessionResult;
  }

  try {
    const now = new Date();
    const loginResult = await prisma.$transaction(async (tx) => {
      const existingUser = await tx.user.findUnique({
        where: { openId: sessionResult.value.openId },
        select: {
          id: true,
          nickname: true,
          status: true,
          bannedUntil: true,
          emailVerifiedAt: true,
        },
      });

      if (existingUser !== null) {
        if (isUserBanActive(existingUser.status, existingUser.bannedUntil, now)) {
          return { ok: false, error: 'user_banned' } as const;
        }

        const updatedUser = await tx.user.update({
          where: { id: existingUser.id },
          data: {
            lastLoginAt: now,
            ...(existingUser.status === 'banned'
              ? { status: 'active' as const, bannedReason: null, bannedUntil: null }
              : {}),
          },
          select: { id: true, nickname: true, emailVerifiedAt: true },
        });

        return {
          ok: true,
          value: {
            userId: updatedUser.id as UserId,
            nickname: updatedUser.nickname,
            isNewUser: false,
            emailVerifiedAt: updatedUser.emailVerifiedAt,
          },
        } as const;
      }

      const createdUser = await tx.user.create({
        data: {
          openId: sessionResult.value.openId,
          nickname: '微信用户',
          lastLoginAt: now,
        },
        select: { id: true, nickname: true, emailVerifiedAt: true },
      });

      // 新用户自动创建模拟钱包，和用户创建保持强一致。
      await tx.wallet.create({
        data: { userId: createdUser.id, availableBalance: DEMO_WALLET_INITIAL_BALANCE },
      });

      return {
        ok: true,
        value: {
          userId: createdUser.id as UserId,
          nickname: createdUser.nickname,
          isNewUser: true,
          emailVerifiedAt: createdUser.emailVerifiedAt,
        },
      } as const;
    });

    if (!loginResult.ok) {
      return loginResult;
    }

    if (!loginResult.value.isNewUser) {
      await backfillExistingUserWalletBestEffort(loginResult.value.userId);
    }

    const issuedRole: UserTier = loginResult.value.emailVerifiedAt !== null ? 'user' : 'guest';
    const jwt = await issueUserAccessToken(adapter, {
      userId: loginResult.value.userId,
      nickname: loginResult.value.nickname,
      role: issuedRole,
    });

    return {
      ok: true,
      value: {
        jwt,
        userId: loginResult.value.userId,
        isNewUser: loginResult.value.isNewUser,
        role: issuedRole,
      },
    };
  } catch (err) {
    logger.error({ err }, 'User login failed with internal error');
    return { ok: false, error: 'internal_error' };
  }
}

async function backfillExistingUserWalletBestEffort(userId: UserId): Promise<void> {
  try {
    await prisma.wallet.upsert({
      where: { userId },
      create: { userId, availableBalance: DEMO_WALLET_INITIAL_BALANCE },
      update: {},
    });
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to backfill wallet for existing user login');
  }
}

export function createUserLoginPayload(issued: UserLoginIssued): UserLoginData {
  return {
    jwt: issued.jwt,
    expires_in: getUserJwtExpiresInSeconds(),
    user_id: issued.userId,
    is_new_user: issued.isNewUser,
    role: issued.role,
  };
}

/**
 * 开发测试身份登录：通过 userId 直接签发 JWT。
 *
 * 限制：
 *  - 仅在 APP_ENV !== 'production' 且 devAuth.enabled 时可用
 *  - 目标用户必须存在且未被封禁
 *  - 不创建新用户、不创建钱包、不更新 lastLoginAt
 *  - JWT 中增加 auth_method: 'dev_login' 用于审计区分
 */
export interface DevLoginInput {
  user_id?: number;
  username?: string;
  password?: string;
}

export async function loginDevUserAndIssueToken(
  input: DevLoginInput,
  adapter: AuthJwtAdapter,
): Promise<Result<UserLoginIssued, DevLoginError>> {
  if (APP_ENV === 'production' || !DEV_AUTH_CONFIG.enabled) {
    return { ok: false, error: 'dev_login_disabled' };
  }

  // user_id 模式：直接按 ID 查找（保持兼容）
  if (input.user_id !== undefined) {
    return loginDevUserById(input.user_id, adapter);
  }

  // username + password 模式：按 nickname 查找 + argon2 校验
  if (input.username !== undefined && input.password !== undefined) {
    return loginDevUserByPassword(input.username, input.password, adapter);
  }

  return { ok: false, error: 'user_not_found' };
}

async function loginDevUserById(
  userId: number,
  adapter: AuthJwtAdapter,
): Promise<Result<UserLoginIssued, DevLoginError>> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        nickname: true,
        status: true,
        bannedUntil: true,
        emailVerifiedAt: true,
      },
    });

    if (user === null) {
      return { ok: false, error: 'user_not_found' };
    }

    const now = new Date();
    if (isUserBanActive(user.status, user.bannedUntil, now)) {
      return { ok: false, error: 'user_banned' };
    }

    await backfillExistingUserWalletBestEffort(user.id as UserId);

    const issuedRole: UserTier = user.emailVerifiedAt !== null ? 'user' : 'guest';
    const jwt = await issueUserAccessToken(
      adapter,
      { userId: user.id as UserId, nickname: user.nickname, role: issuedRole },
      'dev_login',
    );

    logger.info(
      { userId: user.id, role: issuedRole },
      'Dev login — identity accessed via dev-login endpoint (user_id mode)',
    );

    return {
      ok: true,
      value: { jwt, userId: user.id as UserId, isNewUser: false, role: issuedRole },
    };
  } catch (err) {
    logger.error({ err, userId }, 'Dev login failed with internal error');
    return { ok: false, error: 'internal_error' };
  }
}

async function loginDevUserByPassword(
  username: string,
  password: string,
  adapter: AuthJwtAdapter,
): Promise<Result<UserLoginIssued, DevLoginError>> {
  try {
    // 按 nickname 查找用户
    let user = await prisma.user.findFirst({
      where: { nickname: username },
      select: {
        id: true,
        nickname: true,
        status: true,
        bannedUntil: true,
        emailVerifiedAt: true,
        passwordHash: true,
      },
    });

    let isNewUser = false;

    if (user === null) {
      // 自动创建新用户（测试便利）
      const passwordHash = await hashPassword(password);
      const created = await prisma.$transaction(async (tx) => {
        // 用 "dev_" + username + timestamp + random 做 openId 保证唯一
        const devOpenId = `dev_${username}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const newUser = await tx.user.create({
          data: {
            openId: devOpenId,
            nickname: username,
            passwordHash,
          },
          select: { id: true },
        });
        await tx.wallet.create({
          data: {
            userId: newUser.id,
            availableBalance: DEMO_WALLET_INITIAL_BALANCE,
          },
        });
        return newUser;
      });

      // 重新查询完整信息
      user = await prisma.user.findUnique({
        where: { id: created.id },
        select: {
          id: true,
          nickname: true,
          status: true,
          bannedUntil: true,
          emailVerifiedAt: true,
          passwordHash: true,
        },
      });

      if (user === null) {
        return { ok: false, error: 'internal_error' };
      }

      isNewUser = true;
      logger.info({ userId: user.id, username }, 'Dev login — auto-created user via password mode');
    } else {
      // 已有用户：校验密码
      if (user.passwordHash === null) {
        // 该用户是微信注册的，没有密码 → 设置为提供的密码
        const passwordHash = await hashPassword(password);
        await prisma.user.update({
          where: { id: user.id },
          data: { passwordHash },
        });
        logger.info(
          { userId: user.id, username },
          'Dev login — set password for existing WeChat user',
        );
      } else {
        const valid = await verifyPassword(user.passwordHash, password);
        if (!valid) {
          return { ok: false, error: 'invalid_credentials' };
        }
      }
    }

    const now = new Date();
    if (isUserBanActive(user.status, user.bannedUntil, now)) {
      return { ok: false, error: 'user_banned' };
    }

    await backfillExistingUserWalletBestEffort(user.id as UserId);

    // dev 密码登录直接给 user 角色（跳过 email 验证）
    const issuedRole: UserTier = 'user';
    const jwt = await issueUserAccessToken(
      adapter,
      { userId: user.id as UserId, nickname: user.nickname, role: issuedRole },
      'dev_login',
    );

    logger.info(
      { userId: user.id, role: issuedRole, isNewUser },
      'Dev login — password mode successful',
    );

    return {
      ok: true,
      value: { jwt, userId: user.id as UserId, isNewUser, role: issuedRole },
    };
  } catch (err) {
    logger.error({ err, username }, 'Dev password login failed with internal error');
    return { ok: false, error: 'internal_error' };
  }
}

async function issueUserAccessToken(
  adapter: AuthJwtAdapter,
  account: UserAccount & { role: UserTier },
  authMethod?: string,
): Promise<string> {
  const authJwt = new AuthJwt(adapter);
  return await authJwt.issueToken({
    userId: account.userId,
    role: account.role,
    username: account.nickname,
    ...(authMethod === undefined ? {} : { authMethod }),
  });
}

// 暴露给 service 内部需要直接签 token 的场景使用（例如重置 token）。
export { issueUserAccessToken };

// ─── 鉴权 ────────────────────────────────────────────────────────────

export async function authorizeUserAccess(
  authorization: string | undefined,
  adapter: AuthJwtAdapter,
): Promise<Result<AuthenticatedUser, UserAuthorizationError>> {
  const authJwt = new AuthJwt(adapter);
  const tokenResult = AuthJwt.readBearerToken(authorization);

  if (!tokenResult.ok || isUserTokenRevoked(tokenResult.value)) {
    return { ok: false, error: 'unauthorized' };
  }

  const verifyResult = await authJwt.verifyToken(tokenResult.value);
  if (!verifyResult.ok) {
    return { ok: false, error: 'unauthorized' };
  }
  if (verifyResult.value.role !== 'user' && verifyResult.value.role !== 'guest') {
    return { ok: false, error: 'forbidden' };
  }

  const subjectResult = AuthJwt.subjectAsNumber(verifyResult.value);
  if (!subjectResult.ok) {
    return { ok: false, error: 'unauthorized' };
  }
  const userId = subjectResult.value as UserId;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, nickname: true, status: true },
  });
  if (user === null) {
    return { ok: false, error: 'unauthorized' };
  }
  // 注意：被封禁的用户可以读取 profile（看到自己被封原因），
  // 但下单/发布等敏感动作要在 service 层再次按 status 拒绝；
  // 这里不在中间件层一刀切返回 forbidden。

  return {
    ok: true,
    value: {
      userId: user.id as UserId,
      nickname: user.nickname,
      jwt: tokenResult.value,
      token: verifyResult.value,
    },
  };
}

/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */
export function createUserAuthPlugin() {
  return new Elysia({ name: 'user-auth' })
    .use(authJwtPlugin)
    .resolve({ as: 'scoped' }, async ({ request, authJwt }) => {
      const authorizationResult = await authorizeUserAccess(
        request.headers.get('authorization') ?? undefined,
        authJwt,
      );

      if (authorizationResult.ok) {
        return { authenticatedUser: authorizationResult.value };
      }

      logger.warn({ error: authorizationResult.error }, 'User authorization failed');

      if (authorizationResult.error === 'forbidden') {
        return status(403, buildErrorResponse('forbidden'));
      }
      return status(401, buildErrorResponse('unauthorized'));
    });
}
/* eslint-enable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */

// ─── 登出 ────────────────────────────────────────────────────────────

export function logoutUser(authenticatedUser: AuthenticatedUser): AuthenticatedUser {
  revokeUserAccessToken(authenticatedUser.jwt, authenticatedUser.token.exp);
  return authenticatedUser;
}

export function getUserJwtExpiresInSeconds(): number {
  return parseDurationToSeconds(AUTH_JWT_CONFIG.expiresIn);
}

export function revokeUserAccessToken(token: string, expiresAt: number | undefined): void {
  cleanupRevokedUserTokens();
  revokedUserTokens.set(token, expiresAt ?? null);
}

function isUserTokenRevoked(token: string): boolean {
  cleanupRevokedUserTokens();
  return revokedUserTokens.has(token);
}

function cleanupRevokedUserTokens(): void {
  const now = getCurrentUnixTimestamp();
  for (const [token, expiresAt] of revokedUserTokens.entries()) {
    if (expiresAt !== null && expiresAt <= now) {
      revokedUserTokens.delete(token);
    }
  }
}

function parseDurationToSeconds(value: string | number): number {
  if (typeof value === 'number') {
    return value;
  }

  const normalizedValue = value.trim();
  const directValue = Number(normalizedValue);
  if (Number.isFinite(directValue) && directValue > 0) {
    return directValue;
  }

  const durationMatch = /^(?<amount>\d+)(?<unit>[smhd])$/iu.exec(normalizedValue);
  if (!durationMatch?.groups) {
    throw new Error(`Unsupported JWT expiration format: ${value}`);
  }

  const amount = Number(durationMatch.groups['amount']);
  const unit = durationMatch.groups['unit']?.toLowerCase();
  if (unit === undefined) {
    throw new Error(`Unsupported JWT expiration unit: ${value}`);
  }

  switch (unit) {
    case 's':
      return amount;
    case 'm':
      return amount * 60;
    case 'h':
      return amount * 60 * 60;
    case 'd':
      return amount * 60 * 60 * 24;
    default:
      throw new Error(`Unsupported JWT expiration unit: ${unit}`);
  }
}

function getCurrentUnixTimestamp(): number {
  return Math.floor(Date.now() / 1000);
}

async function exchangeWechatCode(
  code: string,
): Promise<Result<WechatSession, 'wechat_exchange_failed'>> {
  if (WECHAT_MINI_PROGRAM_CONFIG.mockEnabled) {
    const openId = code.trim();
    if (openId.length === 0) {
      return { ok: false, error: 'wechat_exchange_failed' };
    }
    logger.warn(
      { openId },
      'Wechat mock mode active — code is being treated as openId without remote exchange',
    );
    return { ok: true, value: { openId } };
  }

  try {
    if (
      WECHAT_MINI_PROGRAM_CONFIG.appId.length === 0 ||
      WECHAT_MINI_PROGRAM_CONFIG.secret.length === 0
    ) {
      logger.warn('Wechat mini program credentials are not configured');
      return { ok: false, error: 'wechat_exchange_failed' };
    }

    const url = new URL(WECHAT_MINI_PROGRAM_CONFIG.code2SessionUrl);
    url.searchParams.set('appid', WECHAT_MINI_PROGRAM_CONFIG.appId);
    url.searchParams.set('secret', WECHAT_MINI_PROGRAM_CONFIG.secret);
    url.searchParams.set('js_code', code);
    url.searchParams.set('grant_type', 'authorization_code');

    const response = await fetch(url);
    if (!response.ok) {
      logger.warn({ status: response.status }, 'Wechat code2Session request failed');
      return { ok: false, error: 'wechat_exchange_failed' };
    }

    const payload: unknown = await response.json();
    return parseWechatSessionPayload(payload);
  } catch (err) {
    logger.warn({ err }, 'Wechat code2Session exchange failed');
    return { ok: false, error: 'wechat_exchange_failed' };
  }
}

function parseWechatSessionPayload(
  payload: unknown,
): Result<WechatSession, 'wechat_exchange_failed'> {
  if (typeof payload !== 'object' || payload === null) {
    return { ok: false, error: 'wechat_exchange_failed' };
  }

  const record = payload as Record<string, unknown>;
  const errcode = record['errcode'];
  if (typeof errcode === 'number' && errcode !== 0) {
    return { ok: false, error: 'wechat_exchange_failed' };
  }

  const openId = record['openid'];
  if (typeof openId !== 'string' || openId.trim().length === 0) {
    return { ok: false, error: 'wechat_exchange_failed' };
  }

  return { ok: true, value: { openId: openId.trim() } };
}

function isUserBanActive(
  userStatus: typeof userStatusSchema.static,
  bannedUntil: Date | null,
  now: Date,
): boolean {
  return userStatus === 'banned' && (bannedUntil === null || bannedUntil > now);
}
