import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { listOperationLogs, writeLog } from '../services/operation-log.service';
import { buildApiResponse, buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import { prisma } from '../../../database/db-client';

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
  t.Literal('order_mark_disputed'),
  t.Literal('order_resolve_dispute'),
  t.Literal('wallet_adjust'),
  t.Literal('conversation_view'),
  t.Literal('conversation_message_hide'),
  t.Literal('review_hide'),
  t.Literal('review_restore'),
  t.Literal('image_soft_delete'),
  t.Literal('image_restore'),
  t.Literal('category_create'),
  t.Literal('category_update'),
  t.Literal('category_delete'),
  t.Literal('banned_keyword_create'),
  t.Literal('banned_keyword_delete'),
  t.Literal('logs_export'),
]);

const operationTargetTypeSchema = t.Union([
  t.Literal('admin'),
  t.Literal('user'),
  t.Literal('item'),
  t.Literal('order'),
  t.Literal('report'),
  t.Literal('appeal'),
  t.Literal('review'),
  t.Literal('image'),
  t.Literal('conversation'),
  t.Literal('message'),
  t.Literal('banned_keyword'),
  t.Literal('category'),
  t.Literal('wallet'),
  t.Literal('all'),
]);

export const adminOperationLogsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/operation_logs',
    async ({ query }) => {
      const result = await listOperationLogs({
        ...toPageQuery(query),
        ...(query.action === undefined ? {} : { action: query.action }),
        ...(query.target_type === undefined ? {} : { targetType: query.target_type }),
      });
      if (!result.ok) return respond(result);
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
  )
  .post(
    '/logs/export',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const where: Record<string, unknown> = {};
      where['createdAt'] = {
        gte: new Date(body.start_time * 1000),
        lte: new Date(body.end_time * 1000),
      };
      if (body.action !== undefined) where['operation'] = body.action;
      if (body.target_type !== undefined) where['targetType'] = body.target_type;

      const logs = await prisma.adminOperationLog.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        take: 10000,
        select: {
          id: true,
          adminId: true,
          operation: true,
          targetType: true,
          targetId: true,
          meta: true,
          createdAt: true,
        },
      });

      await writeLog({
        adminId: authenticatedAdmin.adminId,
        action: 'logs_export',
        targetType: 'admin',
        targetId: authenticatedAdmin.adminId,
        meta: { format: body.format, count: logs.length },
      }).catch(() => {
        // 写日志失败不阻断主流程
      });

      if (body.format === 'csv') {
        const header = 'log_id,admin_id,operation,target_type,target_id,meta,created_at';
        const rows = logs.map((l) =>
          [
            l.id,
            l.adminId,
            `"${l.operation}"`,
            `"${l.targetType}"`,
            l.targetId,
            `"${JSON.stringify(l.meta ?? {}).replace(/"/g, '""')}"`,
            Math.floor(l.createdAt.getTime() / 1000),
          ].join(','),
        );
        const csv = [header, ...rows].join('\n');
        return new Response(csv, {
          headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        });
      }

      return buildApiResponse({
        logs: logs.map((l) => ({
          log_id: l.id,
          admin_id: l.adminId,
          operation: l.operation,
          target_type: l.targetType,
          target_id: l.targetId,
          meta: l.meta,
          created_at: Math.floor(l.createdAt.getTime() / 1000),
        })),
      });
    },
    {
      body: t.Object({
        start_time: t.Number({ minimum: 0 }),
        end_time: t.Number({ minimum: 0 }),
        format: t.Union([t.Literal('csv'), t.Literal('json')]),
        action: t.Optional(t.String()),
        target_type: t.Optional(t.String()),
      }),
    },
  );
