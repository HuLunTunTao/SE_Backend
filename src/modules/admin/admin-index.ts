import '../../utils/elysia-numeric';
import { Elysia } from 'elysia';

import {
  createAdminAuthPlugin,
  createAdminLoginPayload,
  adminLoginBodySchema,
  loginAdminAndIssueToken,
} from '../../middleware/auth-admin';
import { authJwtPlugin } from '../../middleware/auth-shared';
import { buildApiResponse } from '../../utils/api-response';
import { respond } from '../../utils/respond';
import { logger } from '../../utils/logger';
import { createPasswordPolicyPlugin } from '../../middleware/password-policy';

// ── Route modules ──────────────────────────────────────────────────────

import { adminAccountRoutes } from './routes/account.routes';
import { adminUsersRoutes } from './routes/users.routes';
import { adminItemsRoutes } from './routes/items.routes';
import { adminOrdersRoutes } from './routes/orders.routes';
import { adminReportsRoutes } from './routes/reports.routes';
import { adminAppealsRoutes } from './routes/appeals.routes';
import { adminStatisticsRoutes } from './routes/statistics.routes';
import { adminOperationLogsRoutes } from './routes/operation-logs.routes';
import { adminConversationRoutes } from './routes/conversations.routes';
import { adminReviewsRoutes } from './routes/reviews.routes';
import { adminImagesRoutes } from './routes/images.routes';
import { adminCategoriesRoutes } from './routes/categories.routes';
import { adminBannedKeywordsRoutes } from './routes/banned-keywords.routes';
import { adminAiProvidersRoutes } from './routes/ai-providers.routes';
import { adminWalletsRoutes } from './routes/wallets.routes';
import { adminGlmEmbeddingRoutes } from './routes/glm-embedding.routes';
import { adminAiConversationsRoutes } from './routes/ai-conversations.routes';

// ── Protected routes (auth + password policy applied once) ─────────────

const protectedAdminApp = new Elysia()
  .use(createAdminAuthPlugin())
  .use(createPasswordPolicyPlugin())
  .use(adminAccountRoutes)
  .use(adminUsersRoutes)
  .use(adminItemsRoutes)
  .use(adminOrdersRoutes)
  .use(adminReportsRoutes)
  .use(adminAppealsRoutes)
  .use(adminStatisticsRoutes)
  .use(adminOperationLogsRoutes)
  .use(adminConversationRoutes)
  .use(adminReviewsRoutes)
  .use(adminImagesRoutes)
  .use(adminCategoriesRoutes)
  .use(adminBannedKeywordsRoutes)
  .use(adminAiProvidersRoutes)
  .use(adminWalletsRoutes)
  .use(adminGlmEmbeddingRoutes)
  .use(adminAiConversationsRoutes);

// ── App with public routes ─────────────────────────────────────────────

const adminApp = new Elysia({ prefix: '/admin' })
  .use(authJwtPlugin)
  .use(createPasswordPolicyPlugin())
  .post(
    '/login',
    async ({ body, authJwt }) => {
      const { username, password } = body;
      const tokenResult = await loginAdminAndIssueToken(username, password, authJwt);
      if (!tokenResult.ok) {
        logger.warn({ username, error: tokenResult.error }, 'Admin login failed');
        // 安全考虑：将 invalid_username 重写为 generic invalid_params，防止用户枚举
        return respond(tokenResult, { overrides: { invalid_username: 400 } });
      }
      logger.info({ username }, 'Admin login successful');
      return buildApiResponse(createAdminLoginPayload(tokenResult.value));
    },
    {
      passwordPolicy: { field: 'password' },
      body: adminLoginBodySchema,
    },
  )
  .use(protectedAdminApp);

export default adminApp;
