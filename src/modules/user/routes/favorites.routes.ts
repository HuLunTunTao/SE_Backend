import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { buildErrorResponse } from '../../../utils/api-response';
import type { ItemId } from '../../../utils/ids';
import { logger } from '../../../utils/logger';
import { toPageQuery } from '../../../utils/page-query';
import { respond } from '../../../utils/respond';
import {
  batchRemoveFavorites,
  favoriteItem,
  getFavoriteStatus,
  listFavorites,
  unfavoriteItem,
} from '../services/item-favorite.service';

const favoriteStatusSchema = t.Union([
  t.Literal('all'),
  t.Literal('on_sale'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
]);

export const userFavoritesRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .get(
    '/items/:item_id/favorite',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
      return respond(await getFavoriteStatus(authenticatedUser, params.item_id as ItemId));
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/items/:item_id/favorite',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
      const result = await favoriteItem(authenticatedUser, params.item_id as ItemId);
      if (!result.ok && result.error === 'invalid_params')
        return status(400, buildErrorResponse('invalid_params'));
      if (!result.ok && result.error === 'forbidden')
        return status(403, buildErrorResponse('forbidden'));
      return respond(result, '已收藏');
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/items/:item_id/unfavorite',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
      const result = await unfavoriteItem(authenticatedUser, params.item_id as ItemId);
      if (!result.ok && result.error === 'forbidden')
        return status(403, buildErrorResponse('forbidden'));
      return respond(result, '已取消收藏');
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get(
    '/favorites',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
      const result = await listFavorites(authenticatedUser, {
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
      });
      logger.info({ userId: authenticatedUser.userId }, 'User list favorites endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(favoriteStatusSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .post(
    '/favorites/batch-remove',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
      const result = await batchRemoveFavorites(authenticatedUser, body.item_ids as ItemId[]);
      if (!result.ok && result.error === 'invalid_params')
        return status(400, buildErrorResponse('invalid_params'));
      if (!result.ok && result.error === 'forbidden')
        return status(403, buildErrorResponse('forbidden'));
      return respond(result, '已移除收藏');
    },
    {
      body: t.Object({
        item_ids: t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 100 }),
      }),
    },
  );
