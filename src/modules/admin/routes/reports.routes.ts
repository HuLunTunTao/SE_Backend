import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { getReportDetail, handleReport, listReports } from '../services/report-management.service';
import { buildEmptyApiResponse, buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ReportId } from '../../../utils/ids';

const reportStatusSchema = t.Union([
  t.Literal('pending'),
  t.Literal('accepted'),
  t.Literal('rejected'),
  t.Literal('all'),
]);

export const adminReportsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/reports',
    async ({ query }) => {
      const result = await listReports({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
      });
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info('Admin list reports endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(reportStatusSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/reports/:report_id',
    async ({ params }) => {
      const reportId = params.report_id as ReportId;
      const result = await getReportDetail(reportId);
      if (!result.ok) return respond(result);
      logger.info({ reportId }, 'Admin get report detail endpoint hit');
      return respond(result);
    },
    { params: t.Object({ report_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/reports/:report_id/handle',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const reportId = params.report_id as ReportId;
      const result = await handleReport(authenticatedAdmin, reportId, body);
      if (!result.ok) return respond(result);
      logger.info({ reportId, action: body.action }, 'Admin handle report endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({ report_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        action: t.Enum({ accept: 'accept', reject: 'reject' }),
        note: t.Optional(t.String({ maxLength: 500 })),
      }),
    },
  );
