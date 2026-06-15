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

// 语义搜索过滤常量
const TOP_GAP = 0.15;              // 与第一名的余弦距离差距不超过此值
const ABSOLUTE_MAX_DISTANCE = 0.7; // 绝对上限：余弦距离超过此值绝不展示
const MIN_SEMANTIC_RESULTS = 3;    // 语义过滤后至少保留条数
const MAX_SEMANTIC_RESULTS = 20;   // 语义过滤后最多保留条数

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

  // 1. 关键词召回（不限制排序，取较多候选）
  const keywordItems = await prisma.item.findMany({
    where: {
      ...buildWhereClause(q, minCents, maxCents),
      OR: [
        { name: { contains: keyword, mode: 'insensitive' } },
        { description: { contains: keyword, mode: 'insensitive' } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: ITEM_SELECT,
  });

  // 2. 语义召回（有向量索引的商品）
  let semanticItems: Awaited<ReturnType<typeof prisma.item.findMany>> = [];
  try {
    const { generateEmbedding } = await import('../../../utils/embedding');
    const embResult = await generateEmbedding(keyword);
    if (embResult.ok) {
      const vector = embResult.value.embeddings[0]!;
      const vectorLiteral = `[${vector.join(',')}]`;

      // 构建参数化 SQL
      const hasLocations = q.tradeLocations !== undefined && q.tradeLocations.length > 0;
      const hasCondition = q.condition !== undefined;
      const hasCategory = q.category !== undefined && q.category.trim().length > 0;
      const hasMin = minCents !== undefined;
      const hasMax = maxCents !== undefined;

      const rows = await prisma.$queryRawUnsafe<
        Array<{
          id: number; name: string; category: string; condition: string;
          price: number; tradeLocations: string[]; imageIds: number[];
          sellerId: number; createdAt: Date; nickname: string;
          cosineDistance: number;
        }>
      >(
        `SELECT i."id", i."name", i."category", i."condition"::text,
                i."price", i."tradeLocations", i."imageIds",
                i."sellerId", i."createdAt", u."nickname",
                e."embedding" <=> $1::vector as "cosineDistance"
         FROM "ItemTextEmbedding" e
         JOIN "Item" i ON e."itemId" = i."id"
         JOIN "User" u ON u."id" = i."sellerId"
         WHERE i."status" = 'on_sale'
           AND e."embedding" <=> $1::vector < ${ABSOLUTE_MAX_DISTANCE}
           ${hasCategory ? 'AND i."category" = $2' : ''}
           ${hasCondition ? `AND i."condition" = $${hasCategory ? 3 : 2}` : ''}
           ${hasLocations ? `AND i."tradeLocations" && $${2 + (hasCategory ? 1 : 0) + (hasCondition ? 1 : 0)}::text[]` : ''}
           ${hasMin ? `AND i."price" >= $${2 + (hasCategory ? 1 : 0) + (hasCondition ? 1 : 0) + (hasLocations ? 1 : 0)}` : ''}
           ${hasMax ? `AND i."price" <= $${2 + (hasCategory ? 1 : 0) + (hasCondition ? 1 : 0) + (hasLocations ? 1 : 0) + (hasMin ? 1 : 0)}` : ''}
         ORDER BY e."embedding" <=> $1::vector ASC
         LIMIT 100`,
        vectorLiteral,
        ...(hasCategory ? [q.category!.trim()] : []),
        ...(hasCondition ? [q.condition!] : []),
        ...(hasLocations ? [q.tradeLocations!] : []),
        ...(hasMin ? [minCents!] : []),
        ...(hasMax ? [maxCents!] : []),
      );

      semanticItems = rows.map((r) => ({
        id: r.id, name: r.name, category: r.category,
        condition: r.condition as string, price: r.price,
        tradeLocations: r.tradeLocations, imageIds: r.imageIds,
        sellerId: r.sellerId, createdAt: r.createdAt,
        seller: { nickname: r.nickname },
        cosineDistance: r.cosineDistance,
      }));
    }
  } catch {
    // 语义搜索失败不影响关键词结果
    logger.warn('Semantic search in browseItemsHybrid failed, using keyword only');
  }

  // 3. 语义结果相对阈值过滤
  const filteredSemantic = filterSemanticByRelativeGap(semanticItems);

  // 4. 去重 + 评分
  const scoreMap = new Map<number, ScoredItem>();

  for (const item of keywordItems) {
    const s = scoreItem(item, keyword, keywordLower, false);
    const existing = scoreMap.get(item.id);
    if (existing === undefined || s.score > existing.score) {
      scoreMap.set(item.id, s);
    }
  }

  for (const item of filteredSemantic) {
    if (scoreMap.has(item.id)) continue; // 关键词已覆盖
    const s = scoreItem(item, keyword, keywordLower, true);
    scoreMap.set(item.id, s);
  }

  // 4. 按 score 降序，同分按商品新鲜度
  const sorted = [...scoreMap.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });

  // 5. 分页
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
        seller_nickname: item.sellerNickname,
        created_at: toUnixSeconds(item.createdAt),
      })),
      pagination: buildPagination(page, total),
    },
  };
}

// ─── 评分函数 ────────────────────────────────────────────────────────────

function scoreItem(
  item: { id: number; name: string; description?: string; createdAt: Date; cosineDistance?: number },
  keyword: string,
  keywordLower: string,
  fromSemantic: boolean,
): ScoredItem {
  let score = 0;
  const nameLower = item.name.toLowerCase();
  const descLower = (item.description ?? '').toLowerCase();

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
  // 语义相似度：余弦距离越小越相似，1 - distance 得到 0~1 的相似度
  if (fromSemantic && item.cosineDistance !== undefined && score === 0) {
    score = (1 - item.cosineDistance) * 10;
  }
  // 新鲜度加分
  const ageDays = (Date.now() - item.createdAt.getTime()) / (1000 * 60 * 60 * 24);
  score += Math.max(0, 1 - ageDays / 30) * 0.1;

  return { ...item, score, itemId: item.id } as unknown as ScoredItem;
}

// ─── 语义相对阈值过滤 ──────────────────────────────────────────────────

type SemanticRow = {
  id: number; cosineDistance: number;
};

function filterSemanticByRelativeGap<T extends SemanticRow>(rows: T[]): T[] {
  if (rows.length === 0) return [];

  // 按余弦距离升序（越近越相似）
  const sorted = [...rows].sort((a, b) => a.cosineDistance - b.cosineDistance);

  // 相对阈值：保留距离不超过 第一名距离+0.15 的结果
  const topDistance = sorted[0]!.cosineDistance;
  const keepDistance = Math.min(topDistance + TOP_GAP, ABSOLUTE_MAX_DISTANCE);

  let filtered = sorted.filter((r) => r.cosineDistance <= keepDistance);

  // 兜底：最少 3 条，最多 20 条
  if (filtered.length < MIN_SEMANTIC_RESULTS) {
    filtered = sorted.slice(0, MIN_SEMANTIC_RESULTS);
  }
  if (filtered.length > MAX_SEMANTIC_RESULTS) {
    filtered = filtered.slice(0, MAX_SEMANTIC_RESULTS);
  }

  return filtered;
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
