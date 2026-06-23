// 交易评价 service —— 买家在订单完成后提交评价。
//
// 设计：
//   - 仅订单买家可评价（卖家不可自评）。
//   - 订单必须处于 completed 状态。
//   - 同一订单只能评价一次（orderId unique）。
//   - 评分范围 1-5。
//   - 内容需违禁词检测。

import { prisma } from '../../../database/db-client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { OrderId } from '../../../utils/ids';
import type { Pagination } from '../../../utils/api-response';
import { findProhibitedWords } from '../../../services/banned-word-checker.service';
import { ensureUserCanWrite } from './user-write-guard.service';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';

export type SubmitReviewError =
  | 'invalid_params'
  | 'content_blocked'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'internal_error';

export interface SubmitReviewInput {
  description_score: number;
  communication_score: number;
  fulfillment_score: number;
  content: string;
}

export interface ReviewDto {
  review_id: number;
  order_id: number;
  buyer_id: number;
  seller_id: number;
  description_score: number;
  communication_score: number;
  fulfillment_score: number;
  content: string;
  hidden_at: number | null;
  created_at: number;
}

export interface ReviewSubmittedDto {
  review_id: number;
  order_id: number;
  created_at: number;
}

function isValidScore(score: number): boolean {
  return Number.isInteger(score) && score >= 1 && score <= 5;
}

export async function submitReview(
  actor: AuthenticatedUser,
  orderId: OrderId,
  input: SubmitReviewInput,
): Promise<Result<ReviewSubmittedDto, SubmitReviewError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  const content = input.content.trim();
  if (
    !isValidScore(input.description_score) ||
    !isValidScore(input.communication_score) ||
    !isValidScore(input.fulfillment_score) ||
    content.length === 0
  ) {
    return { ok: false, error: 'invalid_params' };
  }

  let prohibitedHits: readonly string[];
  try {
    prohibitedHits = await findProhibitedWords(content);
  } catch (err) {
    logger.error(
      { err, userId: actor.userId, orderId },
      'Failed to check prohibited words in review',
    );
    return { ok: false, error: 'internal_error' };
  }
  if (prohibitedHits.length > 0) {
    logger.warn(
      { userId: actor.userId, orderId, hitWords: prohibitedHits },
      'Prohibited words detected in review',
    );
    return { ok: false, error: 'content_blocked' };
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, buyerId: true, sellerId: true, status: true },
    });

    if (order === null) {
      return { ok: false, error: 'not_found' };
    }
    if (order.buyerId !== actor.userId) {
      return { ok: false, error: 'forbidden' };
    }
    if (order.status !== 'completed') {
      return { ok: false, error: 'conflict' };
    }

    const existing = await prisma.review.findUnique({
      where: { orderId },
      select: { id: true },
    });
    if (existing !== null) {
      return { ok: false, error: 'conflict' };
    }

    const review = await prisma.review.create({
      data: {
        orderId,
        buyerId: actor.userId,
        sellerId: order.sellerId,
        descriptionScore: input.description_score,
        communicationScore: input.communication_score,
        fulfillmentScore: input.fulfillment_score,
        content,
      },
      select: { id: true, orderId: true, createdAt: true },
    });

    return {
      ok: true,
      value: {
        review_id: review.id,
        order_id: review.orderId,
        created_at: Math.floor(review.createdAt.getTime() / 1000),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId, orderId }, 'Failed to submit review');
    return { ok: false, error: 'internal_error' };
  }
}

export interface ListMyReviewsQuery {
  page?: number;
  pageSize?: number;
  page_size?: number;
}

export async function listMyReviews(
  actor: AuthenticatedUser,
  q: ListMyReviewsQuery,
): Promise<Result<{ list: ReviewDto[]; pagination: Pagination }, 'internal_error'>> {
  const resolvedPageSize = q.pageSize ?? q.page_size;
  const page = normalizePageQuery({
    ...(q.page === undefined ? {} : { page: q.page }),
    ...(resolvedPageSize === undefined ? {} : { pageSize: resolvedPageSize }),
  });
  try {
    const where = { buyerId: actor.userId };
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
          sellerId: true,
          descriptionScore: true,
          communicationScore: true,
          fulfillmentScore: true,
          content: true,
          hiddenAt: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: reviews.map((r) => ({
          review_id: r.id,
          order_id: r.orderId,
          buyer_id: r.buyerId,
          seller_id: r.sellerId,
          description_score: r.descriptionScore,
          communication_score: r.communicationScore,
          fulfillment_score: r.fulfillmentScore,
          content: r.content,
          hidden_at: r.hiddenAt === null ? null : Math.floor(r.hiddenAt.getTime() / 1000),
          created_at: Math.floor(r.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to list my reviews');
    return { ok: false, error: 'internal_error' };
  }
}
