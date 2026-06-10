import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { getAppealDetail, handleAppeal, listAppeals } from '../services/appeal-management.service';
import { buildEmptyApiResponse, buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { AppealId } from '../../../utils/ids';

const appealStatusSchema = t.Union([
  t.Literal('pending'),
  t.Literal('approved'),
  t.Literal('rejected'),
  t.Literal('all'),
]);

export const adminAppealsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/appeals',
    async ({ query }) => {
      const result = await listAppeals({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
      });
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info('Admin list appeals endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(appealStatusSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/appeals/:appeal_id',
    async ({ params }) => {
      const appealId = params.appeal_id as AppealId;
      const result = await getAppealDetail(appealId);
      if (!result.ok) return respond(result);
      logger.info({ appealId }, 'Admin get appeal detail endpoint hit');
      return respond(result);
    },
    { params: t.Object({ appeal_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/appeals/:appeal_id/handle',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const appealId = params.appeal_id as AppealId;
      const result = await handleAppeal(authenticatedAdmin, appealId, {
        action: body.action,
        ...(body.admin_note === undefined ? {} : { adminNote: body.admin_note }),
      });
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        return respond(result);
      }
      logger.info({ appealId, action: body.action }, 'Admin handle appeal endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({ appeal_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        action: t.Enum({ approve: 'approve', reject: 'reject' }),
        admin_note: t.Optional(t.String({ maxLength: 500 })),
      }),
    },
  );
