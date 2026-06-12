import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  listWallets,
  getWalletDetail,
  listAllTransactions,
} from '../services/wallet-management.service';
import { adjustWallet } from '../services/wallet-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { UserId } from '../../../utils/ids';

export const adminWalletsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  // ── Wallet list ──────────────────────────────────────────────
  .get(
    '/wallets',
    async ({ query }) => {
      const result = await listWallets({
        ...toPageQuery(query),
        ...(query.status === undefined || query.status === 'all'
          ? {}
          : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info('Admin list wallets endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        status: t.Optional(t.Union([t.Literal('active'), t.Literal('frozen'), t.Literal('all')])),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  // ── Wallet detail ────────────────────────────────────────────
  .get(
    '/wallets/:user_id',
    async ({ params }) => {
      const userId = params.user_id as UserId;
      const result = await getWalletDetail(userId);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin get wallet detail endpoint hit');
      return respond(result);
    },
    { params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }) },
  )
  // ── Wallet adjust ────────────────────────────────────────────
  .post(
    '/wallets/:user_id/adjust',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const userId = params.user_id as UserId;
      const result = await adjustWallet(authenticatedAdmin, userId, body);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin adjust wallet endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        amount: t.String({ minLength: 1 }),
        reason: t.String({ minLength: 1 }),
      }),
    },
  )
  // ── Global transaction list ──────────────────────────────────
  .get(
    '/transactions',
    async ({ query }) => {
      const pageQuery = toPageQuery(query);
      const q: {
        page: number;
        pageSize: number;
        type?: string;
        order_id?: number;
        user_id?: number;
      } = { ...pageQuery };
      if (query.type !== undefined) q.type = query.type;
      if (query.order_id !== undefined) q.order_id = query.order_id;
      if (query.user_id !== undefined) q.user_id = query.user_id;
      const result = await listAllTransactions(q);
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info('Admin list transactions endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        type: t.Optional(
          t.Union([
            t.Literal('payment_hold'),
            t.Literal('settlement'),
            t.Literal('refund'),
            t.Literal('admin_adjust'),
          ]),
        ),
        order_id: t.Optional(t.Numeric({ minimum: 1 })),
        user_id: t.Optional(t.Numeric({ minimum: 1 })),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  );
