import { Elysia, status } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { getWalletBalance } from '../services/wallet.service';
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
  });
