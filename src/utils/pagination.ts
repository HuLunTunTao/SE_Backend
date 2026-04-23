import type { Pagination } from './api-response';

export interface PageQuery {
  page: number;
  pageSize: number;
}

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/**
 * 规范化前端传入的分页参数：填默认、夹到合法范围。
 * TODO: 实现要点
 * 1) page < 1 → DEFAULT_PAGE
 * 2) pageSize 缺省 → DEFAULT_PAGE_SIZE；> MAX_PAGE_SIZE → MAX_PAGE_SIZE；< 1 → DEFAULT_PAGE_SIZE
 * 3) 返回的值用于后续 Prisma skip/take
 */
export function normalizePageQuery(raw: Partial<PageQuery>): PageQuery {
  void raw;
  // TODO
  throw new Error('unimplemented');
}

/**
 * Prisma 查询用的 skip/take。
 * TODO: skip = (page - 1) * pageSize; take = pageSize
 */
export function toPrismaPagination(q: PageQuery): { skip: number; take: number } {
  void q;
  // TODO
  throw new Error('unimplemented');
}

/**
 * 根据 total 构造响应里的 pagination 段。
 * TODO: total_pages = total === 0 ? 0 : Math.ceil(total / pageSize)
 * 注意响应字段必须是 snake_case：page / page_size / total / total_pages。
 */
export function buildPagination(q: PageQuery, total: number): Pagination {
  void q;
  void total;
  // TODO
  throw new Error('unimplemented');
}
