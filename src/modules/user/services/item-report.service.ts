// 商品举报 service —— 用户向 admin 提交针对 Item 的举报。
//
// 设计取舍：
//   - 写动作：必须经过 ensureUserCanWrite —— 游客 / 封禁用户被拒（403）。
//   - item 必须对买家可见（on_sale / trading / sold），否则 404 —— 与 getItemDetailForBuyer 一致，
//     避免泄漏 pending_review / rejected / off_shelf 这些"对买家透明"的状态的存在性。
//   - 自己举报自己 → forbidden（避免卖家用举报刷管理员）。
//   - 同一 reporter+item 已有 pending → 409 conflict —— 防刷，避免同一用户重复提交占满 admin 队列。
//     已 accepted / rejected 的历史 report 不阻塞新的提交（后续 item 状态变化后可能再次触发）。

import { prisma } from '../../../database/db-client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { ItemId } from '../../../utils/ids';
import type { ReportSubmittedDto } from '../dto';
import { ensureUserCanWrite } from './user-write-guard.service';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';

export type SubmitReportError =
  | 'invalid_params'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'internal_error';

export interface SubmitReportInput {
  reason: string;
  report_type?: string;
  evidence_image_ids?: number[];
}

const REASON_MIN_LENGTH = 1;
const REASON_MAX_LENGTH = 500;

/**
 * 提交一条举报。返回 report_id / 创建时间。
 */
export async function submitItemReport(
  actor: AuthenticatedUser,
  itemId: ItemId,
  input: SubmitReportInput,
): Promise<Result<ReportSubmittedDto, SubmitReportError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  const reason = input.reason.trim();
  if (reason.length < REASON_MIN_LENGTH || reason.length > REASON_MAX_LENGTH) {
    return { ok: false, error: 'invalid_params' };
  }

  try {
    const item = await prisma.item.findUnique({
      where: { id: itemId },
      select: { id: true, sellerId: true, status: true },
    });
    if (
      item === null ||
      (item.status !== 'on_sale' && item.status !== 'trading' && item.status !== 'sold')
    ) {
      return { ok: false, error: 'not_found' };
    }
    if (item.sellerId === actor.userId) {
      return { ok: false, error: 'forbidden' };
    }

    const existingPending = await prisma.report.findFirst({
      where: { reporterId: actor.userId, itemId, status: 'pending' },
      select: { id: true },
    });
    if (existingPending !== null) {
      return { ok: false, error: 'conflict' };
    }

    const created = await prisma.report.create({
      data: {
        reporterId: actor.userId,
        itemId,
        reason,
        reportType: input.report_type ?? null,
        evidenceImageIds: input.evidence_image_ids ?? [],
      },
      select: { id: true, itemId: true, reportType: true, status: true, createdAt: true },
    });

    return {
      ok: true,
      value: {
        report_id: created.id,
        item_id: created.itemId,
        report_type: created.reportType,
        status: 'pending',
        created_at: Math.floor(created.createdAt.getTime() / 1000),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId, itemId }, 'Failed to submit item report');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 我的举报列表 ──────────────────────────────────────────────────────

export interface ListMyReportsQuery {
  page?: number;
  pageSize?: number;
  page_size?: number;
}

export interface MyReportDto {
  report_id: number;
  item_id: number;
  item_name: string;
  reason: string;
  report_type: string | null;
  status: 'pending' | 'accepted' | 'rejected';
  created_at: number;
}

export async function listMyReports(
  actor: AuthenticatedUser,
  q: ListMyReportsQuery,
): Promise<
  Result<
    {
      list: MyReportDto[];
      pagination: { page: number; page_size: number; total: number; total_pages: number };
    },
    'internal_error'
  >
> {
  const resolvedPageSize = q.pageSize ?? q.page_size;
  const page = normalizePageQuery({
    ...(q.page === undefined ? {} : { page: q.page }),
    ...(resolvedPageSize === undefined ? {} : { pageSize: resolvedPageSize }),
  });
  try {
    const where = { reporterId: actor.userId };
    const [total, reports] = await Promise.all([
      prisma.report.count({ where }),
      prisma.report.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          id: true,
          itemId: true,
          reason: true,
          reportType: true,
          status: true,
          createdAt: true,
          item: { select: { name: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: reports.map((r) => ({
          report_id: r.id,
          item_id: r.itemId,
          item_name: r.item.name,
          reason: r.reason,
          report_type: r.reportType,
          status: r.status,
          created_at: Math.floor(r.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to list my reports');
    return { ok: false, error: 'internal_error' };
  }
}
