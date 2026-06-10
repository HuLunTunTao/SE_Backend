import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { getHotCategories, getOverviewStats, getTrends } from '../services/statistics.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';

const trendMetricSchema = t.Union([
  t.Literal('new_users'),
  t.Literal('new_items'),
  t.Literal('completed_orders'),
  t.Literal('gmv'),
]);

const trendGranularitySchema = t.Union([t.Literal('day'), t.Literal('week'), t.Literal('month')]);

export const adminStatisticsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/statistics/overview',
    async ({ authenticatedAdmin, query }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await getOverviewStats({ startTs: query.start_date, endTs: query.end_date });
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info(
        { adminId: authenticatedAdmin.adminId, startTs: query.start_date, endTs: query.end_date },
        'Admin statistics overview endpoint hit',
      );
      return respond(result);
    },
    {
      query: t.Object({
        start_date: t.Numeric({ minimum: 0 }),
        end_date: t.Numeric({ minimum: 0 }),
      }),
    },
  )
  .get(
    '/statistics/trends',
    async ({ authenticatedAdmin, query }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await getTrends({
        metric: query.metric,
        granularity: query.granularity,
        startTs: query.start_date,
        endTs: query.end_date,
      });
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info(
        {
          adminId: authenticatedAdmin.adminId,
          metric: query.metric,
          granularity: query.granularity,
          startTs: query.start_date,
          endTs: query.end_date,
        },
        'Admin statistics trends endpoint hit',
      );
      return respond(result);
    },
    {
      query: t.Object({
        metric: trendMetricSchema,
        granularity: trendGranularitySchema,
        start_date: t.Numeric({ minimum: 0 }),
        end_date: t.Numeric({ minimum: 0 }),
      }),
    },
  )
  .get(
    '/statistics/categories',
    async ({ authenticatedAdmin, query }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const limit = query.limit ?? 10;
      const result = await getHotCategories({
        startTs: query.start_date,
        endTs: query.end_date,
        limit,
      });
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info(
        {
          adminId: authenticatedAdmin.adminId,
          startTs: query.start_date,
          endTs: query.end_date,
          limit,
        },
        'Admin statistics categories endpoint hit',
      );
      return respond(result);
    },
    {
      query: t.Object({
        start_date: t.Numeric({ minimum: 0 }),
        end_date: t.Numeric({ minimum: 0 }),
        limit: t.Optional(t.Numeric({ minimum: 1 })),
      }),
    },
  );
