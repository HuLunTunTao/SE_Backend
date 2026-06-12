// Front end input validation error types
export type CheckInputError = 'invalid_username' | 'invalid_password';

// JWT Error types
export type AuthJwtError =
  | 'missing_token'
  | 'invalid_authorization_header'
  | 'invalid_token'
  | 'invalid_subject';

export type ApiErrorCode = 400 | 401 | 403 | 404 | 409 | 429 | 500;

export type ApiErrorMessage =
  | 'invalid_params'
  | 'email_required'
  | 'email_domain_not_allowed'
  | 'email_identity_format_not_allowed'
  | 'email_already_verified'
  | 'email_already_bound'
  | 'email_rate_limited'
  | 'email_send_failed'
  | 'altcha_disabled'
  | 'altcha_expired'
  | 'altcha_invalid'
  | 'altcha_rate_limited'
  | 'altcha_replayed'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'internal_error';

export interface ApiErrorDefinition {
  code: ApiErrorCode;
  message: ApiErrorMessage;
}

export const apiErrorDefinitions = {
  invalid_params: {
    code: 400,
    message: 'invalid_params',
  },
  email_required: {
    code: 400,
    message: 'email_required',
  },
  email_domain_not_allowed: {
    code: 400,
    message: 'email_domain_not_allowed',
  },
  email_identity_format_not_allowed: {
    code: 400,
    message: 'email_identity_format_not_allowed',
  },
  email_already_verified: {
    code: 409,
    message: 'email_already_verified',
  },
  email_already_bound: {
    code: 409,
    message: 'email_already_bound',
  },
  email_rate_limited: {
    code: 409,
    message: 'email_rate_limited',
  },
  email_send_failed: {
    code: 500,
    message: 'email_send_failed',
  },
  altcha_disabled: {
    code: 404,
    message: 'altcha_disabled',
  },
  altcha_expired: {
    code: 400,
    message: 'altcha_expired',
  },
  altcha_invalid: {
    code: 400,
    message: 'altcha_invalid',
  },
  altcha_rate_limited: {
    code: 429,
    message: 'altcha_rate_limited',
  },
  altcha_replayed: {
    code: 409,
    message: 'altcha_replayed',
  },
  unauthorized: {
    code: 401,
    message: 'unauthorized',
  },
  forbidden: {
    code: 403,
    message: 'forbidden',
  },
  not_found: {
    code: 404,
    message: 'not_found',
  },
  conflict: {
    code: 409,
    message: 'conflict',
  },
  internal_error: {
    code: 500,
    message: 'internal_error',
  },
} as const satisfies Record<ApiErrorMessage, ApiErrorDefinition>;
