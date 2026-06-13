/**
 * ALTCHA proof-of-work verification for Elysia routes.
 *
 * Provides `requireAltchaProof(purpose)` — a `beforeHandle` factory
 * that validates and consumes an ALTCHA proof_token from the request body.
 *
 * ## Usage
 *
 *   import { requireAltchaProof } from '../../altcha/altcha.plugin';
 *
 *   .post('/send-code', handler, {
 *     beforeHandle: requireAltchaProof('email_verification'),
 *     body: t.Object({ email: t.String(), proof_token: t.String() }),
 *   })
 */

import { consumeAltchaProof, type AltchaPurpose } from './altcha.service';
import { buildErrorResponse } from '../../utils/api-response';
import type { AuthenticatedUser } from '../../middleware/auth-user';

// HTTP status codes for altcha errors — must match apiErrorDefinitions in errors.ts
const ALTCHA_HTTP_STATUS: Record<string, number> = {
  altcha_disabled: 404,
  altcha_expired: 400,
  altcha_invalid: 400,
  altcha_rate_limited: 429,
  altcha_replayed: 409,
  forbidden: 403,
  internal_error: 500,
};

interface AltchaGuardContext {
  readonly authenticatedUser?: AuthenticatedUser;
  body: unknown;
  set: {
    status?: number | string;
  };
}

/**
 * Returns a `beforeHandle` callback that validates and consumes an
 * ALTCHA proof_token for the given purpose.
 */
export function requireAltchaProof(purpose: AltchaPurpose) {
  return (ctx: AltchaGuardContext): ReturnType<typeof buildErrorResponse> | undefined => {
    const user = ctx.authenticatedUser;
    if (user === undefined) {
      ctx.set.status = 401;
      return buildErrorResponse('unauthorized');
    }

    const body = ctx.body as Record<string, unknown> | null | undefined;
    const token = typeof body?.['proof_token'] === 'string' ? body['proof_token'] : '';

    const result = consumeAltchaProof(user, purpose, token);
    if (result.ok) return;

    ctx.set.status = ALTCHA_HTTP_STATUS[result.error] ?? 500;
    return buildErrorResponse(result.error);
  };
}
