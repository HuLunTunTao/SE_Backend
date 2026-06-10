// 举报治理 service —— admin 列表、详情、处理（accept → 商品下架；reject → 仅置状态）。
//
// 设计取舍：
//   - accept 时复用 prisma.item.update 把 item 翻 off_shelf；不再调用 offShelfItem
//     service 是为了把 item 状态机判断和 report 状态写入放进同一个事务里（避免 item 状态先变了
//     report 写失败的半截状态）。如果 item 已经在 off_shelf / rejected / sold，accept 仍然合法，
//     报告本身被记下；但只有 on_sale / trading 才需要"翻 off_shelf"动作。
//   - reject 不改 item，只改 report。
//   - 写日志失败不回滚（writeLog 自身吞异常）。

import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { ReportId } from '../../../utils/ids';
import type { Result } from '../../../utils/result';
import type { PageQuery } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { ReportDetailDto, ReportListItemDto, ReportStatus } from '../dto';
import { prisma } from '../../../database/db-client';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { Prisma } from '../../../database/schema/client';
import { writeLog } from './operation-log.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListReportsQuery extends PageQuery {
  /** 'all' 或 undefined 不过滤。 */
  status?: ReportStatus | 'all';
}

export async function listReports(
  q: ListReportsQuery,
): Promise<Result<Paginated<ReportListItemDto>, 'internal_error'>> {
  try {
    const page = normalizePageQuery(q);
    const where: Prisma.ReportWhereInput = {};
    if (q.status !== undefined && q.status !== 'all') {
      where.status = q.status;
    }

    const [total, reports] = await Promise.all([
      prisma.report.count({ where }),
      prisma.report.findMany({
        where,
        ...toPrismaPagination(page),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          itemId: true,
          reporterId: true,
          reason: true,
          status: true,
          createdAt: true,
          item: { select: { name: true } },
          reporter: { select: { nickname: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: reports.map((report) => ({
          report_id: report.id,
          item_id: report.itemId,
          item_name: report.item.name,
          reporter_id: report.reporterId,
          reporter_nickname: report.reporter.nickname,
          reason: report.reason,
          status: report.status,
          created_at: Math.floor(report.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function getReportDetail(
  reportId: ReportId,
): Promise<Result<ReportDetailDto, 'not_found' | 'internal_error'>> {
  try {
    const report = await prisma.report.findUnique({
      where: { id: reportId },
      select: {
        id: true,
        itemId: true,
        reporterId: true,
        reason: true,
        status: true,
        handledByAdminId: true,
        handledAt: true,
        adminNote: true,
        createdAt: true,
        updatedAt: true,
        item: { select: { name: true } },
        reporter: { select: { nickname: true } },
      },
    });
    if (report === null) {
      return { ok: false, error: 'not_found' };
    }

    return {
      ok: true,
      value: {
        report_id: report.id,
        item_id: report.itemId,
        item_name: report.item.name,
        reporter_id: report.reporterId,
        reporter_nickname: report.reporter.nickname,
        reason: report.reason,
        status: report.status,
        handled_by_admin_id: report.handledByAdminId,
        handled_at:
          report.handledAt === null ? null : Math.floor(report.handledAt.getTime() / 1000),
        admin_note: report.adminNote,
        created_at: Math.floor(report.createdAt.getTime() / 1000),
        updated_at: Math.floor(report.updatedAt.getTime() / 1000),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export interface HandleReportInput {
  action: 'accept' | 'reject';
  note?: string;
}

export async function handleReport(
  actor: AuthenticatedAdmin,
  reportId: ReportId,
  input: HandleReportInput,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  const result = await prisma.$transaction(async (tx) => {
    const report = await tx.report.findUnique({
      where: { id: reportId },
      select: { id: true, status: true, itemId: true },
    });
    if (report === null) {
      return { ok: false, error: 'not_found' } as const;
    }
    if (report.status !== 'pending') {
      // 已处理过的举报不允许再翻面，避免重复触发 item 状态变化。
      return { ok: false, error: 'conflict' } as const;
    }

    const now = new Date();
    await tx.report.update({
      where: { id: reportId },
      data: {
        status: input.action === 'accept' ? 'accepted' : 'rejected',
        handledByAdminId: actor.adminId,
        handledAt: now,
        ...(input.note === undefined ? {} : { adminNote: input.note }),
      },
    });

    if (input.action === 'accept') {
      // 仅在 item 仍处在"对外可见"状态时翻 off_shelf；其它状态保持不动，举报本身已被采纳。
      const item = await tx.item.findUnique({
        where: { id: report.itemId },
        select: { id: true, status: true },
      });
      if (item !== null && (item.status === 'on_sale' || item.status === 'trading')) {
        await tx.item.update({
          where: { id: item.id },
          data: {
            status: 'off_shelf',
            offShelfReason: 'report_accepted',
            offShelfPreviousStatus: item.status,
          },
        });
      }
    }

    return { ok: true, value: undefined } as const;
  });

  if (result.ok) {
    await writeLog({
      adminId: actor.adminId,
      action: 'report_handle',
      targetType: 'report',
      targetId: reportId,
      meta: {
        action: input.action,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    });
  }
  return result;
}
