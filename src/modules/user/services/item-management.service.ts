// 商品发布与管理 service（卖家视角）。
// 状态流转参考 docs/接口文档.md 第 2.7.3 节及 docs/产品抽象.md 商品状态表。

import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import type { Result } from '../../../utils/result';
import { logger } from '../../../utils/logger';
import type { ItemId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { toUnixSeconds } from '../../../utils/time';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type {
  PublishItemInput,
  EditItemInput,
  MyItemListItemDto,
  MyItemDetailDto,
  ItemPublishedDto,
  ItemStatusChangedDto,
  MyItemStatusFilter,
  ItemCondition,
  ItemStatus,
  ItemTradeLocation,
} from '../dto';
import { ensureUserCanWrite } from './user-write-guard.service';
import { findProhibitedWords } from '../../../services/banned-word-checker.service';
import { getImageUrlMap, getImageUrls, validateOwnedImageIds } from './image.service';
import { parseAmount, serializeAmount } from '../../../utils/amount';
import { enqueueItemImageIndexTask } from './image-search.service';
import { enqueueEmbeddingTask as enqueueTextEmbeddingTask } from '../../ai/services/item-text-embedding.service';
import { enqueuePreferenceEmbeddingTask } from '../../ai/services/item-preference-embedding.service';
import { sendOrderEvent } from './order.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 发布 ────────────────────────────────────────────────────────────

/**
 * 卖家发布新商品。落库后 status='pending_review'，等管理员审核。
 *
 * 实现：
 *  1) 校验：name 非空、price > 0、image_ids.length 介于 [1, 9]、condition 是合法枚举
 *     不合法 → 'invalid_params'
 *  2) actor 处于 banned → 'forbidden'
 *  3) prisma.item.create({ data: { ...input, sellerId: actor.userId, status: 'pending_review' } })
 *  4) 返回 { item_id, status, created_at }
 */
export async function publishItem(
  actor: AuthenticatedUser,
  input: PublishItemInput,
): Promise<
  Result<ItemPublishedDto, 'invalid_params' | 'content_blocked' | 'forbidden' | 'internal_error'>
> {
  const normalizedInput = normalizePublishItemInput(input);
  if (normalizedInput === null) {
    return { ok: false, error: 'invalid_params' };
  }

  let prohibitedHit: { field: 'name' | 'description'; words: readonly string[] } | null;
  try {
    prohibitedHit = await detectProhibitedInItemFields({
      name: normalizedInput.name,
      description: normalizedInput.description,
    });
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to check prohibited words on publish');
    return { ok: false, error: 'internal_error' };
  }
  if (prohibitedHit !== null) {
    logger.warn(
      { userId: actor.userId, field: prohibitedHit.field, hitWords: prohibitedHit.words },
      'Prohibited words detected on publish',
    );
    return { ok: false, error: 'content_blocked' };
  }

  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }
    const imageIdsValid = await validateOwnedImageIds(actor.userId, normalizedInput.imageIds);
    if (!imageIdsValid) {
      return { ok: false, error: 'invalid_params' };
    }

    const priceCents = parseAmount(normalizedInput.price);
    if (!priceCents.ok) {
      return { ok: false, error: 'invalid_params' };
    }

    const createData: Prisma.ItemUncheckedCreateInput = {
      name: normalizedInput.name,
      category: normalizedInput.category,
      condition: normalizedInput.condition,
      price: priceCents.value,
      description: normalizedInput.description,
      imageIds: normalizedInput.imageIds,
      tradeLocations: normalizedInput.tradeLocations,
      sellerId: actor.userId,
      status: 'pending_review',
    };
    if (normalizedInput.template_fields !== undefined) {
      createData.templateFields = normalizedInput.template_fields as Prisma.InputJsonValue;
    }
    if (normalizedInput.custom_fields !== undefined) {
      createData.customFields = normalizedInput.custom_fields as Prisma.InputJsonValue;
    }

    const item = await prisma.item.create({
      data: createData,
      select: {
        id: true,
        status: true,
        createdAt: true,
      },
    });
    await enqueueItemImageIndexTask(item.id);
    void enqueueTextEmbeddingTask(item.id);
    void enqueuePreferenceEmbeddingTask(item.id);

    return {
      ok: true,
      value: {
        item_id: item.id,
        status: 'pending_review',
        created_at: toUnixSeconds(item.createdAt),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to publish item');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 我发布的商品列表 ────────────────────────────────────────────────

export interface ListMyItemsQuery extends PageQuery {
  status?: MyItemStatusFilter;
  keyword?: string;
}

/**
 * 列出当前用户发布的商品。
 *
 * 实现：
 *  1) where: { sellerId: actor.userId }
 *  2) status !== 'all' && status !== undefined → 追加 status filter
 *  3) keyword → name contains
 *  4) orderBy createdAt desc
 *  5) cover_image = imageIds[0] 对应 URL ?? null
 */
export async function listMyItems(
  actor: AuthenticatedUser,
  q: ListMyItemsQuery,
): Promise<Result<Paginated<MyItemListItemDto>, 'internal_error'>> {
  try {
    const page = normalizePageQuery(q);
    const where: Prisma.ItemWhereInput = { sellerId: actor.userId };
    if (q.status !== undefined && q.status !== 'all') {
      where.status = q.status;
    }
    if (q.keyword !== undefined && q.keyword.trim().length > 0) {
      where.name = { contains: q.keyword.trim() };
    }

    const [total, items] = await Promise.all([
      prisma.item.count({ where }),
      prisma.item.findMany({
        where,
        ...toPrismaPagination(page),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          category: true,
          condition: true,
          price: true,
          imageIds: true,
          status: true,
          createdAt: true,
          updatedAt: true,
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
          cover_image: getFirstImageUrl(item.imageIds, coverUrlMap),
          status: item.status,
          created_at: toUnixSeconds(item.createdAt),
          updated_at: toUnixSeconds(item.updatedAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to list seller items');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 我发布的商品详情 ────────────────────────────────────────────────

/**
 * 获取我发布的商品详情。
 * 与买家视角的 getItemDetailForBuyer 不同：
 *  - 不限制 status（可以看到 pending_review / off_shelf / rejected）
 *  - 仅本人为 seller 时可见，否则视同 'not_found'（避免泄露存在性）
 */
export async function getMyItemDetail(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<Result<MyItemDetailDto, 'not_found' | 'internal_error'>> {
  try {
    const item = await prisma.item.findUnique({
      where: { id: itemId },
      select: {
        id: true,
        sellerId: true,
        name: true,
        category: true,
        condition: true,
        price: true,
        description: true,
        tradeLocations: true,
        imageIds: true,
        status: true,
        offShelfReason: true,
        offShelfPreviousStatus: true,
        templateFields: true,
        customFields: true,
        reviewedByAdminId: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (item?.sellerId !== actor.userId) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        item_id: item.id,
        name: item.name,
        category: item.category,
        condition: item.condition,
        price: serializeAmount(item.price),
        description: item.description,
        images: await getImageUrls(item.imageIds),
        image_ids: item.imageIds,
        trade_locations: item.tradeLocations as ItemTradeLocation[],
        status: item.status,
        off_shelf_reason: item.offShelfReason,
        off_shelf_previous_status: item.offShelfPreviousStatus as ItemStatus | null,
        reviewed_by_admin_id: item.reviewedByAdminId,
        template_fields: item.templateFields as Record<string, unknown> | null,
        custom_fields: item.customFields as Record<string, unknown> | null,
        created_at: toUnixSeconds(item.createdAt),
        updated_at: toUnixSeconds(item.updatedAt),
      },
    };
  } catch (err) {
    logger.error({ err, itemId, userId: actor.userId }, 'Failed to get seller item detail');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 编辑 ────────────────────────────────────────────────────────────

/**
 * 编辑自己发布的商品。
 *
 * 实现：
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
  actor: AuthenticatedUser,
  itemId: ItemId,
  input: EditItemInput,
): Promise<
  Result<
    ItemStatusChangedDto,
    'invalid_params' | 'not_found' | 'forbidden' | 'conflict' | 'content_blocked' | 'internal_error'
  >
> {
  const data = normalizeEditItemInput(input);
  if (data === null) {
    return { ok: false, error: 'invalid_params' };
  }

  const fieldsToCheck: { name?: string; description?: string } = {};
  if (typeof data.name === 'string') {
    fieldsToCheck.name = data.name;
  }
  if (typeof data.description === 'string') {
    fieldsToCheck.description = data.description;
  }
  let prohibitedHitEdit: { field: 'name' | 'description'; words: readonly string[] } | null;
  try {
    prohibitedHitEdit = await detectProhibitedInItemFields(fieldsToCheck);
  } catch (err) {
    logger.error({ err, userId: actor.userId, itemId }, 'Failed to check prohibited words on edit');
    return { ok: false, error: 'internal_error' };
  }
  if (prohibitedHitEdit !== null) {
    logger.warn(
      {
        userId: actor.userId,
        itemId,
        field: prohibitedHitEdit.field,
        hitWords: prohibitedHitEdit.words,
      },
      'Prohibited words detected on edit',
    );
    return { ok: false, error: 'content_blocked' };
  }

  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }

    const item = await prisma.item.findUnique({
      where: { id: itemId },
      select: { id: true, sellerId: true, status: true },
    });

    if (item === null) {
      return { ok: false, error: 'not_found' };
    }
    if (item.sellerId !== actor.userId) {
      return { ok: false, error: 'forbidden' };
    }
    if (!canEditItemStatus(item.status)) {
      return { ok: false, error: 'conflict' };
    }

    if (item.status === 'on_sale' || item.status === 'rejected' || item.status === 'off_shelf') {
      data.status = 'pending_review';
    }

    if (data.imageIds !== undefined) {
      const imageIdsValid = await validateOwnedImageIds(actor.userId, data.imageIds as number[]);
      if (!imageIdsValid) {
        return { ok: false, error: 'invalid_params' };
      }
    }

    const updatedItem = await prisma.item.update({
      where: { id: itemId },
      data,
      select: { id: true, status: true },
    });
    await enqueueItemImageIndexTask(updatedItem.id);
    void enqueueTextEmbeddingTask(updatedItem.id);
    void enqueuePreferenceEmbeddingTask(updatedItem.id);

    return {
      ok: true,
      value: {
        item_id: updatedItem.id,
        status: updatedItem.status,
      },
    };
  } catch (err) {
    logger.error({ err, itemId, userId: actor.userId }, 'Failed to edit seller item');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 下架 / 重新上架 ─────────────────────────────────────────────────

/**
 * 卖家下架自己的商品（on_sale → off_shelf）。
 *
 * 实现：
 *  1) findUnique；不存在 → 'not_found'
 *  2) sellerId 校验 → 'forbidden'
 *  3) status !== 'on_sale' → 'conflict'
 *  4) update status = 'off_shelf'
 */
export async function offShelfMyItem(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<
  Result<ItemStatusChangedDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>
> {
  return await transitionOwnItemStatus(actor, itemId, 'on_sale', 'off_shelf', {
    rejectPendingOrders: true,
    offShelfReason: 'seller_manual',
  });
}

/**
 * 卖家重新上架自己的商品。
 *
 * 目标状态由 offShelfReason 决定：
 *  - seller_manual → on_sale（卖家主动下架可直接恢复）
 *  - admin_violation / report_accepted / system_risk / null → pending_review（需重新审核）
 */
export async function restoreMyItem(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<
  Result<ItemStatusChangedDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>
> {
  return await restoreOwnItemStatus(actor, itemId);
}

// ─── 卖家改价 ────────────────────────────────────────────────────────

export interface ChangePriceResult {
  item_id: number;
  item_price: string; // "18.50" 格式
  order_id: number | null;
  order_price: string | null; // "18.50" 格式
}

/**
 * 闲鱼式改价：商品 on_sale 无订单时只改 Item.price；
 * reserved + pending_payment 时同步改 Item.price 和 Order.priceAtOrder。
 */
export async function changeItemPrice(
  actor: AuthenticatedUser,
  itemId: ItemId,
  newPrice: string,
): Promise<
  Result<
    ChangePriceResult,
    'invalid_params' | 'not_found' | 'forbidden' | 'conflict' | 'internal_error'
  >
> {
  const priceResult = parseAmount(newPrice);
  if (!priceResult.ok) {
    return { ok: false, error: 'invalid_params' };
  }
  const newPriceCents = priceResult.value;

  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }

    const priceChangeResult = await prisma.$transaction(async (tx) => {
      const item = await tx.item.findUnique({
        where: { id: itemId },
        select: { id: true, sellerId: true, status: true },
      });
      if (item === null) return { ok: false, error: 'not_found' } as const;
      if (item.sellerId !== actor.userId) return { ok: false, error: 'forbidden' } as const;

      const editableStatuses: ItemStatus[] = ['on_sale', 'reserved'];
      if (!editableStatuses.includes(item.status)) {
        return { ok: false, error: 'conflict' } as const;
      }

      if (item.status === 'on_sale') {
        await tx.item.update({
          where: { id: itemId },
          data: { price: newPriceCents },
        });
        return {
          ok: true,
          value: { item_id: itemId, item_price: newPrice, order_id: null, order_price: null },
        } as const;
      }

      // reserved: find pending_payment order and sync
      const pendingOrder = await tx.order.findFirst({
        where: { itemId, status: 'pending_payment' },
        select: { id: true },
      });

      if (pendingOrder === null) {
        // reserved but no pending_payment order — just update item
        await tx.item.update({ where: { id: itemId }, data: { price: newPriceCents } });
        return {
          ok: true,
          value: { item_id: itemId, item_price: newPrice, order_id: null, order_price: null },
        } as const;
      }

      await Promise.all([
        tx.item.update({ where: { id: itemId }, data: { price: newPriceCents } }),
        tx.order.update({
          where: { id: pendingOrder.id },
          data: { priceAtOrder: newPriceCents },
        }),
      ]);

      return {
        ok: true,
        value: {
          item_id: itemId,
          item_price: newPrice,
          order_id: pendingOrder.id,
          order_price: newPrice,
        },
      } as const;
    });

    if (priceChangeResult.ok && priceChangeResult.value.order_id !== null) {
      // 卖家改了「待付款」订单的价格 → 给买家发系统消息,提示按新价付款
      void sendOrderEvent(priceChangeResult.value.order_id, actor.userId, 'order_price_changed');
    }
    return priceChangeResult;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, itemId, userId: actor.userId }, 'Failed to change item price');
    return { ok: false, error: 'internal_error' };
  }
}

type NormalizedPublishItemInput = Omit<
  PublishItemInput,
  'condition' | 'image_ids' | 'trade_locations' | 'template_fields' | 'custom_fields'
> & {
  condition: ItemCondition;
  imageIds: number[];
  tradeLocations: ItemTradeLocation[];
  template_fields?: Record<string, unknown> | undefined;
  custom_fields?: Record<string, unknown> | undefined;
};

function normalizePublishItemInput(input: PublishItemInput): NormalizedPublishItemInput | null {
  const normalizedInput = {
    name: input.name.trim(),
    category: input.category.trim(),
    condition: input.condition,
    price: input.price,
    description: input.description.trim(),
    imageIds: input.image_ids,
    tradeLocations: input.trade_locations,
    template_fields: input.template_fields ?? undefined,
    custom_fields: input.custom_fields ?? undefined,
  };

  const priceResult = parseAmount(normalizedInput.price);
  if (!priceResult.ok) {
    return null;
  }

  if (
    normalizedInput.name.length === 0 ||
    normalizedInput.category.length === 0 ||
    normalizedInput.description.length === 0 ||
    normalizedInput.imageIds.length < 1 ||
    normalizedInput.imageIds.length > 9 ||
    normalizedInput.imageIds.some((imageId) => !Number.isSafeInteger(imageId) || imageId <= 0) ||
    normalizedInput.tradeLocations.length === 0 ||
    !normalizedInput.tradeLocations.every(isValidTradeLocation)
  ) {
    return null;
  }

  return normalizedInput;
}

function normalizeEditItemInput(input: EditItemInput): Prisma.ItemUpdateInput | null {
  const data: Prisma.ItemUpdateInput = {};

  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length === 0) {
      return null;
    }
    data.name = name;
  }

  if (input.category !== undefined) {
    const category = input.category.trim();
    if (category.length === 0) {
      return null;
    }
    data.category = category;
  }

  if (input.condition !== undefined) {
    data.condition = input.condition;
  }

  if (input.price !== undefined) {
    const priceResult = parseAmount(input.price);
    if (!priceResult.ok) {
      return null;
    }
    data.price = priceResult.value;
  }

  if (input.description !== undefined) {
    const description = input.description.trim();
    if (description.length === 0) {
      return null;
    }
    data.description = description;
  }

  if (input.image_ids !== undefined) {
    const imageIds = input.image_ids;
    if (
      imageIds.length < 1 ||
      imageIds.length > 9 ||
      imageIds.some((imageId) => !Number.isSafeInteger(imageId) || imageId <= 0)
    ) {
      return null;
    }
    data.imageIds = imageIds;
  }

  if (input.trade_locations !== undefined) {
    const tradeLocations = input.trade_locations;
    if (tradeLocations.length === 0 || !tradeLocations.every(isValidTradeLocation)) {
      return null;
    }
    data.tradeLocations = tradeLocations;
  }

  if (input.template_fields !== undefined && input.template_fields !== null) {
    data.templateFields = input.template_fields as Prisma.InputJsonValue;
  }

  if (input.custom_fields !== undefined && input.custom_fields !== null) {
    data.customFields = input.custom_fields as Prisma.InputJsonValue;
  }

  return data;
}

async function detectProhibitedInItemFields(fields: {
  name?: string;
  description?: string;
}): Promise<{ field: 'name' | 'description'; words: readonly string[] } | null> {
  if (fields.name !== undefined) {
    const hits = await findProhibitedWords(fields.name);
    if (hits.length > 0) {
      return { field: 'name', words: hits };
    }
  }
  if (fields.description !== undefined) {
    const hits = await findProhibitedWords(fields.description);
    if (hits.length > 0) {
      return { field: 'description', words: hits };
    }
  }
  return null;
}

function isValidTradeLocation(location: string): boolean {
  return (
    location === 'east_campus' ||
    location === 'west_campus' ||
    location === 'online' ||
    location === 'peili' ||
    location === 'yantai' ||
    location === 'sanya' ||
    location === 'other'
  );
}

function canEditItemStatus(status: MyItemStatusFilter): boolean {
  return (
    status === 'pending_review' ||
    status === 'on_sale' ||
    status === 'off_shelf' ||
    status === 'rejected'
  );
}

function getFirstImageUrl(
  imageIds: readonly number[],
  imageUrlMap: Map<number, string>,
): string | null {
  const firstImageId = imageIds[0];
  return firstImageId === undefined ? null : (imageUrlMap.get(firstImageId) ?? null);
}

async function transitionOwnItemStatus(
  actor: AuthenticatedUser,
  itemId: ItemId,
  fromStatus: ItemStatus,
  toStatus: ItemStatus,
  options: { rejectPendingOrders?: boolean; offShelfReason?: string } = {},
): Promise<
  Result<ItemStatusChangedDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>
> {
  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }

    return await prisma.$transaction(
      async (tx) => {
        const item = await tx.item.findUnique({
          where: { id: itemId },
          select: { id: true, sellerId: true, status: true, offShelfReason: true },
        });

        if (item === null) {
          return { ok: false, error: 'not_found' } as const;
        }
        if (item.sellerId !== actor.userId) {
          return { ok: false, error: 'forbidden' } as const;
        }
        if (item.status !== fromStatus) {
          return { ok: false, error: 'conflict' } as const;
        }
        if (options.rejectPendingOrders === true) {
          const pendingOrderCount = await tx.order.count({
            where: {
              itemId,
              status: { in: ['pending_payment', 'escrowed', 'shipped', 'disputed'] },
            },
          });
          if (pendingOrderCount > 0) {
            return { ok: false, error: 'conflict' } as const;
          }
        }

        const updateData: Prisma.ItemUpdateInput = { status: toStatus };
        if (options.offShelfReason !== undefined) {
          updateData.offShelfReason = options.offShelfReason;
          updateData.offShelfPreviousStatus = item.status;
        }

        const updatedItem = await tx.item.update({
          where: { id: itemId },
          data: updateData,
          select: { id: true, status: true },
        });

        return {
          ok: true,
          value: {
            item_id: updatedItem.id,
            status: updatedItem.status,
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, itemId, userId: actor.userId }, 'Failed to transition seller item status');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 卖家恢复商品。根据 offShelfReason/offShelfPreviousStatus 决定目标状态：
 *  - offShelfPreviousStatus === 'sold' → 'sold'（已售商品恢复后仍为已售）
 *  - seller_manual → on_sale（卖家主动下架，可直接恢复在售）
 *  - 其他原因 / null → pending_review（需重新审核）
 */
async function restoreOwnItemStatus(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<
  Result<ItemStatusChangedDto, 'not_found' | 'forbidden' | 'conflict' | 'internal_error'>
> {
  try {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }

    return await prisma.$transaction(
      async (tx) => {
        const item = await tx.item.findUnique({
          where: { id: itemId },
          select: {
            id: true,
            sellerId: true,
            status: true,
            offShelfReason: true,
            offShelfPreviousStatus: true,
          },
        });

        if (item === null) {
          return { ok: false, error: 'not_found' } as const;
        }
        if (item.sellerId !== actor.userId) {
          return { ok: false, error: 'forbidden' } as const;
        }
        if (item.status !== 'off_shelf') {
          return { ok: false, error: 'conflict' } as const;
        }

        // 原状态为 sold 的商品恢复后仍然为 sold
        let targetStatus: ItemStatus;
        if (item.offShelfPreviousStatus === 'sold') {
          targetStatus = 'sold';
        } else if (item.offShelfReason === 'seller_manual') {
          targetStatus = 'on_sale';
        } else {
          targetStatus = 'pending_review';
        }

        const updatedItem = await tx.item.update({
          where: { id: itemId },
          data: { status: targetStatus, offShelfReason: null },
          select: { id: true, status: true },
        });

        return {
          ok: true,
          value: {
            item_id: updatedItem.id,
            status: updatedItem.status,
          },
        } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') {
      return { ok: false, error: 'conflict' };
    }
    logger.error({ err, itemId, userId: actor.userId }, 'Failed to restore seller item');
    return { ok: false, error: 'internal_error' };
  }
}
