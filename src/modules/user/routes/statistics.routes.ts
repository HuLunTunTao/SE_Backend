import { Elysia, status } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { getSellerStatistics } from '../services/seller-statistics.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';

export const userStatisticsRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .get('/my/statistics', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getSellerStatistics(authenticatedUser);
    if (!result.ok) return respond(result);
    logger.info({ userId: authenticatedUser.userId }, 'Seller statistics endpoint hit');
    return respond(result);
  });
