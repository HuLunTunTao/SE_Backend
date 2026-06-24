import type { Result } from '../../../utils/result';
import type { AdminId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { OperationLogDto, OperationTargetType } from '../dto';
import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { Prisma } from '../../../database/schema/client';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// 所有"可枚举"的 action。新增 action 时在这里补一个字面量。
export type OperationAction =
  | 'user_ban'
  | 'user_unban'
  | 'user_email_unverify'
  | 'item_review'
  | 'item_off_shelf'
  | 'item_restore'
  | 'order_close'
  | 'order_mark_disputed'
  | 'order_resolve_dispute'
  | 'admin_register'
  | 'admin_delete'
  | 'admin_password_change'
  | 'report_handle'
  | 'appeal_handle'
  | 'wallet_adjust'
  | 'conversation_view'
  | 'conversation_message_hide'
  | 'review_hide'
  | 'review_restore'
  | 'image_soft_delete'
  | 'image_restore'
  | 'category_create'
  | 'category_update'
  | 'category_delete'
  | 'banned_keyword_create'
  | 'banned_keyword_delete'
  | 'ai_provider_create'
  | 'ai_provider_update'
  | 'ai_provider_delete'
  | 'logs_export';

export interface WriteLogParams {
  adminId: AdminId;
  action: OperationAction;
  targetType: OperationTargetType;
  targetId: number;
  /** 额外审计上下文，会持久化到 AdminOperationLog.meta。 */
  meta?: Prisma.InputJsonValue;
}

/**
 * 写操作日志。**不抛异常**：写日志失败不应该让主业务回滚。
 * 1) try { prisma.adminOperationLog.create(...) }
 * 2) catch 里只 logger.error({ err, action, targetType, targetId }, 'write operation log failed')
 * 3) 返回 void（不 Result，因为调用方没得处理）
 */
export async function writeLog(params: WriteLogParams): Promise<void> {
  try {
    await prisma.adminOperationLog.create({
      data: {
        adminId: params.adminId,
        operation: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        ...(params.meta === undefined ? {} : { meta: params.meta }),
      },
    });
  } catch (err) {
    logger.error(
      {
        err,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        meta: params.meta,
      },
      'write operation log failed',
    );
  }
}

export interface ListOperationLogsQuery extends PageQuery {
  action?: OperationAction;
  targetType?: OperationTargetType | 'all';
}

export async function listOperationLogs(
  q: ListOperationLogsQuery,
): Promise<Result<Paginated<OperationLogDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);
  const where: Prisma.AdminOperationLogWhereInput = {};
  if (q.action !== undefined) {
    where.operation = q.action;
  }
  if (q.targetType !== undefined && q.targetType !== 'all') {
    where.targetType = q.targetType;
  }

  const [total, logs] = await Promise.all([
    prisma.adminOperationLog.count({ where }),
    prisma.adminOperationLog.findMany({
      where,
      ...toPrismaPagination(page),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        adminId: true,
        operation: true,
        targetType: true,
        targetId: true,
        meta: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    ok: true,
    value: {
      list: logs.map((log) => ({
        log_id: log.id,
        admin_id: log.adminId,
        operation: log.operation,
        target_type: log.targetType as OperationTargetType,
        target_id: log.targetId,
        meta: log.meta,
        created_at: Math.floor(log.createdAt.getTime() / 1000),
      })),
      pagination: buildPagination(page, total),
    },
  };
}
