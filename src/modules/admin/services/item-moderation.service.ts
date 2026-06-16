import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { ItemId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { ItemListItemDto, ItemDetailDto, ItemStatus } from '../dto';
import { prisma } from '../../../database/db-client';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { Prisma } from '../../../database/schema/client';
import { writeLog } from './operation-log.service';
import { enqueueEmbeddingTask } from '../../ai/services/item-text-embedding.service';
import { enqueuePreferenceEmbeddingTask } from '../../ai/services/item-preference-embedding.service';
import { getImageUrls } from '../../user/services/image.service';
import { serializeAmount } from '../../../utils/amount';
import {
  findOrCreateConversation,
  sendSystemMessage,
} from '../../user/services/chat/system-message.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// ─── 列表 / 详情 ──────────────────────────────────────────────────────

export interface ListItemsQuery extends PageQuery {
  status?: ItemStatus | 'all';
  category?: string;
  keyword?: string;
}

export async function listItemsForAdmin(
  q: ListItemsQuery,
): Promise<Result<Paginated<ItemListItemDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);
  const where: Prisma.ItemWhereInput = {};
  if (q.status !== undefined && q.status !== 'all') {
    where.status = q.status;
  }
  if (q.category !== undefined) {
    where.category = q.category;
  }
  if (q.keyword !== undefined) {
    where.name = { contains: q.keyword };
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
        status: true,
        price: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    ok: true,
    value: {
      list: items.map((item) => ({
        item_id: item.id,
        name: item.name,
        category: item.category,
        status: item.status,
        price: serializeAmount(item.price),
        created_at: Math.floor(item.createdAt.getTime() / 1000),
      })),
      pagination: buildPagination(page, total),
    },
  };
}

export async function getItemDetailForAdmin(
  itemId: ItemId,
): Promise<Result<ItemDetailDto, 'not_found' | 'internal_error'>> {
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      sellerId: true,
      name: true,
      category: true,
      description: true,
      imageIds: true,
      condition: true,
      status: true,
      price: true,
      reviewedByAdminId: true,
      createdAt: true,
    },
  });

  if (item === null) {
    return { ok: false, error: 'not_found' };
  }

  return {
    ok: true,
    value: {
      item_id: item.id,
      seller_id: item.sellerId,
      name: item.name,
      category: item.category,
      description: item.description,
      images: await getImageUrls(item.imageIds),
      condition: item.condition,
      status: item.status,
      price: serializeAmount(item.price),
      reviewed_by_admin_id: item.reviewedByAdminId,
      created_at: Math.floor(item.createdAt.getTime() / 1000),
    },
  };
}

// ─── 审核 ─────────────────────────────────────────────────────────────

export interface ReviewItemInput {
  action: 'approve' | 'reject';
  reason?: string;
}

export async function reviewItem(
  actor: AuthenticatedAdmin,
  itemId: ItemId,
  input: ReviewItemInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: { id: true, status: true, sellerId: true },
  });
  if (item === null) {
    return { ok: false, error: 'not_found' };
  }
  if (item.status !== 'pending_review') {
    return { ok: false, error: 'conflict' };
  }

  await prisma.item.update({
    where: { id: itemId },
    data: {
      status: input.action === 'approve' ? 'on_sale' : 'rejected',
      reviewedByAdminId: actor.adminId,
    },
  });
  await writeLog({
    adminId: actor.adminId,
    action: 'item_review',
    targetType: 'item',
    targetId: itemId,
    meta: {
      action: input.action,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    },
  });

  void sendItemEvent(
    actor.adminId,
    item.sellerId,
    itemId,
    input.action === 'approve' ? 'item_approved' : 'item_rejected',
  );

  if (input.action === 'approve') {
    void enqueueEmbeddingTask(itemId);
    void enqueuePreferenceEmbeddingTask(itemId);
  }

  return { ok: true, value: undefined };
}

async function sendItemEvent(
  adminId: number,
  sellerId: number,
  itemId: number,
  event: 'item_approved' | 'item_rejected' | 'item_off_shelf',
): Promise<void> {
  try {
    const convId = await findOrCreateConversation(adminId, sellerId, itemId);
    if (convId === null) return;
    void sendSystemMessage({ conversationId: convId, senderId: adminId, systemEvent: event });
  } catch {
    // silently ignore
  }
}

// ─── 下架 / 恢复 ──────────────────────────────────────────────────────

export interface OffShelfItemInput {
  reason?: string;
}

export async function offShelfItem(
  actor: AuthenticatedAdmin,
  itemId: ItemId,
  input: OffShelfItemInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: { id: true, status: true, sellerId: true },
  });
  if (item === null) {
    return { ok: false, error: 'not_found' };
  }
  if (item.status !== 'on_sale' && item.status !== 'trading') {
    return { ok: false, error: 'conflict' };
  }

  await prisma.item.update({
    where: { id: itemId },
    data: {
      status: 'off_shelf',
      offShelfReason: 'admin_violation',
      offShelfPreviousStatus: item.status,
    },
  });
  await writeLog({
    adminId: actor.adminId,
    action: 'item_off_shelf',
    targetType: 'item',
    targetId: itemId,
    ...(input.reason === undefined ? {} : { meta: { reason: input.reason } }),
  });

  void sendItemEvent(actor.adminId, item.sellerId, itemId, 'item_off_shelf');

  return { ok: true, value: undefined };
}

export async function restoreItem(
  actor: AuthenticatedAdmin,
  itemId: ItemId,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  const item = await prisma.item.findUnique({
    where: { id: itemId },
    select: { id: true, status: true, offShelfPreviousStatus: true },
  });
  if (item === null) {
    return { ok: false, error: 'not_found' };
  }
  if (item.status !== 'off_shelf') {
    return { ok: false, error: 'conflict' };
  }

  // 原状态为 sold 的商品恢复后仍然为 sold
  const targetStatus = item.offShelfPreviousStatus === 'sold' ? 'sold' : 'on_sale';

  await prisma.item.update({
    where: { id: itemId },
    data: { status: targetStatus },
  });
  await writeLog({
    adminId: actor.adminId,
    action: 'item_restore',
    targetType: 'item',
    targetId: itemId,
  });

  return { ok: true, value: undefined };
}
