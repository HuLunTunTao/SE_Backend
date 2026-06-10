import { Elysia, status, t } from 'elysia';

import { listOperationLogs } from '../services/operation-log.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';

const operationActionSchema = t.Union([
  t.Literal('user_ban'),
  t.Literal('user_unban'),
  t.Literal('item_review'),
  t.Literal('item_off_shelf'),
  t.Literal('item_restore'),
  t.Literal('order_close'),
  t.Literal('admin_register'),
  t.Literal('admin_delete'),
  t.Literal('admin_password_change'),
  t.Literal('report_handle'),
  t.Literal('appeal_handle'),
]);

const operationTargetTypeSchema = t.Union([
  t.Literal('admin'),
  t.Literal('user'),
  t.Literal('item'),
  t.Literal('order'),
  t.Literal('report'),
  t.Literal('appeal'),
  t.Literal('all'),
]);

export const adminOperationLogsRoutes = new Elysia().get(
  '/operation_logs',
  async ({ query }) => {
    const result = await listOperationLogs({
      ...toPageQuery(query),
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(query.target_type === undefined ? {} : { targetType: query.target_type }),
    });
    if (!result.ok) return status(500, buildErrorResponse('internal_error'));
    logger.info('Admin list operation logs endpoint hit');
    return respond(result);
  },
  {
    query: t.Object({
      action: t.Optional(operationActionSchema),
      target_type: t.Optional(operationTargetTypeSchema),
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
      page_size: t.Optional(t.Number()),
    }),
  },
);
