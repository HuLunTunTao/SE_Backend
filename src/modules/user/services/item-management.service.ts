// 商品发布与管理 service（卖家视角）。
// 状态流转参考 docs/接口文档.md 第 2.7.3 节及 docs/产品抽象.md 商品状态表。
//
// 等所有 TODO 填实后，请把下面这行 eslint-disable 移除。
/* eslint-disable @typescript-eslint/require-await */

import type { Result } from '../../../utils/result';
import { unimplemented } from '../../../utils/result';
import type { ItemId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type {
  PublishItemInput,
  EditItemInput,
  MyItemListItemDto,
  ItemPublishedDto,
  ItemStatusChangedDto,
  MyItemStatusFilter,
} from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 发布 ────────────────────────────────────────────────────────────

/**
 * 卖家发布新商品。落库后 status='pending_review'，等管理员审核。
 *
 * TODO：
 *  1) 校验：name 非空、price > 0、images.length 介于 [1, 9]、condition 是合法枚举
 *     不合法 → 'invalid_params'
 *  2) actor 处于 banned → 'forbidden'
 *  3) prisma.item.create({ data: { ...input, sellerId: actor.userId, status: 'pending_review' } })
 *  4) 返回 { item_id, status, created_at }
 */
export async function publishItem(
  _actor: AuthenticatedUser,
  _input: PublishItemInput,
): Promise<Result<ItemPublishedDto, 'invalid_params' | 'forbidden' | 'internal_error'>> {
  return unimplemented();
}

// ─── 我发布的商品列表 ────────────────────────────────────────────────

export interface ListMyItemsQuery extends PageQuery {
  status?: MyItemStatusFilter;
  keyword?: string;
}

/**
 * 列出当前用户发布的商品。
 *
 * TODO：
 *  1) where: { sellerId: actor.userId }
 *  2) status !== 'all' && status !== undefined → 追加 status filter
 *  3) keyword → name contains
 *  4) orderBy createdAt desc
 *  5) cover_image = images[0] ?? null
 */
export async function listMyItems(
  _actor: AuthenticatedUser,
  _q: ListMyItemsQuery,
): Promise<Result<Paginated<MyItemListItemDto>, 'internal_error'>> {
  return unimplemented();
}

// ─── 编辑 ────────────────────────────────────────────────────────────

/**
 * 编辑自己发布的商品。
 *
 * TODO：
 *  1) prisma.item.findUnique；不存在 → 'not_found'
 *  2) sellerId !== actor.userId → 'forbidden'
 *  3) status 不在 {pending_review, on_sale, off_shelf} → 'conflict'
 *     （trading / sold / rejected 不允许编辑）
 *  4) 字段级校验同 publishItem
 *  5) prisma.item.update（仅更新传入字段）
 *     注意：编辑过的商品如果当前是 on_sale，是否要回退到 pending_review 重审？
 *     本骨架不强制；按团队规范决定，并在 PR 描述里写清楚。
 */
export async function editItem(
  _actor: AuthenticatedUser,
  _itemId: ItemId,
  _input: EditItemInput,
): Promise<
  Result<
    ItemStatusChangedDto,
    'invalid_params' | 'not_found' | 'forbidden' | 'conflict' | 'internal_error'
  >
> {
  return unimplemented();
}

// ─── 下架 / 重新上架 ─────────────────────────────────────────────────

/**
 * 卖家下架自己的商品（on_sale → off_shelf）。
 *
 * TODO：
 *  1) findUnique；不存在 → 'not_found'
 *  2) sellerId 校验 → 'forbidden'
 *  3) status !== 'on_sale' → 'conflict'
 *  4) update status = 'off_shelf'
 */
export async function offShelfMyItem(
  _actor: AuthenticatedUser,
  _itemId: ItemId,
): Promise<
  Result<ItemStatusChangedDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>
> {
  return unimplemented();
}

/**
 * 卖家重新上架自己的商品（off_shelf → pending_review）。
 *
 * TODO：
 *  1) findUnique；不存在 → 'not_found'
 *  2) sellerId 校验 → 'forbidden'
 *  3) status !== 'off_shelf' → 'conflict'
 *  4) update status = 'pending_review'，等待管理员重新审核
 */
export async function restoreMyItem(
  _actor: AuthenticatedUser,
  _itemId: ItemId,
): Promise<
  Result<ItemStatusChangedDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>
> {
  return unimplemented();
}
