import '../../utils/elysia-numeric';
import { Elysia, status } from 'elysia';

import { DEV_AUTH_CONFIG } from '../../config/env';
import { authJwtPlugin } from '../../middleware/auth-shared';
import {
  createUserAuthPlugin,
  createUserLoginPayload,
  devLoginBodySchema,
  loginDevUserAndIssueToken,
  loginUserAndIssueToken,
  userLoginBodySchema,
} from '../../middleware/auth-user';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
} from '../../utils/api-response';
import { respond } from '../../utils/respond';
import { logger } from '../../utils/logger';

// ── Route modules ──────────────────────────────────────────────────────

import { userProfileRoutes } from './routes/profile.routes';
import { userEmailRoutes } from './routes/email.routes';
import { userItemsRoutes } from './routes/items.routes';
import { userOrdersRoutes } from './routes/orders.routes';
import { userWalletRoutes } from './routes/wallet.routes';
import { userConversationsRoutes } from './routes/conversations.routes';
import { userAppealsRoutes } from './routes/appeals.routes';
import { userPublicRoutes } from './routes/public.routes';
import { userSellerPublicRoutes } from './routes/seller-public.routes';
import { userStatisticsRoutes } from './routes/statistics.routes';
import { userFavoritesRoutes } from './routes/favorites.routes';
import { userNotificationsRoutes } from './routes/notifications.routes';
import { userAltchaRoutes } from './routes/altcha.routes';
import { logoutUser } from '../../middleware/auth-user';

// ── Protected routes (auth applied once) ───────────────────────────────

const protectedUserApp = new Elysia()
  .use(createUserAuthPlugin())
  .post('/logout', ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = logoutUser(authenticatedUser);
    logger.info({ userId: result.userId }, 'User logout successful');
    return buildEmptyApiResponse();
  })
  .use(userProfileRoutes)
  .use(userEmailRoutes)
  .use(userItemsRoutes)
  .use(userOrdersRoutes)
  .use(userWalletRoutes)
  .use(userConversationsRoutes)
  .use(userAppealsRoutes)
  .use(userStatisticsRoutes)
  .use(userFavoritesRoutes)
  .use(userNotificationsRoutes)
  .use(userAltchaRoutes);

// ── App with public routes ─────────────────────────────────────────────

const userApp = new Elysia({ prefix: '/user' }).use(authJwtPlugin).post(
  '/login',
  async ({ body, authJwt }) => {
    const tokenResult = await loginUserAndIssueToken(body.code, authJwt);
    if (!tokenResult.ok) {
      logger.warn({ error: tokenResult.error }, 'User login failed');
      return respond(tokenResult);
    }
    logger.info({ userId: tokenResult.value.userId }, 'User login successful');
    return buildApiResponse(createUserLoginPayload(tokenResult.value), '登录成功');
  },
  { body: userLoginBodySchema },
);

// Public browse routes (no auth required)
userApp.use(userPublicRoutes);
userApp.use(userSellerPublicRoutes);

if (DEV_AUTH_CONFIG.enabled) {
  userApp.post(
    '/dev-login',
    async ({ body, authJwt }) => {
      const tokenResult = await loginDevUserAndIssueToken(body.user_id, authJwt);
      if (!tokenResult.ok) {
        logger.warn({ error: tokenResult.error }, 'Dev login failed');
        return respond(tokenResult);
      }
      logger.info({ userId: tokenResult.value.userId }, 'Dev login successful');
      return buildApiResponse(createUserLoginPayload(tokenResult.value), '开发测试登录成功');
    },
    { body: devLoginBodySchema },
  );
}

userApp.use(protectedUserApp);

export default userApp;
