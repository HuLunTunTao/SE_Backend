import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { createAltchaSession, verifyAltchaPayload } from '../../altcha/altcha.service';

export const userAltchaRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .post(
    '/altcha/sessions',
    ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      return respond(createAltchaSession(authenticatedUser, body.purpose));
    },
    {
      body: t.Object({
        purpose: t.Union([
          t.Literal('interactive_test'),
          t.Literal('email_verification'),
          t.Literal('image_search'),
        ]),
      }),
    },
  )
  .post(
    '/altcha/verify',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      return respond(await verifyAltchaPayload(authenticatedUser, body.session_id, body.payload));
    },
    {
      body: t.Object({
        session_id: t.String({ minLength: 1, maxLength: 100 }),
        payload: t.String({ minLength: 1, maxLength: 20_000 }),
      }),
    },
  );
