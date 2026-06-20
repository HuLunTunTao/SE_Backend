import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { buildErrorResponse } from '../../../utils/api-response';
import { logger } from '../../../utils/logger';
import { toPageQuery } from '../../../utils/page-query';
import { respond } from '../../../utils/respond';
import {
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
} from '../services/notification.service';

export const userNotificationsRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .get(
    '/notifications',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
      const result = await listNotifications(authenticatedUser, toPageQuery(query));
      logger.info({ userId: authenticatedUser.userId }, 'User list notifications endpoint hit');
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
  .get('/notifications/unread-count', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
    return respond(await getUnreadNotificationCount(authenticatedUser));
  })
  .post('/notifications/read-all', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) return status(401, buildErrorResponse('unauthorized'));
    return respond(await markAllNotificationsRead(authenticatedUser), '已全部标记为已读');
  });
