// 邮箱认证 service —— 校园邮箱（@cau.edu.cn）+ 6 位数字验证码升级 guest → user。
//
// 状态机：
//   guest 用户调 /email/send-code → 发码（mock 模式下 code 进日志）
//   guest 用户调 /email/verify    → 校码 + 持久化 emailVerifiedAt + 撤销旧 token + 签 user token
//
// 注意：
//   - 验证码哈希复用 auth-shared 的 argon2 包装（hashPassword/verifyPassword），不另引依赖。
//   - 频控为 in-memory，重启即重置；与 revokedUserTokens 同等粒度（auth-user.ts:300）。
//   - 已升级用户（role !== 'guest'）禁止再调本接口；解绑/换绑能力本期不做。

import { randomInt } from 'node:crypto';

import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import { hashPassword, verifyPassword, type AuthJwtAdapter } from '../../../middleware/auth-shared';
import {
  getUserJwtExpiresInSeconds,
  issueUserAccessToken,
  revokeUserAccessToken,
  type AuthenticatedUser,
} from '../../../middleware/auth-user';
import { EMAIL_SENDER_CONFIG } from '../../../config/env';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { UserId } from '../../../utils/ids';
import { getEmailVerificationAddressError, normalizeEmail } from '../../../utils/email-domain';
import { sendVerificationEmail } from '../../../utils/email-sender';
import { nowUnixSeconds, toUnixSeconds } from '../../../utils/time';
import type { EmailSendCodeData, EmailVerifyData } from '../dto';

export type EmailVerificationError =
  | 'invalid_params'
  | 'email_required'
  | 'email_domain_not_allowed'
  | 'email_identity_format_not_allowed'
  | 'email_already_verified'
  | 'email_already_bound'
  | 'email_rate_limited'
  | 'email_send_failed'
  | 'not_found'
  | 'conflict'
  | 'internal_error';

const CODE_TTL_SECONDS = 600;
const COOLDOWN_SECONDS = 60;
const PER_USER_HOURLY_LIMIT = 5;
const PER_EMAIL_HOURLY_LIMIT = 3;
const HOUR_SECONDS = 3600;
const MAX_ATTEMPTS = 5;
const CODE_LENGTH = 6;

// 频控：in-memory，按小时滑动窗口。重启即重置（可接受）。
const sendsByUser = new Map<UserId, number[]>();
const sendsByEmail = new Map<string, number[]>();

// mock 模式下保留最近一次明文 code，仅供集成测试通过 __getLastMockedCode 取出。
const lastMockedCodes = new Map<string, string>();

/**
 * 发送验证码。仅 guest 可调用；非 guest 视为已升级（单次绑定不可解除）。
 */
export async function sendVerificationCode(
  actor: AuthenticatedUser,
  rawEmail: string,
): Promise<Result<EmailSendCodeData, EmailVerificationError>> {
  if (actor.token.role !== 'guest') {
    return { ok: false, error: 'email_already_verified' };
  }

  const email = normalizeEmail(rawEmail);
  const addressError = getEmailVerificationAddressError(email);
  if (addressError !== null) {
    return { ok: false, error: addressError };
  }

  const nowSec = nowUnixSeconds();

  const userBucket = pruneAndGet(sendsByUser, actor.userId, nowSec);
  if (userBucket.length > 0) {
    const lastSentAt = userBucket[userBucket.length - 1]!;
    if (nowSec - lastSentAt < COOLDOWN_SECONDS) {
      return { ok: false, error: 'email_rate_limited' };
    }
  }
  if (userBucket.length >= PER_USER_HOURLY_LIMIT) {
    return { ok: false, error: 'email_rate_limited' };
  }

  const emailBucket = pruneAndGet(sendsByEmail, email, nowSec);
  if (emailBucket.length >= PER_EMAIL_HOURLY_LIMIT) {
    return { ok: false, error: 'email_rate_limited' };
  }

  try {
    const conflictingUser = await prisma.user.findFirst({
      where: { email, NOT: { id: actor.userId } },
      select: { id: true },
    });
    if (conflictingUser !== null) {
      return { ok: false, error: 'email_already_bound' };
    }

    const plainCode = generateNumericCode(CODE_LENGTH);
    const codeHash = await hashPassword(plainCode);
    const expiresAt = new Date((nowSec + CODE_TTL_SECONDS) * 1000);

    await prisma.$transaction(async (tx) => {
      // 顺手清理过期记录（全表），避免长期堆积。
      await tx.emailVerification.deleteMany({
        where: { expiresAt: { lt: new Date(nowSec * 1000) } },
      });
      await tx.emailVerification.deleteMany({ where: { userId: actor.userId } });
      await tx.emailVerification.create({
        data: {
          userId: actor.userId,
          email,
          codeHash,
          expiresAt,
        },
      });
    });

    const sendResult = await sendVerificationEmail(email, plainCode);
    if (!sendResult.ok) {
      // 发送失败：把刚刚写入的待验证记录也回滚掉，避免用户陷入"以为已发码"状态。
      await prisma.emailVerification.deleteMany({ where: { userId: actor.userId } });
      logger.error(
        { userId: actor.userId, email, result: 'send_failed' },
        'Email verification code dispatch failed',
      );
      return { ok: false, error: 'email_send_failed' };
    }

    if (EMAIL_SENDER_CONFIG.mockEnabled) {
      lastMockedCodes.set(email, plainCode);
    }

    sendsByUser.set(actor.userId, [...userBucket, nowSec]);
    sendsByEmail.set(email, [...emailBucket, nowSec]);

    logger.info(
      { userId: actor.userId, email, result: 'sent' },
      'Email verification code dispatched',
    );

    return {
      ok: true,
      value: {
        email,
        cooldown_seconds: COOLDOWN_SECONDS,
        expires_in: CODE_TTL_SECONDS,
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to dispatch email verification code');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 校验验证码并升级当前 guest 为 user。
 * 成功后撤销旧 guest token 并签发新 user token。
 */
export async function verifyEmailCode(
  actor: AuthenticatedUser,
  rawEmail: string,
  code: string,
  adapter: AuthJwtAdapter,
): Promise<Result<EmailVerifyData, EmailVerificationError>> {
  if (actor.token.role !== 'guest') {
    return { ok: false, error: 'email_already_verified' };
  }

  const email = normalizeEmail(rawEmail);
  const addressError = getEmailVerificationAddressError(email);
  if (addressError !== null) {
    return { ok: false, error: addressError };
  }
  if (!/^[0-9]{6}$/u.test(code)) {
    return { ok: false, error: 'invalid_params' };
  }

  try {
    const record = await prisma.emailVerification.findFirst({
      where: { userId: actor.userId, email },
      orderBy: { createdAt: 'desc' },
      select: { id: true, codeHash: true, expiresAt: true, attempts: true },
    });

    if (record === null) {
      return { ok: false, error: 'not_found' };
    }

    if (record.expiresAt.getTime() < Date.now()) {
      await prisma.emailVerification.delete({ where: { id: record.id } });
      return { ok: false, error: 'conflict' };
    }

    const matches = await verifyPassword(record.codeHash, code);
    if (!matches) {
      const nextAttempts = record.attempts + 1;
      if (nextAttempts >= MAX_ATTEMPTS) {
        await prisma.emailVerification.delete({ where: { id: record.id } });
      } else {
        await prisma.emailVerification.update({
          where: { id: record.id },
          data: { attempts: nextAttempts },
        });
      }
      return { ok: false, error: 'conflict' };
    }

    const verifiedAt = new Date();
    let updatedNickname: string;
    try {
      updatedNickname = await prisma.$transaction(async (tx) => {
        const updated = await tx.user.update({
          where: { id: actor.userId },
          data: { email, emailVerifiedAt: verifiedAt },
          select: { nickname: true },
        });
        await tx.emailVerification.deleteMany({ where: { userId: actor.userId } });
        return updated.nickname;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // unique constraint on User.email —— 并发场景下另一个用户先抢绑了同一邮箱
        return { ok: false, error: 'email_already_bound' };
      }
      throw err;
    }

    revokeUserAccessToken(actor.jwt, actor.token.exp);

    const newJwt = await issueUserAccessToken(adapter, {
      userId: actor.userId,
      nickname: updatedNickname,
      role: 'user',
    });

    if (EMAIL_SENDER_CONFIG.mockEnabled) {
      lastMockedCodes.delete(email);
    }

    logger.info({ userId: actor.userId, email }, 'Email verification succeeded; role upgraded');

    return {
      ok: true,
      value: {
        jwt: newJwt,
        expires_in: getUserJwtExpiresInSeconds(),
        user_id: actor.userId,
        role: 'user',
        email,
        email_verified_at: toUnixSeconds(verifiedAt),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to verify email code');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 测试 / 开发辅助 ──────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/naming-convention -- test seams use __ prefix to mark "do not call from prod paths" */

/**
 * 仅在 email.mockEnabled=true 时返回最近一次发给该邮箱的明文验证码；
 * 否则返回 undefined。集成测试用来代替"读邮件"。生产路径不会调用。
 */
export function __getLastMockedCode(email: string): string | undefined {
  if (!EMAIL_SENDER_CONFIG.mockEnabled) {
    return undefined;
  }
  return lastMockedCodes.get(normalizeEmail(email));
}

/**
 * 仅供测试调用：清空 in-memory 频控，避免用例间互相干扰。
 */
export function __resetEmailVerificationRateLimits(): void {
  sendsByUser.clear();
  sendsByEmail.clear();
  lastMockedCodes.clear();
}

/* eslint-enable @typescript-eslint/naming-convention */

// ─── helpers ─────────────────────────────────────────────────────────

function pruneAndGet<K>(map: Map<K, number[]>, key: K, nowSec: number): number[] {
  const cutoff = nowSec - HOUR_SECONDS;
  const existing = map.get(key);
  if (existing === undefined) {
    return [];
  }
  const fresh = existing.filter((ts) => ts > cutoff);
  if (fresh.length === 0) {
    map.delete(key);
  } else if (fresh.length !== existing.length) {
    map.set(key, fresh);
  }
  return fresh;
}

function generateNumericCode(length: number): string {
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += randomInt(0, 10).toString();
  }
  return result;
}
