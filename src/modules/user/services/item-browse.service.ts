// 商品浏览 service（买家视角）—— 混合搜索：关键词 + 语义向量 → 融合排序
//
// 搜索策略（优先级从高到低）：
//   1. 商品名完全匹配 keyword — score +100
//   2. 商品名包含 keyword   — score +10
//   3. 商品名语义相似       — score = 1 - cosine_distance
//   4. 描述包含 keyword     — score +1
//   5. 描述语义相似         — score = 0.5 * (1 - cosine_distance)
//   6. 其他弱相关           — score = 0
//
// 关键词和语义结果去重后按 score 降序排列。keyword 为空时回退为普通浏览。

import { prisma } from '../../../database/db-client';
import type { Prisma } from '../../../database/schema/client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { ItemId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { toUnixSeconds } from '../../../utils/time';
import type {
  BuyerItemListItemDto,
  BuyerItemDetailDto,
  ItemBrowseSort,
  ItemCondition,
  ItemTradeLocation,
} from '../dto';
import { getImageUrlMap, getImageUrls } from './image.service';
import { hybridSearch, type RetrievalCandidate } from '../../ai/services/item-retrieval.service';
import type { SearchPlan } from '../../ai/services/query-intent.service';
import { parseAmount, serializeAmount } from '../../../utils/amount';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface BrowseItemsQuery extends PageQuery {
  category?: string;
  condition?: ItemCondition;
  minPrice?: string;
  maxPrice?: string;
  keyword?: string;
  sort?: ItemBrowseSort;
  tradeLocations?: ItemTradeLocation[];
}

// ─── 公开 API ────────────────────────────────────────────────────────────

export async function browseItems(
  q: BrowseItemsQuery,
): Promise<Result<Paginated<BuyerItemListItemDto>, 'invalid_params' | 'internal_error'>> {
  let minCents: number | undefined;
  let maxCents: number | undefined;
  if (q.minPrice !== undefined) {
    const result = parseAmount(q.minPrice);
    if (!result.ok) return { ok: false, error: 'invalid_params' };
    minCents = result.value;
  }
  if (q.maxPrice !== undefined) {
    const result = parseAmount(q.maxPrice);
    if (!result.ok) return { ok: false, error: 'invalid_params' };
    maxCents = result.value;
  }

  const keyword = q.keyword?.trim() ?? '';
  const hasKeyword = keyword.length > 0;

  try {
    const page = normalizePageQuery(q);

    // ── 无关键字：普通浏览（保持原有行为）──
    if (!hasKeyword) {
      return browseItemsPlain(q, page, minCents, maxCents);
    }

    // ── 有关键字：混合搜索 ──
    return await browseItemsHybrid(q, page, keyword, minCents, maxCents);
  } catch (err) {
    logger.error({ err }, 'Failed to browse user items');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 普通浏览（无关键字）─────────────────────────────────────────────────

async function browseItemsPlain(
  q: BrowseItemsQuery,
  page: PageQuery,
  minCents?: number,
  maxCents?: number,
): Promise<Result<Paginated<BuyerItemListItemDto>, 'invalid_params' | 'internal_error'>> {
  const where = buildWhereClause(q, minCents, maxCents);

  const [total, items] = await Promise.all([
    prisma.item.count({ where }),
    prisma.item.findMany({
      where,
      ...toPrismaPagination(page),
      orderBy: toItemBrowseOrder(q.sort),
      select: ITEM_SELECT,
    }),
  ]);

  const result = await toDtoList(items);
  return { ok: true, value: { list: result, pagination: buildPagination(page, total) } };
}

// ─── 混合搜索 ────────────────────────────────────────────────────────────

interface ScoredItem {
  itemId: number;
  name: string;
  category: string;
  condition: string;
  price: number;
  tradeLocations: string[];
  imageIds: number[];
  sellerId: number;
  sellerNickname: string;
  createdAt: Date;
  score: number;
}

const ITEM_SELECT = {
  id: true, name: true, category: true, condition: true,
  price: true, tradeLocations: true, imageIds: true,
  sellerId: true, createdAt: true, description: true,
  seller: { select: { nickname: true } },
} as const;

async function browseItemsHybrid(
  q: BrowseItemsQuery,
  page: PageQuery,
  keyword: string,
  minCents?: number,
  maxCents?: number,
): Promise<Result<Paginated<BuyerItemListItemDto>, 'invalid_params' | 'internal_error'>> {
  const keywordLower = keyword.toLowerCase();

  // 1. 构建 SearchPlan，调用统一混合检索
  const plan: SearchPlan = {
    queryText: keyword,
    category: q.category?.trim() || null,
    condition: (q.condition as SearchPlan['condition']) ?? null,
    minPriceCents: minCents ?? null,
    maxPriceCents: maxCents ?? null,
    tradeLocations: (q.tradeLocations as SearchPlan['tradeLocations']) ?? [],
    sort: 'relevance',
    excludedItemIds: [],
    source: 'new',
  };

  const hybridResult = await hybridSearch(plan);

  // 2. 渐进式评分
  const scored = hybridResult.candidates.map((c) => scoreCandidate(c, keyword, keywordLower));

  // 3. 按 score 降序，同分按商品新鲜度
  const sorted = scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });

  // 4. 分页
  const total = sorted.length;
  const skip = (page.page - 1) * page.pageSize;
  const paged = sorted.slice(skip, skip + page.pageSize);

  const coverUrlMap = await getImageUrlMap(paged.flatMap((item) => item.imageIds.slice(0, 1)));

  return {
    ok: true,
    value: {
      list: paged.map((item) => ({
        item_id: item.itemId,
        name: item.name,
        category: item.category,
        condition: item.condition as ItemCondition,
        price: serializeAmount(item.price),
        trade_locations: toItemTradeLocations(item.tradeLocations),
        cover_image: getFirstImageUrl(item.imageIds, coverUrlMap),
        status: 'on_sale' as const,
        seller_id: item.sellerId,
        seller_nickname: item.sellerNickname ?? '',
        created_at: toUnixSeconds(item.createdAt),
      })),
      pagination: buildPagination(page, total),
    },
  };
}

// ─── 评分函数 ────────────────────────────────────────────────────────────

function scoreCandidate(
  c: RetrievalCandidate,
  _keyword: string,
  keywordLower: string,
): ScoredItem {
  let score = 0;
  const nameLower = c.name.toLowerCase();
  const descLower = (c.description ?? '').toLowerCase();

  // 商品名完全匹配
  if (nameLower === keywordLower) {
    score += 100;
  }
  // 商品名包含匹配
  else if (nameLower.includes(keywordLower)) {
    score += 10;
  }
  // 描述包含匹配
  if (descLower.includes(keywordLower)) {
    score += 1;
  }
  // 语义相似度：仅对语义来源且关键词未得分的结果
  if (c.source === 'semantic' && c.cosineDistance !== undefined && score === 0) {
    score = (1 - c.cosineDistance) * 10;
  }
  // 新鲜度加分
  const ageDays = (Date.now() - c.createdAt.getTime()) / (1000 * 60 * 60 * 24);
  score += Math.max(0, 1 - ageDays / 30) * 0.1;

  return {
    itemId: c.itemId,
    name: c.name,
    category: c.category,
    condition: c.condition,
    price: c.priceCents,
    tradeLocations: c.tradeLocations,
    imageIds: c.imageIds,
    sellerId: c.sellerId,
    sellerNickname: c.sellerNickname ?? '',
    createdAt: c.createdAt,
    score,
  };
}

// ─── 公共辅助 ────────────────────────────────────────────────────────────

function buildWhereClause(
  q: BrowseItemsQuery,
  minCents?: number,
  maxCents?: number,
): Prisma.ItemWhereInput {
  const where: Prisma.ItemWhereInput = { status: 'on_sale' };

  if (q.category !== undefined && q.category.trim().length > 0) {
    where.category = q.category.trim();
  }
  if (q.condition !== undefined) {
    where.condition = q.condition;
  }
  if (minCents !== undefined || maxCents !== undefined) {
    const priceFilter: Record<string, number> = {};
    if (minCents !== undefined) priceFilter['gte'] = minCents;
    if (maxCents !== undefined) priceFilter['lte'] = maxCents;
    where.price = priceFilter;
  }
  if (q.tradeLocations !== undefined && q.tradeLocations.length > 0) {
    where.tradeLocations = { hasSome: q.tradeLocations };
  }

  return where;
}

async function toDtoList(
  items: Array<{
    id: number; name: string; category: string; condition: string;
    price: number; tradeLocations: string[]; imageIds: number[];
    sellerId: number; createdAt: Date;
    seller: { nickname: string };
  }>,
): Promise<BuyerItemListItemDto[]> {
  const coverUrlMap = await getImageUrlMap(items.flatMap((item) => item.imageIds.slice(0, 1)));
  return items.map((item) => ({
    item_id: item.id,
    name: item.name,
    category: item.category,
    condition: item.condition as ItemCondition,
    price: serializeAmount(item.price),
    trade_locations: toItemTradeLocations(item.tradeLocations),
    cover_image: getFirstImageUrl(item.imageIds, coverUrlMap),
    status: 'on_sale' as const,
    seller_id: item.sellerId,
    seller_nickname: item.seller.nickname,
    created_at: toUnixSeconds(item.createdAt),
  }));
}

/**
 * 商品详情（买家视角）。
 *
 * 实现：
 *  1) prisma.item.findUnique + include seller
 *  2) status 不在 {on_sale, trading, sold} → 'not_found'
 *     （pending_review / rejected / off_shelf 对买家透明）
 *  3) seller.contact：
 *     - status='on_sale'  → 暂不暴露（避免被骚扰），返回 null
 *     - status='trading'/'sold' 且当前调用方就是 buyer → 返回真实 contact
 *     - 其它情况 → null
 *     具体策略以团队规范为准；本注释只给推荐做法
 */
export async function getItemDetailForBuyer(
  itemId: ItemId,
  actor?: AuthenticatedUser,
): Promise<Result<BuyerItemDetailDto, 'not_found' | 'internal_error'>> {
  try {
    const item = await prisma.item.findUnique({
      where: { id: itemId },
      select: {
        id: true,
        name: true,
        category: true,
        condition: true,
        price: true,
        description: true,
        tradeLocations: true,
        imageIds: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        seller: {
          select: {
            id: true,
            nickname: true,
            avatar: true,
            contact: true,
          },
        },
        orders: {
          where: {
            buyerId: actor?.userId ?? -1,
            status: { in: ['escrowed', 'shipped', 'completed'] },
          },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (item === null || !isBuyerVisibleItemStatus(item.status)) {
      return { ok: false, error: 'not_found' };
    }

    // 并行查询卖家统计（评价均分 + 成交数）
    const [reviewAgg, completedOrderCount] = await Promise.all([
      prisma.review.aggregate({
        where: { sellerId: item.seller.id, hiddenAt: null },
        _avg: { descriptionScore: true, communicationScore: true, fulfillmentScore: true },
        _count: true,
      }),
      prisma.order.count({ where: { sellerId: item.seller.id, status: 'completed' } }),
    ]);

    const reviewCount = reviewAgg._count;
    const avgD = reviewAgg._avg.descriptionScore ?? 0;
    const avgC = reviewAgg._avg.communicationScore ?? 0;
    const avgF = reviewAgg._avg.fulfillmentScore ?? 0;
    const sellerAvgRating =
      reviewCount > 0 ? Math.round(((avgD + avgC + avgF) / 3) * 10) / 10 : null;

    const canSeeSellerContact =
      actor !== undefined && item.status !== 'on_sale' && item.orders.length > 0;

    return {
      ok: true,
      value: {
        item_id: item.id,
        name: item.name,
        category: item.category,
        condition: item.condition,
        price: serializeAmount(item.price),
        description: item.description,
        trade_locations: toItemTradeLocations(item.tradeLocations),
        images: await getImageUrls(item.imageIds),
        status: item.status,
        seller: {
          user_id: item.seller.id,
          nickname: item.seller.nickname,
          avatar: item.seller.avatar,
          contact: canSeeSellerContact ? item.seller.contact : null,
        },
        seller_avg_rating: sellerAvgRating,
        seller_completed_order_count: completedOrderCount,
        created_at: toUnixSeconds(item.createdAt),
        updated_at: toUnixSeconds(item.updatedAt),
      },
    };
  } catch (err) {
    logger.error({ err, itemId }, 'Failed to get buyer item detail');
    return { ok: false, error: 'internal_error' };
  }
}

function toItemBrowseOrder(sort: ItemBrowseSort | undefined): Prisma.ItemOrderByWithRelationInput {
  switch (sort) {
    case 'price_asc':
      return { price: 'asc' };
    case 'price_desc':
      return { price: 'desc' };
    case 'newest':
    case undefined:
      return { createdAt: 'desc' };
  }
}

function isBuyerVisibleItemStatus(status: string): status is BuyerItemDetailDto['status'] {
  return status === 'on_sale' || status === 'reserved' || status === 'trading' || status === 'sold';
}

function toItemTradeLocations(values: readonly string[]): ItemTradeLocation[] {
  return values.filter((value): value is ItemTradeLocation => isItemTradeLocation(value));
}

function isItemTradeLocation(value: string): value is ItemTradeLocation {
  return (
    value === 'east_campus' ||
    value === 'west_campus' ||
    value === 'online' ||
    value === 'peili' ||
    value === 'yantai' ||
    value === 'sanya' ||
    value === 'other'
  );
}

function getFirstImageUrl(
  imageIds: readonly number[],
  imageUrlMap: Map<number, string>,
): string | null {
  const firstImageId = imageIds[0];
  return firstImageId === undefined ? null : (imageUrlMap.get(firstImageId) ?? null);
}
