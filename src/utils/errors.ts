// Front end input validation error types
export type CheckInputError = 'invalid_username' | 'invalid_password';

// JWT Error types
export type AuthJwtError =
  | 'missing_token'
  | 'invalid_authorization_header'
  | 'invalid_token'
  | 'invalid_subject';

export type ApiErrorCode = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 502;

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
  | 'internal_error'
  | 'wallet_not_found'
  | 'wallet_unavailable'
  | 'insufficient_balance'
  | 'unsupported_media_type'
  | 'payload_too_large'
  | 'ai_test_failed'
  | 'embedding_api_failed'
  | 'ai_provider_unavailable'
  | 'invalid_code'
  | 'wechat_exchange_failed'
  | 'user_banned'
  | 'dev_login_disabled'
  | 'user_not_found'
  | 'invalid_username'
  | 'invalid_password'
  | 'rate_limited'
  | 'content_blocked';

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
  wallet_not_found: {
    code: 404,
    message: 'wallet_not_found',
  },
  wallet_unavailable: {
    code: 409,
    message: 'wallet_unavailable',
  },
  insufficient_balance: {
    code: 409,
    message: 'insufficient_balance',
  },
  unsupported_media_type: {
    code: 415,
    message: 'unsupported_media_type',
  },
  payload_too_large: {
    code: 413,
    message: 'payload_too_large',
  },
  ai_test_failed: {
    code: 502,
    message: 'ai_test_failed',
  },
  embedding_api_failed: {
    code: 502,
    message: 'embedding_api_failed',
  },
  ai_provider_unavailable: {
    code: 502,
    message: 'ai_provider_unavailable',
  },
  invalid_code: {
    code: 400,
    message: 'invalid_code',
  },
  wechat_exchange_failed: {
    code: 401,
    message: 'wechat_exchange_failed',
  },
  user_banned: {
    code: 403,
    message: 'user_banned',
  },
  dev_login_disabled: {
    code: 404,
    message: 'dev_login_disabled',
  },
  user_not_found: {
    code: 404,
    message: 'user_not_found',
  },
  invalid_username: {
    code: 400,
    message: 'invalid_username',
  },
  invalid_password: {
    code: 401,
    message: 'invalid_password',
  },
  rate_limited: {
    code: 429,
    message: 'rate_limited',
  },
  content_blocked: {
    code: 400,
    message: 'content_blocked',
  },
} as const satisfies Record<ApiErrorMessage, ApiErrorDefinition>;
