import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { hideReview, listReviews, restoreReview } from '../services/review-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ReviewId } from '../../../utils/ids';

export const adminReviewsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/reviews',
    async ({ query }) => {
      const result = await listReviews({
        ...toPageQuery(query),
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.keyword !== undefined ? { keyword: query.keyword } : {}),
      });
      if (!result.ok) return respond(result);
      logger.info('Admin list reviews endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(t.Union([t.Literal('normal'), t.Literal('hidden')])),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .post(
    '/reviews/:review_id/hide',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const reviewId = params.review_id as ReviewId;
      const result = await hideReview(authenticatedAdmin, reviewId, body);
      if (!result.ok) return respond(result);
      logger.info({ reviewId }, 'Admin hide review endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ review_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ reason: t.Optional(t.String()) }),
    },
  )
  .post(
    '/reviews/:review_id/restore',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const reviewId = params.review_id as ReviewId;
      const result = await restoreReview(authenticatedAdmin, reviewId);
      if (!result.ok) return respond(result);
      logger.info({ reviewId }, 'Admin restore review endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ review_id: t.Numeric({ minimum: 1 }) }),
    },
  );
