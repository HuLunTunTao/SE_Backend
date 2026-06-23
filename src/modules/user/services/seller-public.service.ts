// 卖家公开信息服务 —— 游客可查看的卖家主页数据。
//
// 所有操作均为只读公开访问，无需认证。
// 评价仅统计未隐藏的（hiddenAt === null）。

import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import { toUnixSeconds } from '../../../utils/time';
import { serializeAmount } from '../../../utils/amount';
import { getImageUrlMap } from './image.service';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type {
  SellerPublicProfileDto,
  SellerAggregatedStatsDto,
  SellerPublicReviewDto,
  SellerOnSaleItemDto,
} from '../dto';

// ─── 卖家基本信息 ──────────────────────────────────────────────────────

export async function getSellerPublicProfile(
  sellerId: number,
): Promise<Result<SellerPublicProfileDto, 'not_found' | 'internal_error'>> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: sellerId },
      select: { id: true, nickname: true, avatar: true, createdAt: true },
    });
    if (user === null) {
      return { ok: false, error: 'not_found' };
    }

    const statsResult = await getSellerAggregatedStats(sellerId);
    const stats: SellerAggregatedStatsDto = statsResult.ok
      ? statsResult.value
      : {
          on_sale_count: 0,
          completed_order_count: 0,
          avg_rating: 0,
          avg_description_score: 0,
          avg_communication_score: 0,
          avg_fulfillment_score: 0,
          total_review_count: 0,
        };

    return {
      ok: true,
      value: {
        user_id: user.id,
        nickname: user.nickname,
        avatar: user.avatar,
        joined_at: toUnixSeconds(user.createdAt),
        stats,
      },
    };
  } catch (err) {
    logger.error({ err, sellerId }, 'getSellerPublicProfile failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 卖家聚合统计 ──────────────────────────────────────────────────────

export async function getSellerAggregatedStats(
  sellerId: number,
): Promise<Result<SellerAggregatedStatsDto, 'internal_error'>> {
  try {
    const [onSaleCount, completedOrderCount, reviewAgg] = await Promise.all([
      prisma.item.count({ where: { sellerId, status: 'on_sale' } }),
      prisma.order.count({ where: { sellerId, status: 'completed' } }),
      prisma.review.aggregate({
        where: { sellerId, hiddenAt: null },
        _avg: { descriptionScore: true, communicationScore: true, fulfillmentScore: true },
        _count: true,
      }),
    ]);

    const totalReviews = reviewAgg._count;
    const avgD = reviewAgg._avg.descriptionScore ?? 0;
    const avgC = reviewAgg._avg.communicationScore ?? 0;
    const avgF = reviewAgg._avg.fulfillmentScore ?? 0;

    return {
      ok: true,
      value: {
        on_sale_count: onSaleCount,
        completed_order_count: completedOrderCount,
        avg_rating: totalReviews > 0 ? Math.round(((avgD + avgC + avgF) / 3) * 10) / 10 : 0,
        avg_description_score: totalReviews > 0 ? Math.round(avgD * 10) / 10 : 0,
        avg_communication_score: totalReviews > 0 ? Math.round(avgC * 10) / 10 : 0,
        avg_fulfillment_score: totalReviews > 0 ? Math.round(avgF * 10) / 10 : 0,
        total_review_count: totalReviews,
      },
    };
  } catch (err) {
    logger.error({ err, sellerId }, 'getSellerAggregatedStats failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 卖家评价列表 ──────────────────────────────────────────────────────

export interface ListSellerReviewsQuery {
  page?: number;
  pageSize?: number;
  page_size?: number;
}

export async function listSellerReviews(
  sellerId: number,
  q: ListSellerReviewsQuery,
): Promise<Result<{ list: SellerPublicReviewDto[]; pagination: Pagination }, 'internal_error'>> {
  const resolvedPageSize = q.pageSize ?? q.page_size;
  const page = normalizePageQuery({
    ...(q.page === undefined ? {} : { page: q.page }),
    ...(resolvedPageSize === undefined ? {} : { pageSize: resolvedPageSize }),
  });
  try {
    const where = { sellerId, hiddenAt: null };
    const [total, reviews] = await Promise.all([
      prisma.review.count({ where }),
      prisma.review.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          id: true,
          descriptionScore: true,
          communicationScore: true,
          fulfillmentScore: true,
          content: true,
          createdAt: true,
          buyer: { select: { id: true, nickname: true, avatar: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: reviews.map((r) => ({
          review_id: r.id,
          buyer: {
            user_id: r.buyer.id,
            nickname: r.buyer.nickname,
            avatar: r.buyer.avatar,
          },
          description_score: r.descriptionScore,
          communication_score: r.communicationScore,
          fulfillment_score: r.fulfillmentScore,
          content: r.content,
          created_at: toUnixSeconds(r.createdAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, sellerId }, 'listSellerReviews failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 卖家在售商品列表 ──────────────────────────────────────────────────

export async function listSellerOnSaleItems(
  sellerId: number,
  q: PageQuery,
): Promise<Result<{ list: SellerOnSaleItemDto[]; pagination: Pagination }, 'internal_error'>> {
  const page = normalizePageQuery(q);
  try {
    const where = { sellerId, status: 'on_sale' as const };
    const [total, items] = await Promise.all([
      prisma.item.count({ where }),
      prisma.item.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: { id: true, name: true, price: true, imageIds: true, createdAt: true },
      }),
    ]);

    const coverImageIds = items
      .map((item) => item.imageIds[0])
      .filter((id): id is number => id !== undefined);
    const urlMap = await getImageUrlMap(coverImageIds);

    return {
      ok: true,
      value: {
        list: items.map((item) => ({
          item_id: item.id,
          name: item.name,
          price: serializeAmount(item.price),
          cover_image:
            item.imageIds[0] !== undefined ? (urlMap.get(item.imageIds[0]) ?? null) : null,
          created_at: toUnixSeconds(item.createdAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, sellerId }, 'listSellerOnSaleItems failed');
    return { ok: false, error: 'internal_error' };
  }
}
