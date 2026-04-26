// 商品浏览 service（买家视角）—— 列表 / 详情。
// 注意：列表只能看到 status='on_sale'；详情允许 'on_sale' | 'trading' | 'sold'。
//
// 等所有 TODO 填实后，请把下面这行 eslint-disable 移除。
/* eslint-disable @typescript-eslint/require-await */

import type { Result } from '../../../utils/result';
import { unimplemented } from '../../../utils/result';
import type { ItemId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { BuyerItemListItemDto, BuyerItemDetailDto, ItemBrowseSort } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface BrowseItemsQuery extends PageQuery {
  category?: string;
  /** 单位：元，整数或小数皆可。 */
  minPrice?: number;
  maxPrice?: number;
  keyword?: string;
  sort?: ItemBrowseSort;
}

/**
 * 浏览在售商品列表。
 *
 * TODO：
 *  1) where 强制 status='on_sale'
 *  2) category / keyword（name OR description contains）/ price 范围按需追加
 *  3) sort:
 *     - newest    → orderBy createdAt desc
 *     - price_asc → orderBy price asc
 *     - price_desc → orderBy price desc
 *     缺省 newest
 *  4) cover_image 取 images[0] ?? null
 *  5) seller 关联只 select 必要的 nickname
 */
export async function browseItems(
  _q: BrowseItemsQuery,
): Promise<Result<Paginated<BuyerItemListItemDto>, 'internal_error'>> {
  return unimplemented();
}

/**
 * 商品详情（买家视角）。
 *
 * TODO：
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
  _itemId: ItemId,
): Promise<Result<BuyerItemDetailDto, 'not_found' | 'internal_error'>> {
  return unimplemented();
}
