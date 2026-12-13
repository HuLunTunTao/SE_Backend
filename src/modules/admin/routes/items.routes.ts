import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  getItemDetailForAdmin,
  listItemsForAdmin,
  offShelfItem,
  restoreItem,
  reviewItem,
} from '../services/item-moderation.service';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
} from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ItemId } from '../../../utils/ids';
import { enqueueEmbeddingTask } from '../../ai/services/item-text-embedding.service';
import { enqueuePreferenceEmbeddingTask } from '../../ai/services/item-preference-embedding.service';
import { enqueueItemImageIndexTask } from '../../user/services/image-search.service';
import { prisma } from '../../../database/db-client';

const itemStatusSchema = t.Union([
  t.Literal('on_sale'),
  t.Literal('reserved'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
  t.Literal('pending_review'),
  t.Literal('rejected'),
  t.Literal('all'),
]);

export const adminItemsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/items',
    async ({ query }) => {
      const result = await listItemsForAdmin({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.category === undefined ? {} : { category: query.category }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) return respond(result);
      logger.info('Admin list items endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(itemStatusSchema),
        category: t.Optional(t.String()),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items/:item_id',
    async ({ params }) => {
      const itemId = params.item_id as ItemId;
      const result = await getItemDetailForAdmin(itemId);
      if (!result.ok) return respond(result);
      logger.info({ itemId }, 'Admin get item details endpoint hit');
      return respond(result);
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/items/:item_id/review',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await reviewItem(authenticatedAdmin, itemId, body);
      if (!result.ok) return respond(result);
      logger.info({ itemId, action: body.action }, 'Admin review item endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        action: t.Enum({ approve: 'approve', reject: 'reject' }),
        reason: t.Optional(t.String()),
      }),
    },
  )
  .post(
    '/items/:item_id/off_shelf',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await offShelfItem(authenticatedAdmin, itemId, body);
      if (!result.ok) return respond(result);
      logger.info({ itemId }, 'Admin take item off shelf endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ reason: t.Optional(t.String()) }),
    },
  )
  .post(
    '/items/:item_id/restore',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await restoreItem(authenticatedAdmin, itemId);
      if (!result.ok) return respond(result);
      logger.info({ itemId }, 'Admin restore item endpoint hit');
      return buildEmptyApiResponse();
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  // ── 重新生成文本向量 ──
  .post(
    '/items/:item_id/reindex-text',
    ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      void enqueueEmbeddingTask(itemId);
      logger.info({ itemId }, 'Admin reindex text embedding triggered');
      return buildApiResponse({ reindexed: true, item_id: itemId, type: 'text' });
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  // ── 重新生成图像向量 ──
  .post(
    '/items/:item_id/reindex-image',
    ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      void enqueueItemImageIndexTask(itemId);
      logger.info({ itemId }, 'Admin reindex image embedding triggered');
      return buildApiResponse({ reindexed: true, item_id: itemId, type: 'image' });
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  // ── 一键生成全部文字向量 ──
  .post(
    '/items/reindex-all-text',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const statusFilter = (body as Record<string, unknown>)['status'] as string | undefined;
      const where: Record<string, unknown> =
        statusFilter && statusFilter !== 'all' ? { status: statusFilter } : {};

      const items = await prisma.item.findMany({
        where,
        select: { id: true },
      });

      let enqueued = 0;
      for (const item of items) {
        void enqueueEmbeddingTask(item.id);
        enqueued += 1;
      }

      logger.info({ enqueued, statusFilter }, 'Admin bulk reindex text triggered');
      return buildApiResponse({ enqueued, total: items.length });
    },
    {
      body: t.Object({
        status: t.Optional(t.String()),
      }),
    },
  )
  // ── 补全缺失向量 ──
  .post('/items/backfill-missing-embeddings', async ({ authenticatedAdmin }) => {
    if (authenticatedAdmin === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }

    // 查找没有任何 ItemTextEmbeddingTask 记录的 on_sale 商品
    const rows = await prisma.$queryRawUnsafe<{ id: number }[]>(
      `SELECT i.id FROM "Item" i
       WHERE i."status" = 'on_sale'
       AND NOT EXISTS (
         SELECT 1 FROM "ItemTextEmbeddingTask" t WHERE t."itemId" = i.id
       )
       LIMIT 500`,
    );

    let enqueued = 0;
    for (const row of rows) {
      void enqueueEmbeddingTask(row.id);
      enqueued += 1;
    }

    logger.info(
      { enqueued, total: rows.length },
      'Admin backfill missing text embeddings triggered',
    );
    return buildApiResponse({ enqueued, total: rows.length });
  })
  // ── 重新生成偏好向量（单个商品）──
  .post(
    '/items/:item_id/reindex-preference',
    ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      void enqueuePreferenceEmbeddingTask(itemId);
      logger.info({ itemId }, 'Admin reindex preference embedding triggered');
      return buildApiResponse({ reindexed: true, item_id: itemId, type: 'preference' });
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  // ── 一键重新生成商品偏好向量 ──
  .post(
    '/items/reindex-all-preference',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const statusFilter = (body as Record<string, unknown>)['status'] as string | undefined;
      const where: Record<string, unknown> =
        statusFilter && statusFilter !== 'all' ? { status: statusFilter } : {};

      const items = await prisma.item.findMany({
        where,
        select: { id: true },
      });

      let enqueued = 0;
      for (const item of items) {
        void enqueuePreferenceEmbeddingTask(item.id);
        enqueued += 1;
      }

      logger.info({ enqueued, statusFilter }, 'Admin bulk reindex preference triggered');
      return buildApiResponse({ enqueued, total: items.length });
    },
    {
      body: t.Object({
        status: t.Optional(t.String()),
      }),
    },
  )
  // ── 一键重补齐缺失商品偏好向量 ──
  .post('/items/backfill-missing-preference-embeddings', async ({ authenticatedAdmin }) => {
    if (authenticatedAdmin === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }

    const rows = await prisma.$queryRawUnsafe<{ id: number }[]>(
      `SELECT i.id FROM "Item" i
       WHERE i."status" = 'on_sale'
       AND NOT EXISTS (
         SELECT 1 FROM "ItemPreferenceEmbeddingTask" t WHERE t."itemId" = i.id
       )
       LIMIT 500`,
    );

    let enqueued = 0;
    for (const row of rows) {
      void enqueuePreferenceEmbeddingTask(row.id);
      enqueued += 1;
    }

    logger.info(
      { enqueued, total: rows.length },
      'Admin backfill missing preference embeddings triggered',
    );
    return buildApiResponse({ enqueued, total: rows.length });
  })
  // ── 一键重新生成商品图片向量 ──
  .post(
    '/items/reindex-all-image',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const statusFilter = (body as Record<string, unknown>)['status'] as string | undefined;
      const where: Record<string, unknown> =
        statusFilter && statusFilter !== 'all' ? { status: statusFilter } : {};

      const items = await prisma.item.findMany({
        where,
        select: { id: true },
      });

      let enqueued = 0;
      for (const item of items) {
        void enqueueItemImageIndexTask(item.id);
        enqueued += 1;
      }

      logger.info({ enqueued, statusFilter }, 'Admin bulk reindex image triggered');
      return buildApiResponse({ enqueued, total: items.length });
    },
    {
      body: t.Object({
        status: t.Optional(t.String()),
      }),
    },
  )
  // ── 一键重补齐缺失商品图片向量 ──
  .post('/items/backfill-missing-image-embeddings', async ({ authenticatedAdmin }) => {
    if (authenticatedAdmin === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }

    const rows = await prisma.$queryRawUnsafe<{ id: number }[]>(
      `SELECT i.id FROM "Item" i
       WHERE i."status" = 'on_sale'
       AND EXISTS (
         SELECT 1 FROM unnest(i."imageIds") AS img_id
         WHERE img_id IS NOT NULL
       )
       AND NOT EXISTS (
         SELECT 1 FROM "ImageSearchTask" t
         WHERE t."itemId" = i.id AND t."taskType" = 'index_item'
       )
       LIMIT 500`,
    );

    let enqueued = 0;
    for (const row of rows) {
      void enqueueItemImageIndexTask(row.id);
      enqueued += 1;
    }

    logger.info(
      { enqueued, total: rows.length },
      'Admin backfill missing image embeddings triggered',
    );
    return buildApiResponse({ enqueued, total: rows.length });
  });
