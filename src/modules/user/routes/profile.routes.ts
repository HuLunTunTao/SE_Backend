import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { getUserProfile, updateUserProfile } from '../services/user-account.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';

export const userProfileRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .get('/profile', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getUserProfile(authenticatedUser.userId);
    if (!result.ok) return respond(result);
    logger.info({ userId: authenticatedUser.userId }, 'User profile query endpoint hit');
    return respond(result);
  })
  .post(
    '/profile/update',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await updateUserProfile(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ userId: authenticatedUser.userId }, 'User profile update endpoint hit');
      return respond(result, '资料已更新');
    },
    {
      body: t.Object({
        nickname: t.Optional(t.String({ minLength: 1, maxLength: 32 })),
        avatar_image_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
        contact: t.Optional(t.Union([t.String(), t.Null()])),
      }),
    },
  );
