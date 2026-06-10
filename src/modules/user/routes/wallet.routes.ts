import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { getWalletBalance, listWalletTransactions } from '../services/wallet.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';

export const userWalletRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .get('/wallet', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getWalletBalance(authenticatedUser);
    if (!result.ok) return respond(result);
    logger.info({ userId: authenticatedUser.userId }, 'Wallet balance endpoint hit');
    return respond(result);
  })
  .get(
    '/wallet/transactions',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listWalletTransactions(authenticatedUser, query);
      if (!result.ok) return respond(result);
      logger.info({ userId: authenticatedUser.userId }, 'Wallet transactions endpoint hit');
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
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  );
