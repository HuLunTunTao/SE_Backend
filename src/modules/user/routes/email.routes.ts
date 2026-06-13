import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { authJwtPlugin } from '../../../middleware/auth-shared';
import { sendVerificationCode, verifyEmailCode } from '../services/email-verification.service';
import { requireAltchaProof } from '../../altcha/altcha.plugin';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';

const emailSendCodeBodySchema = t.Object({
  email: t.String({ maxLength: 254 }),
  proof_token: t.String({ minLength: 1, maxLength: 256 }),
});
const emailVerifyBodySchema = t.Object({
  email: t.String({ maxLength: 254 }),
  code: t.String({ pattern: '^[0-9]{6}$' }),
});

export const userEmailRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .use(authJwtPlugin)
  .post(
    '/email/send-code',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await sendVerificationCode(authenticatedUser, body.email);
      if (!result.ok) return respond(result);
      logger.info({ userId: authenticatedUser.userId }, 'Email send-code endpoint hit');
      return respond(result, '验证码已发送');
    },
    {
      beforeHandle: requireAltchaProof('email_verification'),
      body: emailSendCodeBodySchema,
    },
  )
  .post(
    '/email/verify',
    async ({ authenticatedUser, body, authJwt }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await verifyEmailCode(authenticatedUser, body.email, body.code, authJwt);
      if (!result.ok) return respond(result);
      logger.info({ userId: authenticatedUser.userId }, 'Email verify endpoint hit');
      return respond(result, '邮箱已验证');
    },
    { body: emailVerifyBodySchema },
  );
