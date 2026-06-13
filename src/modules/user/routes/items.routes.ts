import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import {
  publishItem,
  listMyItems,
  getMyItemDetail,
  editItem,
  offShelfMyItem,
  restoreMyItem,
  changeItemPrice,
} from '../services/item-management.service';
import { submitItemReport, listMyReports } from '../services/item-report.service';
import { generateAiSuggestion } from '../services/ai-suggest.service';
import { searchItemsByImage } from '../services/image-search.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ItemId } from '../../../utils/ids';
import { itemConditionSchema } from '../schemas';
import { requireAltchaProof } from '../../altcha/altcha.plugin';

const myItemStatusSchema = t.Union([
  t.Literal('pending_review'),
  t.Literal('on_sale'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
  t.Literal('rejected'),
  t.Literal('all'),
]);

const tradeLocationSchema = t.Union([
  t.Literal('east_campus'),
  t.Literal('west_campus'),
  t.Literal('online'),
  t.Literal('peili'),
  t.Literal('yantai'),
  t.Literal('sanya'),
  t.Literal('other'),
]);

const publishItemBodySchema = t.Object({
  name: t.String({ minLength: 1, maxLength: 80 }),
  category: t.String({ minLength: 1, maxLength: 32 }),
  condition: itemConditionSchema,
  price: t.String({ minLength: 1, maxLength: 10 }),
  description: t.String({ minLength: 1, maxLength: 2000 }),
  image_ids: t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 9 }),
  trade_locations: t.Array(tradeLocationSchema, { minItems: 1 }),
});

const editItemBodySchema = t.Object({
  name: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
  category: t.Optional(t.String({ minLength: 1, maxLength: 32 })),
  condition: t.Optional(itemConditionSchema),
  price: t.Optional(t.String({ minLength: 1, maxLength: 10 })),
  description: t.Optional(t.String({ minLength: 1, maxLength: 2000 })),
  image_ids: t.Optional(t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 9 })),
  trade_locations: t.Optional(t.Array(tradeLocationSchema, { minItems: 1 })),
});

const imageSearchBodySchema = t.Object({
  image_id: t.Number({ minimum: 1 }),
  proof_token: t.String({ minLength: 1, maxLength: 256 }),
  top_k: t.Optional(t.Number({ minimum: 1, maximum: 50 })),
});

export const userItemsRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .post(
    '/items/image-search',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await searchItemsByImage(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        if (result.error === 'not_found') return status(404, buildErrorResponse('not_found'));
        if (result.error === 'conflict') return status(409, buildErrorResponse('conflict'));
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ userId: authenticatedUser.userId }, 'User image search endpoint hit');
      return respond(result);
    },
    {
      beforeHandle: requireAltchaProof('image_search'),
      body: imageSearchBodySchema,
    },
  )
  .post(
    '/items/publish',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await publishItem(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ userId: authenticatedUser.userId }, 'User publish item endpoint hit');
      return respond(result, '已提交审核');
    },
    { body: publishItemBodySchema },
  )
  .get(
    '/my/items',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listMyItems(authenticatedUser, {
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info({ userId: authenticatedUser.userId }, 'User list my items endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(myItemStatusSchema),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/my/items/:item_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await getMyItemDetail(authenticatedUser, itemId);
      if (!result.ok) return respond(result);
      logger.info({ itemId }, 'User get my item detail endpoint hit');
      return respond(result);
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/items/:item_id/edit',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await editItem(authenticatedUser, itemId, body);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ itemId }, 'User edit item endpoint hit');
      return respond(result);
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }), body: editItemBodySchema },
  )
  .post(
    '/items/:item_id/off_shelf',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await offShelfMyItem(authenticatedUser, itemId);
      if (!result.ok) {
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ itemId }, 'User off shelf own item endpoint hit');
      return respond(result, '商品已下架');
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/items/:item_id/restore',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await restoreMyItem(authenticatedUser, itemId);
      if (!result.ok) {
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ itemId }, 'User restore own item endpoint hit');
      return respond(result, '已重新提交审核');
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/items/:item_id/report',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await submitItemReport(authenticatedUser, itemId, body);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info(
        { userId: authenticatedUser.userId, itemId, reportId: result.value.report_id },
        'User submit item report endpoint hit',
      );
      return respond(result, '举报已提交');
    },
    {
      params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        reason: t.String({ minLength: 1, maxLength: 500 }),
        report_type: t.Optional(
          t.Union([
            t.Literal('fraud'),
            t.Literal('prohibited'),
            t.Literal('counterfeit'),
            t.Literal('inappropriate'),
            t.Literal('other'),
          ]),
        ),
        evidence_image_ids: t.Optional(t.Array(t.Number({ minimum: 1 }))),
      }),
    },
  )
  .post(
    '/items/:item_id/price',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await changeItemPrice(authenticatedUser, itemId, body.price);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ itemId, newPrice: body.price }, 'User change item price endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ price: t.String({ minLength: 1, maxLength: 10 }) }),
    },
  )
  .post(
    '/items/ai-suggest',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await generateAiSuggestion(body);
      logger.info({ userId: authenticatedUser.userId }, 'AI suggest endpoint hit');
      return respond({ ok: true, value: result });
    },
    {
      body: t.Object({
        category: t.Optional(t.String()),
        name: t.Optional(t.String()),
        condition: t.Optional(t.String()),
        price: t.Optional(t.String()),
        description: t.Optional(t.String()),
        image_ids: t.Optional(t.Array(t.Integer({ minimum: 1 }))),
      }),
    },
  )
  .get(
    '/my/reports',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listMyReports(authenticatedUser, toPageQuery(query));
      if (!result.ok) return respond(result);
      logger.info({ userId: authenticatedUser.userId }, 'User list my reports endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  );
