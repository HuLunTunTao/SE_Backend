/* eslint-disable @typescript-eslint/require-await -- skeleton: 实现时会 await prisma */
import type { Result } from '../../../utils/result';
import type { AdminId } from '../../../utils/ids';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { OperationLogDto, OperationTargetType } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// 所有"可枚举"的 action。新增 action 时在这里补一个字面量。
export type OperationAction =
  | 'user_ban'
  | 'user_unban'
  | 'item_review'
  | 'item_off_shelf'
  | 'item_restore'
  | 'order_close'
  | 'admin_register'
  | 'admin_delete';

export interface WriteLogParams {
  adminId: AdminId;
  action: OperationAction;
  targetType: OperationTargetType;
  targetId: number;
  /** 额外上下文，会被存成 JSON。禁止放密码 / token / PII。 */
  meta?: Record<string, unknown>;
}

/**
 * 写操作日志。**不抛异常**：写日志失败不应该让主业务回滚。
 * TODO: 实现要点
 * 1) try { prisma.adminOperationLog.create(...) }
 * 2) catch 里只 logger.error({ err, action, targetType, targetId }, 'write operation log failed')
 * 3) 返回 void（不 Result，因为调用方没得处理）
 */
export async function writeLog(params: WriteLogParams): Promise<void> {
  void params;
  // TODO
  throw new Error('unimplemented');
}

export interface ListOperationLogsQuery extends PageQuery {
  action?: OperationAction;
  targetType?: OperationTargetType | 'all';
}

export async function listOperationLogs(
  q: ListOperationLogsQuery,
): Promise<Result<Paginated<OperationLogDto>, 'internal_error'>> {
  void q;
  // TODO
  // 1) where: action 精确；targetType 'all' → 不过滤
  // 2) count + findMany orderBy createdAt desc
  throw new Error('unimplemented');
}
