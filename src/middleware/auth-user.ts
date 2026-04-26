import { Elysia, status, t } from 'elysia';

import { AUTH_JWT_CONFIG } from '../config/env';
import { prisma } from '../database/db-client';
import type { UserId } from '../utils/ids';
import { AuthJwt, authJwtPlugin, type AuthJwtAdapter, type AuthJwtPayload } from './auth-shared';
import { buildErrorResponse } from '../utils/api-response';
import { logger } from '../utils/logger';
import type { Result } from '../utils/result';
import { unimplemented } from '../utils/result';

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
});

export type UserLoginBody = typeof userLoginBodySchema.static;
export type UserLoginData = typeof userLoginDataSchema.static;

// ─── 错误类型 ────────────────────────────────────────────────────────

export type UserLoginError =
  | 'invalid_code'
  | 'wechat_exchange_failed'
  | 'user_banned'
  | 'internal_error';

export type UserAuthorizationError = 'unauthorized' | 'forbidden';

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
}

// ─── revoke 列表（in-memory，与 admin 端一致；上线前换成持久化方案）───

const revokedUserTokens = new Map<string, number | null>();

// ─── 登录与 token 签发 ────────────────────────────────────────────────

/**
 * 用微信 code 换 openId，找/建 User，签发 JWT。
 *
 * TODO（业务实现要点）：
 *  1) 调微信 `code2Session` (https://api.weixin.qq.com/sns/jscode2session)
 *     拿到 openId / session_key；网络/参数错误 → 'wechat_exchange_failed'。
 *     微信 appid/secret 走 env 配置，别硬编码。
 *  2) prisma.user.findUnique({ where: { openId } })：
 *     - 命中：更新 lastLoginAt，isNewUser = false
 *     - 未命中：create({ openId, nickname: '微信用户' })，isNewUser = true
 *  3) 检查 status：banned 且 bannedUntil 未到期 → 'user_banned'
 *  4) 用 AuthJwt 签发 token，role = 'user'，sub = userId
 */
// eslint-disable-next-line @typescript-eslint/require-await
export async function loginUserAndIssueToken(
  _code: string,
  _adapter: AuthJwtAdapter,
): Promise<Result<UserLoginIssued, UserLoginError>> {
  return unimplemented();
}

export function createUserLoginPayload(issued: UserLoginIssued): UserLoginData {
  return {
    jwt: issued.jwt,
    expires_in: getUserJwtExpiresInSeconds(),
    user_id: issued.userId,
    is_new_user: issued.isNewUser,
  };
}

async function issueUserAccessToken(
  adapter: AuthJwtAdapter,
  account: UserAccount,
): Promise<string> {
  const authJwt = new AuthJwt(adapter);
  return await authJwt.issueToken({
    userId: account.userId,
    role: 'user',
    username: account.nickname,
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
  if (verifyResult.value.role !== 'user') {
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
  revokeUserToken(authenticatedUser.jwt, authenticatedUser.token.exp);
  return authenticatedUser;
}

export function getUserJwtExpiresInSeconds(): number {
  return parseDurationToSeconds(AUTH_JWT_CONFIG.expiresIn);
}

function revokeUserToken(token: string, expiresAt: number | undefined): void {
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
