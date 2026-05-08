import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { Result } from '../../../utils/result';

export type UserWriteGuardError = 'not_found' | 'forbidden' | 'internal_error';

export async function ensureUserCanWrite(
  actor: AuthenticatedUser,
): Promise<Result<void, UserWriteGuardError>> {
  // 游客（认证未完成）一律不允许写动作；调用方在路由层翻成 403 forbidden。
  if (actor.token.role === 'guest') {
    return { ok: false, error: 'forbidden' };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: actor.userId },
      select: { status: true, bannedUntil: true },
    });

    if (user === null) {
      return { ok: false, error: 'not_found' };
    }

    if (user.status === 'banned' && (user.bannedUntil === null || user.bannedUntil > new Date())) {
      return { ok: false, error: 'forbidden' };
    }

    return { ok: true, value: undefined };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to check user write access');
    return { ok: false, error: 'internal_error' };
  }
}
