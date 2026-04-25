import type { Pagination } from './api-response';

export interface PageQuery {
  page: number;
  pageSize: number;
}

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  const integerValue = Math.floor(value);

  if (integerValue < 1) {
    return fallback;
  }

  return integerValue;
}

/**
 * 规范化前端传入的分页参数：填默认、夹到合法范围。
 * 1) page < 1 → DEFAULT_PAGE
 * 2) pageSize 缺省 → DEFAULT_PAGE_SIZE；> MAX_PAGE_SIZE → MAX_PAGE_SIZE；< 1 → DEFAULT_PAGE_SIZE
 * 3) 返回的值用于后续 Prisma skip/take
 */
export function normalizePageQuery(raw: Partial<PageQuery>): PageQuery {
  const page = normalizePositiveInteger(raw.page, DEFAULT_PAGE);
  const pageSize = Math.min(
    normalizePositiveInteger(raw.pageSize, DEFAULT_PAGE_SIZE),
    MAX_PAGE_SIZE,
  );

  return {
    page,
    pageSize,
  };
}

/**
 * Prisma 查询用的 skip/take。
 */
export function toPrismaPagination(q: PageQuery): { skip: number; take: number } {
  const normalizedQuery = normalizePageQuery(q);

  return {
    skip: (normalizedQuery.page - 1) * normalizedQuery.pageSize,
    take: normalizedQuery.pageSize,
  };
}

/**
 * 根据 total 构造响应里的 pagination 段。
 * 注意响应字段必须是 snake_case：page / page_size / total / total_pages。
 */
export function buildPagination(q: PageQuery, total: number): Pagination {
  const normalizedQuery = normalizePageQuery(q);
  const normalizedTotal = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));

  return {
    page: normalizedQuery.page,
    page_size: normalizedQuery.pageSize,
    total: normalizedTotal,
    total_pages: normalizedTotal === 0 ? 0 : Math.ceil(normalizedTotal / normalizedQuery.pageSize),
  };
}
