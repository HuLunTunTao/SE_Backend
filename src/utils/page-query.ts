import { normalizePageQuery, type PageQuery } from './pagination';

export interface RoutePageQuery {
  page?: number;
  pageSize?: number;
  page_size?: number;
}

export function toPageQuery(query: RoutePageQuery): PageQuery {
  return normalizePageQuery({
    ...(query.page === undefined ? {} : { page: query.page }),
    ...(query.pageSize === undefined && query.page_size === undefined
      ? {}
      : { pageSize: query.pageSize ?? query.page_size }),
  });
}
