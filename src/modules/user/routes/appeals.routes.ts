import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import { authJwtPlugin } from '../../../middleware/auth-shared';
import {
  claimApprovedVerificationAppeal,
  getLatestVerificationAppeal,
  getMyVerificationAppeal,
  submitVerificationAppeal,
} from '../services/verification-appeal.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import type { AppealId, ImageId } from '../../../utils/ids';

const appealBodySchema = t.Object({
  email: t.String({ minLength: 5, maxLength: 254 }),
  description: t.String({ minLength: 10, maxLength: 1000 }),
  evidence_image_ids: t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 5 }),
});

export const userAppealsRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .use(authJwtPlugin)
  .post(
    '/appeals',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await submitVerificationAppeal(authenticatedUser, {
        email: body.email,
        description: body.description,
        evidenceImageIds: body.evidence_image_ids as ImageId[],
      });
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ userId: authenticatedUser.userId }, 'Verification appeal submitted');
      return respond(result, '申诉已提交');
    },
    { body: appealBodySchema },
  )
  .get('/appeals/latest', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getLatestVerificationAppeal(authenticatedUser);
    if (!result.ok) {
      if (result.error === 'not_found') return status(404, buildErrorResponse('not_found'));
      return respond(result);
    }
    return respond(result);
  })
  .get(
    '/appeals/:appeal_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await getMyVerificationAppeal(authenticatedUser, params.appeal_id as AppealId);
      if (!result.ok) {
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        if (result.error === 'not_found') return status(404, buildErrorResponse('not_found'));
        return respond(result);
      }
      return respond(result);
    },
    { params: t.Object({ appeal_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/appeals/:appeal_id/claim',
    async ({ authenticatedUser, params, authJwt }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await claimApprovedVerificationAppeal(
        authenticatedUser,
        params.appeal_id as AppealId,
        authJwt,
      );
      if (!result.ok) {
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        if (result.error === 'not_found') return status(404, buildErrorResponse('not_found'));
        if (result.error === 'conflict') return status(409, buildErrorResponse('conflict'));
        return respond(result);
      }
      return respond(result, '账号已完成认证');
    },
    { params: t.Object({ appeal_id: t.Numeric({ minimum: 1 }) }) },
  );
