// 卖家公开信息路由 —— 游客可访问，无需认证。
//
// 路径：
//   GET /sellers/:seller_id        → 卖家资料 + 聚合统计
//   GET /sellers/:seller_id/reviews → 卖家评价列表（分页）
//   GET /sellers/:seller_id/items   → 卖家在售商品（分页）

import { Elysia, t } from 'elysia';

import {
  getSellerPublicProfile,
  listSellerReviews,
  listSellerOnSaleItems,
} from '../services/seller-public.service';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';

export const userSellerPublicRoutes = new Elysia()
  .get(
    '/sellers/:seller_id',
    async ({ params }) => {
      const sellerId = params.seller_id;
      const result = await getSellerPublicProfile(sellerId);
      if (!result.ok) return respond(result);
      logger.info({ sellerId }, 'Seller public profile endpoint hit');
      return respond(result);
    },
    { params: t.Object({ seller_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get(
    '/sellers/:seller_id/reviews',
    async ({ params, query }) => {
      const sellerId = params.seller_id;
      const result = await listSellerReviews(sellerId, toPageQuery(query));
      if (!result.ok) return respond(result);
      logger.info({ sellerId }, 'Seller reviews list endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ seller_id: t.Numeric({ minimum: 1 }) }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/sellers/:seller_id/items',
    async ({ params, query }) => {
      const sellerId = params.seller_id;
      const result = await listSellerOnSaleItems(sellerId, toPageQuery(query));
      if (!result.ok) return respond(result);
      logger.info({ sellerId }, 'Seller on-sale items endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ seller_id: t.Numeric({ minimum: 1 }) }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  );
