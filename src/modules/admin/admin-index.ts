import { Elysia, status } from 'elysia';

import {
  type AdminAuthorizationError,
  type AdminLoginBody,
  authorizeAdminAccess,
  getAdminJwtExpiresInSeconds,
  getAdminProfile,
  adminLoginBodySchema,
  authenticateAdminLogin,
  issueAdminJwt,
} from '../../middleware/auth-admin';
import { authJwtPlugin, type AuthJwtAdapter } from '../../middleware/auth-shared';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
} from '../../utils/api-response';
import { logger } from '../../utils/logger';

const adminApp = new Elysia({ prefix: '/admin' })
  .get('/test', () => {
    logger.info('Admin test endpoint hit');
    return 'Admin test successful';
  })
  .post('/login', ({ body }) => {
    const parseResult = adminLoginBodySchema.safeParse(body);
    if (!parseResult.success) {
      logger.warn({ body }, 'Admin login failed: Invalid request body');
      return buildErrorResponse(status.BadRequest, 'Invalid request body');
    }

    const { username, password } = parseResult.data;
    const adminProfile = authenticateAdminLogin(username, password);
    if (!adminProfile) {
      logger.warn({ username }, 'Admin login failed: Invalid credentials');
      return buildErrorResponse(status.Unauthorized, 'Invalid credentials');
    }

    const jwtExpiresInSeconds = getAdminJwtExpiresInSeconds();
    const token = issueAdminJwt(adminProfile, jwtExpiresInSeconds);

    logger.info({ username }, 'Admin login successful');
    return buildApiResponse({ token, expiresIn: jwtExpiresInSeconds });
  })

export default adminApp;
