// 申诉认证治理 service —— admin 列表、详情、通过/驳回。

import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import { prisma } from '../../../database/db-client';
import { Prisma, type VerificationAppealStatus } from '../../../database/schema/client';
import type { AppealId } from '../../../utils/ids';
import type { Pagination } from '../../../utils/api-response';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { PageQuery } from '../../../utils/pagination';
import type { Result } from '../../../utils/result';
import { toUnixSeconds } from '../../../utils/time';
import type { AppealDetailDto, AppealListItemDto, AppealStatus } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListAppealsQuery extends PageQuery {
  status?: AppealStatus | 'all';
}

export interface HandleAppealInput {
  action: 'approve' | 'reject';
  adminNote?: string;
}

export async function listAppeals(
  q: ListAppealsQuery,
): Promise<Result<Paginated<AppealListItemDto>, 'internal_error'>> {
  try {
    const page = normalizePageQuery(q);
    const where: Prisma.VerificationAppealWhereInput = {};
    if (q.status !== undefined && q.status !== 'all') {
      where.status = q.status;
    }

    const [total, appeals] = await Promise.all([
      prisma.verificationAppeal.count({ where }),
      prisma.verificationAppeal.findMany({
        where,
        ...toPrismaPagination(page),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          userId: true,
          email: true,
          status: true,
          createdAt: true,
          user: { select: { nickname: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: appeals.map((appeal) => ({
          appeal_id: appeal.id,
          user_id: appeal.userId,
          user_nickname: appeal.user.nickname,
          email: appeal.email,
          status: appeal.status,
          created_at: toUnixSeconds(appeal.createdAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function getAppealDetail(
  appealId: AppealId,
): Promise<Result<AppealDetailDto, 'not_found' | 'internal_error'>> {
  try {
    const appeal = await prisma.verificationAppeal.findUnique({
      where: { id: appealId },
      select: appealDetailSelect,
    });
    if (appeal === null) {
      return { ok: false, error: 'not_found' };
    }
    return { ok: true, value: await toAppealDetailDto(appeal) };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function handleAppeal(
  actor: AuthenticatedAdmin,
  appealId: AppealId,
  input: HandleAppealInput,
): Promise<Result<void, 'invalid_params' | 'not_found' | 'conflict' | 'internal_error'>> {
  const adminNote = normalizeAdminNote(input.adminNote);
  if (input.action === 'reject' && adminNote === undefined) {
    return { ok: false, error: 'invalid_params' };
  }

  const result = await prisma.$transaction(async (tx) => {
    const appeal = await tx.verificationAppeal.findUnique({
      where: { id: appealId },
      select: { id: true, userId: true, email: true, status: true },
    });
    if (appeal === null) {
      return { ok: false, error: 'not_found' } as const;
    }
    if (appeal.status !== 'pending') {
      return { ok: false, error: 'conflict' } as const;
    }

    if (input.action === 'approve') {
      const [appealUser, boundUser] = await Promise.all([
        tx.user.findUnique({
          where: { id: appeal.userId },
          select: { email: true, emailVerifiedAt: true },
        }),
        tx.user.findFirst({
          where: { email: appeal.email, NOT: { id: appeal.userId } },
          select: { id: true },
        }),
      ]);
      if (appealUser === null) {
        return { ok: false, error: 'not_found' } as const;
      }
      if (boundUser !== null) {
        return { ok: false, error: 'conflict' } as const;
      }
      if (
        appealUser.emailVerifiedAt !== null &&
        appealUser.email !== null &&
        appealUser.email !== appeal.email
      ) {
        return { ok: false, error: 'conflict' } as const;
      }

      await tx.user.update({
        where: { id: appeal.userId },
        data: { email: appeal.email, emailVerifiedAt: new Date() },
      });
    }

    await tx.verificationAppeal.update({
      where: { id: appealId },
      data: {
        status: appealStatusForAction(input.action),
        handledByAdminId: actor.adminId,
        handledAt: new Date(),
        ...(adminNote === undefined ? {} : { adminNote }),
      },
    });

    await tx.adminOperationLog.create({
      data: {
        adminId: actor.adminId,
        operation: 'appeal_handle',
        targetType: 'appeal',
        targetId: appealId,
        meta: {
          action: input.action,
          ...(adminNote === undefined ? {} : { admin_note: adminNote }),
        },
      },
    });

    return { ok: true, value: undefined } as const;
  });

  return result;
}

function appealStatusForAction(action: 'approve' | 'reject'): VerificationAppealStatus {
  return action === 'approve' ? 'approved' : 'rejected';
}

function normalizeAdminNote(adminNote: string | undefined): string | undefined {
  const trimmed = adminNote?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

const appealDetailSelect = {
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
  user: { select: { nickname: true } },
} satisfies Prisma.VerificationAppealSelect;

type AppealDetailRecord = Prisma.VerificationAppealGetPayload<{
  select: typeof appealDetailSelect;
}>;

async function toAppealDetailDto(appeal: AppealDetailRecord): Promise<AppealDetailDto> {
  const images = await prisma.image.findMany({
    where: { id: { in: appeal.evidenceImageIds }, deletedAt: null },
    select: { id: true, url: true },
  });
  const urlById = new Map(images.map((image) => [image.id, image.url]));

  return {
    appeal_id: appeal.id,
    user_id: appeal.userId,
    user_nickname: appeal.user.nickname,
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
