// 商品浏览 service（买家视角）—— 列表 / 详情。
// 注意：列表只能看到 status='on_sale'；详情允许 'on_sale' | 'reserved' | 'trading' | 'sold'。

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
  /** 单位：元字符串，如 "18.50"。 */
  minPrice?: string;
  maxPrice?: string;
  keyword?: string;
  sort?: ItemBrowseSort;
  tradeLocations?: ItemTradeLocation[];
}

/**
 * 浏览在售商品列表。
 *
 * 实现：
 *  1) where 强制 status='on_sale'
 *  2) category / keyword（name OR description contains）/ price 范围 / trade_locations 按需追加
 *  3) sort:
 *     - newest    → orderBy createdAt desc
 *     - price_asc → orderBy price asc
 *     - price_desc → orderBy price desc
 *     缺省 newest
 *  4) cover_image 取 imageIds[0] 对应 URL
 *  5) seller 关联只 select 必要的 nickname
 */
export async function browseItems(
  q: BrowseItemsQuery,
): Promise<Result<Paginated<BuyerItemListItemDto>, 'invalid_params' | 'internal_error'>> {
  // 验证并解析价格参数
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

  try {
    const page = normalizePageQuery(q);
    const where: Prisma.ItemWhereInput = { status: 'on_sale' };

    if (q.category !== undefined && q.category.trim().length > 0) {
      where.category = q.category.trim();
    }
    if (q.condition !== undefined) {
      where.condition = q.condition;
    }
    if (q.keyword !== undefined && q.keyword.trim().length > 0) {
      const keyword = q.keyword.trim();
      where.OR = [{ name: { contains: keyword } }, { description: { contains: keyword } }];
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

    const [total, items] = await Promise.all([
      prisma.item.count({ where }),
      prisma.item.findMany({
        where,
        ...toPrismaPagination(page),
        orderBy: toItemBrowseOrder(q.sort),
        select: {
          id: true,
          name: true,
          category: true,
          condition: true,
          price: true,
          tradeLocations: true,
          imageIds: true,
          sellerId: true,
          createdAt: true,
          seller: {
            select: {
              nickname: true,
            },
          },
        },
      }),
    ]);

    const coverUrlMap = await getImageUrlMap(items.flatMap((item) => item.imageIds.slice(0, 1)));

    return {
      ok: true,
      value: {
        list: items.map((item) => ({
          item_id: item.id,
          name: item.name,
          category: item.category,
          condition: item.condition,
          price: serializeAmount(item.price),
          trade_locations: toItemTradeLocations(item.tradeLocations),
          cover_image: getFirstImageUrl(item.imageIds, coverUrlMap),
          status: 'on_sale' as const,
          seller_id: item.sellerId,
          seller_nickname: item.seller.nickname,
          created_at: toUnixSeconds(item.createdAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err }, 'Failed to browse user items');
    return { ok: false, error: 'internal_error' };
  }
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
