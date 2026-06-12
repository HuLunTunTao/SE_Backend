import { Elysia, status } from 'elysia';

import { APP_ENV, DEV_AUTH_CONFIG } from '../../config/env';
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
import { userStatisticsRoutes } from './routes/statistics.routes';
import { userFavoritesRoutes } from './routes/favorites.routes';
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
  .use(userAltchaRoutes);

// ── App with public routes ─────────────────────────────────────────────

const userApp = new Elysia({ prefix: '/user' }).use(authJwtPlugin).post(
  '/login',
  async ({ body, authJwt }) => {
    const tokenResult = await loginUserAndIssueToken(body.code, authJwt);
    if (!tokenResult.ok) {
      logger.warn({ error: tokenResult.error }, 'User login failed');
      switch (tokenResult.error) {
        case 'invalid_code':
          return status(400, buildErrorResponse('invalid_params'));
        case 'wechat_exchange_failed':
          return status(401, buildErrorResponse('unauthorized'));
        case 'user_banned':
          return status(403, buildErrorResponse('forbidden'));
        case 'internal_error':
        default:
          return status(500, buildErrorResponse('internal_error'));
      }
    }
    logger.info({ userId: tokenResult.value.userId }, 'User login successful');
    return buildApiResponse(createUserLoginPayload(tokenResult.value), '登录成功');
  },
  { body: userLoginBodySchema },
);

// Public browse routes (no auth required)
userApp.use(userPublicRoutes);

if (APP_ENV !== 'production' && DEV_AUTH_CONFIG.enabled) {
  userApp.post(
    '/dev-login',
    async ({ body, authJwt }) => {
      const tokenResult = await loginDevUserAndIssueToken(body, authJwt);
      if (!tokenResult.ok) {
        logger.warn({ error: tokenResult.error }, 'Dev login failed');
        switch (tokenResult.error) {
          case 'dev_login_disabled':
            return status(404, buildErrorResponse('not_found'));
          case 'user_not_found':
            return status(404, buildErrorResponse('not_found'));
          case 'user_banned':
            return status(403, buildErrorResponse('forbidden'));
          case 'invalid_credentials':
            return status(401, buildErrorResponse('unauthorized'));
          case 'internal_error':
          default:
            return status(500, buildErrorResponse('internal_error'));
        }
      }
      logger.info({ userId: tokenResult.value.userId }, 'Dev login successful');
      return buildApiResponse(createUserLoginPayload(tokenResult.value), '开发测试登录成功');
    },
    { body: devLoginBodySchema },
  );
}

userApp.use(protectedUserApp);

export default userApp;
