import { Elysia, status } from 'elysia';

import {
  type AdminAuthorizationError,
  type AdminLoginBody,
  authorizeAdminAccess,
  createAdminLoginPayload,
  getAdminProfile,
  adminLoginBodySchema,
  loginAdminAndIssueToken,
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
      const tokenResult = await loginAdminAndIssueToken(username, password, authJwt);
      if (!tokenResult.ok) {
        logger.warn({ username }, 'Admin login failed: Invalid credentials');
        return status(401, buildErrorResponse('unauthorized'));
      }
      logger.info({ username }, 'Admin login successful');
      return buildApiResponse(createAdminLoginPayload(tokenResult.value));
    },
    {
      body: adminLoginBodySchema,
    },
  )
  .post('/logout', async ({ authJwt }: { authJwt: AuthJwtAdapter }) => {
    if ((await authJwt.verify()) === false) {
      logger.warn('Admin logout failed: Invalid or missing JWT');
      return status(401, buildErrorResponse('unauthorized'));
    }
    logger.info('Admin logout successful');
    return buildApiResponse({ message: 'Logout successful' });
  });

export default adminApp;

