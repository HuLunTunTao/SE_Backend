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

void authorizeAdminAccess;
void getAdminProfile;
void buildEmptyApiResponse;
void (undefined as AdminAuthorizationError | undefined);

const adminApp = new Elysia({ prefix: '/admin' })
  .use(authJwtPlugin)
  .get('/test', () => {
    logger.info('Admin test endpoint hit');
    return 'Admin test successful';
  })
  .post(
    '/login',
    async ({ body, authJwt }: { body: AdminLoginBody; authJwt: AuthJwtAdapter }) => {
      const { username, password } = body;

      const adminProfile = authenticateAdminLogin(username, password);
      if (!adminProfile.ok) {
        logger.warn({ username }, 'Admin login failed: Invalid credentials');
        return status(401, buildErrorResponse('unauthorized'));
      }

      const jwtExpiresInSeconds = getAdminJwtExpiresInSeconds();
      const token = await issueAdminJwt(authJwt, adminProfile.value);

      logger.info({ username }, 'Admin login successful');
      return buildApiResponse({ jwt: token, expires_in: jwtExpiresInSeconds });
    },
    {
      body: adminLoginBodySchema,
    },
  );

export default adminApp;
