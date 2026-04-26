import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import type { UserId } from '../../../utils/ids';
import type { Result } from '../../../utils/result';

export type UserWriteGuardError = 'not_found' | 'forbidden' | 'internal_error';

export async function ensureUserCanWrite(
  userId: UserId,
): Promise<Result<void, UserWriteGuardError>> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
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
    logger.error({ err, userId }, 'Failed to check user write access');
    return { ok: false, error: 'internal_error' };
  }
}
