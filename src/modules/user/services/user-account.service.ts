// 用户账号 service —— 登录（微信 code 换 openId）、登出、资料读写。

import { Prisma } from '../../../database/schema/client';
import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { UserId } from '../../../utils/ids';
import { toUnixSeconds } from '../../../utils/time';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserProfileDto, UserProfileUpdateInput, UserProfileUpdatedDto } from '../dto';
import { ensureUserCanWrite } from './user-write-guard.service';
import { getImageUrlMap, validateOwnedImageIds } from './image.service';

// ─── 资料 ────────────────────────────────────────────────────────────

/**
 * 获取当前登录用户的完整资料。
 *
 * 实现：
 *  1) prisma.user.findUnique({ where: { id: userId } })
 *  2) null → 'not_found'（理论上不会触发，因为 token 已校验存在；但兜底）
 *  3) 处于非 banned 状态时 banned_reason / banned_until 一律返回 null
 *  4) 时间字段统一转 Unix 秒
 */
export async function getUserProfile(
  userId: UserId,
): Promise<Result<UserProfileDto, 'not_found' | 'internal_error'>> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        nickname: true,
        avatar: true,
        avatarImage: { select: { url: true } },
        contact: true,
        status: true,
        bannedReason: true,
        bannedUntil: true,
        createdAt: true,
        lastLoginAt: true,
      },
    });

    if (user === null) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        user_id: user.id,
        nickname: user.nickname,
        avatar: user.avatarImage?.url ?? user.avatar,
        contact: user.contact,
        status: user.status,
        banned_reason: user.status === 'banned' ? user.bannedReason : null,
        banned_until:
          user.status === 'banned' && user.bannedUntil !== null
            ? toUnixSeconds(user.bannedUntil)
            : null,
        created_at: toUnixSeconds(user.createdAt),
        last_login_at: user.lastLoginAt === null ? null : toUnixSeconds(user.lastLoginAt),
      },
    };
  } catch (err) {
    logger.error({ err, userId }, 'Failed to get user profile');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 修改昵称 / 头像 / 联系方式。
 *
 * 实现：
 *  1) 字段级校验：nickname 若提供必须非空字符串；avatar_image_id 必须归属本人；contact 允许空串
 *  2) banned 用户禁止修改资料？按团队约定决定；暂不限制（管理员能看见原昵称）
 *  3) prisma.user.update({ where: { id: userId }, data: { ... } })
 *  4) 仅返回此次更新后稳定的展示字段（见 UserProfileUpdatedDto）
 */
export async function updateUserProfile(
  actor: AuthenticatedUser,
  input: UserProfileUpdateInput,
): Promise<
  Result<UserProfileUpdatedDto, 'invalid_params' | 'not_found' | 'forbidden' | 'internal_error'>
> {
  const data: Prisma.UserUpdateInput = {};
  const writesAvatarImage = input.avatar_image_id !== undefined && input.avatar_image_id !== null;

  if (input.nickname !== undefined) {
    const nickname = input.nickname.trim();
    if (nickname.length === 0) {
      return { ok: false, error: 'invalid_params' };
    }
    data.nickname = nickname;
  }

  if (input.avatar_image_id !== undefined) {
    if (input.avatar_image_id === null) {
      data.avatarImage = { disconnect: true };
      data.avatar = null;
    } else if (!Number.isSafeInteger(input.avatar_image_id) || input.avatar_image_id <= 0) {
      return { ok: false, error: 'invalid_params' };
    } else {
      const avatarImageId = input.avatar_image_id;
      const imageIdsValid = await validateOwnedImageIds(actor.userId, [avatarImageId]);
      if (!imageIdsValid) {
        return { ok: false, error: 'invalid_params' };
      }
      const avatarUrl = (await getImageUrlMap([avatarImageId])).get(avatarImageId);
      if (avatarUrl === undefined) {
        return { ok: false, error: 'invalid_params' };
      }
      data.avatarImage = { connect: { id: avatarImageId } };
      data.avatar = avatarUrl;
    }
  }

  if (input.contact !== undefined) {
    data.contact = normalizeNullableText(input.contact);
  }

  try {
    const writeGuardResult = writesAvatarImage
      ? await ensureUserCanWrite(actor)
      : await ensureProfileCanBeUpdated(actor);
    if (!writeGuardResult.ok) {
      return { ok: false, error: writeGuardResult.error };
    }

    const updatedUser = await prisma.user.update({
      where: { id: actor.userId },
      data,
      select: {
        id: true,
        nickname: true,
        avatar: true,
        avatarImage: { select: { url: true } },
        contact: true,
      },
    });

    return {
      ok: true,
      value: {
        user_id: updatedUser.id,
        nickname: updatedUser.nickname,
        avatar: updatedUser.avatarImage?.url ?? updatedUser.avatar,
        contact: updatedUser.contact,
      },
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
      return { ok: false, error: 'not_found' };
    }
    logger.error({ err, userId: actor.userId }, 'Failed to update user profile');
    return { ok: false, error: 'internal_error' };
  }
}

async function ensureProfileCanBeUpdated(
  actor: AuthenticatedUser,
): Promise<Result<void, 'not_found' | 'forbidden' | 'internal_error'>> {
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
    logger.error({ err, userId: actor.userId }, 'Failed to check profile update access');
    return { ok: false, error: 'internal_error' };
  }
}

function normalizeNullableText(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  const normalizedValue = value.trim();
  return normalizedValue.length === 0 ? null : normalizedValue;
}
