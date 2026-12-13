// 管理员评价管理 service —— 列表 / 隐藏 / 恢复
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { ReviewId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { prisma } from '../../../database/db-client';
import { writeLog } from './operation-log.service';
import type { ReviewListItemDto } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListReviewsQuery extends PageQuery {
  status?: 'normal' | 'hidden';
  keyword?: string;
}

export async function listReviews(
  q: ListReviewsQuery,
): Promise<Result<Paginated<ReviewListItemDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);
  const where: Record<string, unknown> = {};

  if (q.status === 'hidden') {
    where['hiddenAt'] = { not: null };
  } else if (q.status === 'normal') {
    where['hiddenAt'] = null;
  }

  if (q.keyword !== undefined && q.keyword.trim().length > 0) {
    const kw = q.keyword.trim();
    where['OR'] = [{ content: { contains: kw } }, { buyer: { nickname: { contains: kw } } }];
  }

  try {
    const [total, reviews] = await Promise.all([
      prisma.review.count({ where }),
      prisma.review.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          id: true,
          orderId: true,
          buyerId: true,
          descriptionScore: true,
          communicationScore: true,
          fulfillmentScore: true,
          content: true,
          hiddenAt: true,
          hiddenByAdminId: true,
          createdAt: true,
          order: { select: { itemId: true, item: { select: { name: true } } } },
          buyer: { select: { nickname: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: reviews.map((r) => ({
          review_id: r.id,
          order_id: r.orderId,
          item_id: r.order.itemId,
          item_name: r.order.item.name,
          reviewer_id: r.buyerId,
          reviewer_nickname: r.buyer.nickname,
          description_score: r.descriptionScore,
          communication_score: r.communicationScore,
          fulfillment_score: r.fulfillmentScore,
          content: r.content,
          hidden: r.hiddenAt !== null,
          hidden_by_admin_id: r.hiddenByAdminId,
          created_at: Math.floor(r.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function hideReview(
  actor: AuthenticatedAdmin,
  reviewId: ReviewId,
  input: { reason?: string },
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const review = await prisma.review.findUnique({
      where: { id: reviewId },
      select: { id: true, hiddenAt: true },
    });
    if (review === null) return { ok: false, error: 'not_found' };
    if (review.hiddenAt !== null) return { ok: false, error: 'conflict' };

    await prisma.review.update({
      where: { id: reviewId },
      data: { hiddenAt: new Date(), hiddenByAdminId: actor.adminId },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'review_hide',
      targetType: 'review',
      targetId: reviewId,
      meta: { reason: input.reason },
    });

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function restoreReview(
  actor: AuthenticatedAdmin,
  reviewId: ReviewId,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const review = await prisma.review.findUnique({
      where: { id: reviewId },
      select: { id: true, hiddenAt: true },
    });
    if (review === null) return { ok: false, error: 'not_found' };
    if (review.hiddenAt === null) return { ok: false, error: 'conflict' };

    await prisma.review.update({
      where: { id: reviewId },
      data: { hiddenAt: null, hiddenByAdminId: null },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'review_restore',
      targetType: 'review',
      targetId: reviewId,
    });

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
