// 邮箱异常申诉 service —— guest 用户提交低敏感材料，由管理员人工认证。

import { prisma } from '../../../database/db-client';
import type { Prisma } from '../../../database/schema/client';
import type { AuthJwtAdapter } from '../../../middleware/auth-shared';
import {
  getUserJwtExpiresInSeconds,
  issueUserAccessToken,
  revokeUserAccessToken,
  type AuthenticatedUser,
} from '../../../middleware/auth-user';
import {
  isAllowedEduEmail,
  isAppealableCauEmail,
  normalizeEmail,
} from '../../../utils/email-domain';
import type { AppealId, ImageId } from '../../../utils/ids';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import { toUnixSeconds } from '../../../utils/time';
import type {
  EmailVerifyData,
  VerificationAppealDto,
  VerificationAppealSubmittedDto,
} from '../dto';

export type SubmitAppealError =
  | 'invalid_params'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'internal_error';

export type GetAppealError = 'not_found' | 'forbidden' | 'internal_error';
export type ClaimAppealError = 'not_found' | 'forbidden' | 'conflict' | 'internal_error';

export interface SubmitAppealInput {
  email: string;
  description: string;
  evidenceImageIds: ImageId[];
}

const DESCRIPTION_MIN_LENGTH = 10;
const DESCRIPTION_MAX_LENGTH = 1000;
const MIN_EVIDENCE_IMAGES = 1;
const MAX_EVIDENCE_IMAGES = 5;

export async function submitVerificationAppeal(
  actor: AuthenticatedUser,
  input: SubmitAppealInput,
): Promise<Result<VerificationAppealSubmittedDto, SubmitAppealError>> {
  if (actor.token.role !== 'guest') {
    return { ok: false, error: 'forbidden' };
  }

  const email = normalizeEmail(input.email);
  const description = input.description.trim();
  const evidenceImageIds = uniqueImageIds(input.evidenceImageIds);

  if (
    !isAppealableCauEmail(email) ||
    isAllowedEduEmail(email) ||
    description.length < DESCRIPTION_MIN_LENGTH ||
    description.length > DESCRIPTION_MAX_LENGTH ||
    evidenceImageIds.length < MIN_EVIDENCE_IMAGES ||
    evidenceImageIds.length > MAX_EVIDENCE_IMAGES
  ) {
    return { ok: false, error: 'invalid_params' };
  }

  try {
    const [boundUser, existingPending, imageCount] = await Promise.all([
      prisma.user.findFirst({ where: { email, NOT: { id: actor.userId } }, select: { id: true } }),
      prisma.verificationAppeal.findFirst({
        where: { userId: actor.userId, status: 'pending' },
        select: { id: true },
      }),
      prisma.image.count({
        where: {
          id: { in: evidenceImageIds },
          uploaderId: actor.userId,
          deletedAt: null,
        },
      }),
    ]);

    if (boundUser !== null || existingPending !== null) {
      return { ok: false, error: 'conflict' };
    }
    if (imageCount !== evidenceImageIds.length) {
      return { ok: false, error: 'not_found' };
    }

    const created = await prisma.verificationAppeal.create({
      data: {
        userId: actor.userId,
        email,
        description,
        evidenceImageIds,
      },
      select: { id: true, status: true, createdAt: true },
    });

    return {
      ok: true,
      value: {
        appeal_id: created.id,
        status: 'pending',
        created_at: toUnixSeconds(created.createdAt),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to submit verification appeal');
    return { ok: false, error: 'internal_error' };
  }
}

export async function getMyVerificationAppeal(
  actor: AuthenticatedUser,
  appealId: AppealId,
): Promise<Result<VerificationAppealDto, GetAppealError>> {
  try {
    const appeal = await prisma.verificationAppeal.findUnique({
      where: { id: appealId },
      select: appealSelect,
    });
    if (appeal === null) {
      return { ok: false, error: 'not_found' };
    }
    if (appeal.userId !== actor.userId) {
      return { ok: false, error: 'forbidden' };
    }
    return { ok: true, value: await toAppealDto(appeal) };
  } catch (err) {
    logger.error({ err, userId: actor.userId, appealId }, 'Failed to get verification appeal');
    return { ok: false, error: 'internal_error' };
  }
}

export async function getLatestVerificationAppeal(
  actor: AuthenticatedUser,
): Promise<Result<VerificationAppealDto, 'not_found' | 'internal_error'>> {
  try {
    const appeal = await prisma.verificationAppeal.findFirst({
      where: { userId: actor.userId },
      orderBy: { createdAt: 'desc' },
      select: appealSelect,
    });
    if (appeal === null) {
      return { ok: false, error: 'not_found' };
    }
    return { ok: true, value: await toAppealDto(appeal) };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to get latest verification appeal');
    return { ok: false, error: 'internal_error' };
  }
}

export async function claimApprovedVerificationAppeal(
  actor: AuthenticatedUser,
  appealId: AppealId,
  adapter: AuthJwtAdapter,
): Promise<Result<EmailVerifyData, ClaimAppealError>> {
  if (actor.token.role !== 'guest') {
    return { ok: false, error: 'forbidden' };
  }

  try {
    const appeal = await prisma.verificationAppeal.findUnique({
      where: { id: appealId },
      select: {
        id: true,
        userId: true,
        email: true,
        status: true,
        user: {
          select: {
            nickname: true,
            email: true,
            emailVerifiedAt: true,
          },
        },
      },
    });
    if (appeal === null) {
      return { ok: false, error: 'not_found' };
    }
    if (appeal.userId !== actor.userId) {
      return { ok: false, error: 'forbidden' };
    }
    if (
      appeal.status !== 'approved' ||
      appeal.user.emailVerifiedAt === null ||
      appeal.user.email !== appeal.email
    ) {
      return { ok: false, error: 'conflict' };
    }

    revokeUserAccessToken(actor.jwt, actor.token.exp);
    const newJwt = await issueUserAccessToken(adapter, {
      userId: actor.userId,
      nickname: appeal.user.nickname,
      role: 'user',
    });

    return {
      ok: true,
      value: {
        jwt: newJwt,
        expires_in: getUserJwtExpiresInSeconds(),
        user_id: actor.userId,
        role: 'user',
        email: appeal.email,
        email_verified_at: toUnixSeconds(appeal.user.emailVerifiedAt),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId, appealId }, 'Failed to claim approved appeal');
    return { ok: false, error: 'internal_error' };
  }
}

const appealSelect = {
  id: true,
  userId: true,
  email: true,
  description: true,
  evidenceImageIds: true,
  status: true,
  handledByAdminId: true,
  handledAt: true,
  adminNote: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.VerificationAppealSelect;

type AppealRecord = Prisma.VerificationAppealGetPayload<{ select: typeof appealSelect }>;

async function toAppealDto(appeal: AppealRecord): Promise<VerificationAppealDto> {
  const images = await prisma.image.findMany({
    where: { id: { in: appeal.evidenceImageIds }, deletedAt: null },
    select: { id: true, url: true },
  });
  const urlById = new Map(images.map((image) => [image.id, image.url]));

  return {
    appeal_id: appeal.id,
    email: appeal.email,
    description: appeal.description,
    evidence_image_ids: appeal.evidenceImageIds,
    evidence_images: appeal.evidenceImageIds
      .map((imageId) => urlById.get(imageId))
      .filter((url): url is string => url !== undefined),
    status: appeal.status,
    handled_by_admin_id: appeal.handledByAdminId,
    handled_at: appeal.handledAt === null ? null : toUnixSeconds(appeal.handledAt),
    admin_note: appeal.adminNote,
    created_at: toUnixSeconds(appeal.createdAt),
    updated_at: toUnixSeconds(appeal.updatedAt),
  };
}

function uniqueImageIds(imageIds: ImageId[]): ImageId[] {
  return [...new Set(imageIds)];
}
