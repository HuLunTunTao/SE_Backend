import { Elysia, status, t } from 'elysia';

import { createPasswordPolicyPlugin } from '../../../middleware/password-policy';
import { createAdminAuthPlugin, logoutAdmin } from '../../../middleware/auth-admin';
import {
  bootstrapFirstAdmin,
  changeAdminPassword,
  deleteAdmin,
  findAdminProfileById,
  listAdmins,
  registerAdmin,
} from '../services/admin-account.service';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
} from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { AdminId } from '../../../utils/ids';

export const adminAccountRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .use(createPasswordPolicyPlugin())
  .get('/test', () => {
    logger.info('Admin test endpoint hit');
    return 'Admin test successful';
  })
  .post('/logout', ({ authenticatedAdmin }) => {
    if (authenticatedAdmin === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const logoutResult = logoutAdmin(authenticatedAdmin);
    logger.info({ username: logoutResult.username }, 'Admin logout successful');
    return buildEmptyApiResponse();
  })
  .get('/profile', async ({ authenticatedAdmin }) => {
    if (authenticatedAdmin === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const profileResult = await findAdminProfileById(authenticatedAdmin.adminId);
    logger.info({ adminId: authenticatedAdmin.adminId }, 'Admin profile query endpoint hit');
    return respond(profileResult);
  })
  .post(
    '/change_password',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await changeAdminPassword(
        authenticatedAdmin,
        body.old_password,
        body.new_password,
      );
      if (!result.ok) {
        if (result.error === 'unauthorized') return status(401, buildErrorResponse('unauthorized'));
        return respond(result);
      }
      logger.info({ adminId: authenticatedAdmin.adminId }, 'Admin password change successful');
      return buildEmptyApiResponse();
    },
    {
      passwordPolicy: { field: 'new_password' },
      body: t.Object({
        old_password: t.String({ minLength: 8 }),
        new_password: t.String({ minLength: 8 }),
      }),
    },
  )
  .post(
    '/bootstrap',
    async ({ body }) => {
      const result = await bootstrapFirstAdmin(body.username, body.password);
      if (!result.ok) return respond(result);
      logger.info({ username: body.username }, 'First admin account bootstrapped');
      return buildApiResponse(result.value);
    },
    {
      passwordPolicy: { field: 'password' },
      body: t.Object({
        username: t.String({ minLength: 1 }),
        password: t.String({ minLength: 8 }),
      }),
    },
  )
  .post(
    '/register',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await registerAdmin(body.username, body.password, authenticatedAdmin);
      if (!result.ok) return respond(result);
      logger.info({ username: body.username }, 'Admin registered successfully');
      return buildApiResponse(result.value);
    },
    {
      passwordPolicy: { field: 'password' },
      body: t.Object({
        username: t.String({ minLength: 1 }),
        password: t.String({ minLength: 8 }),
      }),
    },
  )
  .post(
    '/:admin_id/delete',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const targetId = params.admin_id as AdminId;
      const result = await deleteAdmin(authenticatedAdmin, targetId);
      if (!result.ok) return respond(result);
      logger.info({ targetAdminId: targetId }, 'Admin deleted successfully');
      return buildEmptyApiResponse();
    },
    { params: t.Object({ admin_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get(
    '/admins',
    async ({ query }) => {
      const result = await listAdmins(toPageQuery(query));
      if (!result.ok) return respond(result);
      logger.info('Admin list admins endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get('/roles', () => {
    return buildApiResponse({
      roles: [
        {
          role_id: 1,
          name: 'super_admin',
          permissions: [
            'user:manage',
            'item:manage',
            'order:manage',
            'report:manage',
            'appeal:manage',
            'admin:manage',
            'settings:manage',
          ],
        },
      ],
    });
  });
