import { Elysia, status, t } from 'elysia';

import {
  type AdminAuthorizationError,
  type AdminLoginBody,
  authorizeAdminAccess,
  createAdminLoginPayload,
  getAdminProfile,
  adminLoginBodySchema,
  loginAdminAndIssueToken,
  logoutAdmin,
} from '../../middleware/auth-admin';
import { AuthJwt, authJwtPlugin, type AuthJwtAdapter } from '../../middleware/auth-shared';
import { userStatusSchema } from '../../middleware/auth-user';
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

type AdminLogoutResult =
  | { ok: true; value: { username: string } }
  | { ok: false; error: 'forbidden' | 'unauthorized' };

const adminApp = new Elysia({ prefix: '/admin' })
  .use(authJwtPlugin)
  .get('/test', () => {
    logger.info('Admin test endpoint hit');
    return 'Admin test successful';
  })
  .post(
    '/login',
    async ({ body, authJwt }: { body: AdminLoginBody; authJwt: AuthJwtAdapter; }) => {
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
  .post('/logout', async ({ request, authJwt }: { request: Request; authJwt: AuthJwtAdapter; }) => {
    const logoutResult = await (logoutAdmin as (
      authorization: string | undefined,
      authJwt: AuthJwtAdapter,
    ) => Promise<AdminLogoutResult>)(request.headers.get('authorization') ?? undefined, authJwt);

    if (!logoutResult.ok) {
      logger.warn({ error: logoutResult.error }, 'Admin logout failed');
      if (logoutResult.error === 'forbidden') {
        return status(403, buildErrorResponse('forbidden'));
      }

      return status(401, buildErrorResponse('unauthorized'));
    }

    logger.info({ username: logoutResult.value.username }, 'Admin logout successful');
    return buildEmptyApiResponse();
  })
  .get('/profile', ({ authJwt }: { authJwt: AuthJwtAdapter; }) => {
  })
  .post('/change_password', ({ authJwt, body }: { authJwt: AuthJwtAdapter; body: { oldPassword: string; newPassword: string; }; }) => {
    logger.info('Admin change password endpoint hit');
  }, {
    body: t.Object({
      oldPassword: t.String(),
      newPassword: t.String(),
    })
  })
  .post('/bootstrap', ({ body, authJwt }: { body: AdminLoginBody; authJwt: AuthJwtAdapter; }) => {
    logger.info('Admin bootstrap endpoint hit');
  }, {
    body: adminLoginBodySchema,
  })
  .post('/:admin_id/delete', ({ authJwt }: { authJwt: AuthJwtAdapter; }) => {
    logger.info('Admin delete user endpoint hit');
  })
  .get('/users', ({ authJwt, query }: { authJwt: AuthJwtAdapter; }) => {
    logger.info('Admin list users endpoint hit');
  }, {
    query: t.Object({
      status: t.Optional(userStatusSchema),
      keyword: t.Optional(t.String()),
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
    }),
  })
  .get('/users/:user_id', ({ authJwt, params }: { authJwt: AuthJwtAdapter; params: { user_id: string; }; }) => {
    logger.info('Admin get user details endpoint hit');
  }, {
    params: t.Object({
      user_id: t.String(),
    }),
  })
  .post('/users/:user_id/ban', ({ authJwt, params }: { authJwt: AuthJwtAdapter; params: { user_id: string; }; }) => {
    logger.info('Admin ban user endpoint hit');
  }, {
    params: t.Object({
      user_id: t.String(),
    }),
  })
  .post('/users/:user_id/unban', ({ authJwt, params }: { authJwt: AuthJwtAdapter; params: { user_id: string; }; }) => {
    logger.info('Admin unban user endpoint hit');
  }, {
    params: t.Object({
      user_id: t.String(),
    }),
  })
  .get('/users/:user_id/punishments', ({ authJwt, params, query }: { authJwt: AuthJwtAdapter; params: { user_id: string; }; }) => {
    logger.info('Admin get user punishments endpoint hit');
  }, {
    params: t.Object({
      user_id: t.String(),
    }),
    query: t.Object({
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
    }),
  })
  .get('/users/:user_id/items', ({ authJwt, params, query }: { authJwt: AuthJwtAdapter; params: { user_id: string; }; }) => {
    logger.info('Admin get user items endpoint hit');
  }, {
    params: t.Object({
      user_id: t.String(),
    }),
    query: t.Object({
      status: t.Optional(t.String()), // TODO: Define item status schema
      keyword: t.Optional(t.String()),
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
    }),
  })
  .get('/users/:user_id/orders', ({ authJwt, params, query }: { authJwt: AuthJwtAdapter; params: { user_id: string; }; }) => {
    logger.info('Admin get user orders endpoint hit');
  }, {
    params: t.Object({
      user_id: t.String(),
    }),
    query: t.Object({
      role: t.Optional(t.String()), // TODO: Define order role schema
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
    }),
  })
  .get('/items', ({ authJwt, query }: { authJwt: AuthJwtAdapter; }) => {
    logger.info('Admin list items endpoint hit');
  }, {
    query: t.Object({
      status: t.Optional(t.String()), // TODO: Define item status schema
      keyword: t.Optional(t.String()),
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
    }),
  })
  .get('/items/:item_id', ({ authJwt, params }: { authJwt: AuthJwtAdapter; params: { item_id: string; }; }) => {
    logger.info('Admin get item details endpoint hit');
  }, {
    params: t.Object({
      item_id: t.String(),
    }),
  })
  .post('items/:item_id/review', ({ authJwt, params, body }: { authJwt: AuthJwtAdapter; params: { item_id: string; }; }) => {
    logger.info('Admin review item endpoint hit');
  }, {
    params: t.Object({
      item_id: t.String(),
    }),
    body: t.Object({
      action: t.Enum({
        approve: 'approve',
        reject: 'reject',
      }),
      reason: t.Optional(t.String()),
    }),
  })
  .post('/items/:item_id/off_shelf', ({ authJwt, params, body }: { authJwt: AuthJwtAdapter; params: { item_id: string; }; }) => {
    logger.info('Admin take item off shelf endpoint hit');
  }, {
    params: t.Object({
      item_id: t.String(),
    }),
    body: t.Object({
      reason: t.Optional(t.String()),
    }),
  })
  .post('/items/:item_id/restore', ({ authJwt, params }: { authJwt: AuthJwtAdapter; params: { item_id: string; }; }) => {
    logger.info('Admin restore item endpoint hit');
  }, {
    params: t.Object({
      item_id: t.String(),
    }),
  })
  .get('/orders', ({ authJwt, query }: { authJwt: AuthJwtAdapter; }) => {
    logger.info('Admin list orders endpoint hit');
  }, {
    query: t.Object({
      status: t.Optional(t.String()), // TODO: Define order status schema
      page: t.Optional(t.Number()),
      pageSize: t.Optional(t.Number()),
    }),
  })
  .get('/orders/:order_id', ({ authJwt, params }: { authJwt: AuthJwtAdapter; params: { order_id: string; }; }) => {
    logger.info('Admin get order details endpoint hit');
  }, {
    params: t.Object({
      order_id: t.String(),
    }),
  })
  .post('/orders/:order_id/close', ({ authJwt, params, body }: { authJwt: AuthJwtAdapter; params: { order_id: string; }; }) => {
    logger.info('Admin close order endpoint hit');
  }, {
    params: t.Object({
      order_id: t.String(),
    }),
    body: t.Object({
      reason: t.Optional(t.String()),
    }),
  });

export default adminApp;
