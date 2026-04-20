// Front end input validation error types
export type CheckInputError = 'invalid_username' | 'invalid_password';

// JWT Error types
export type AuthJwtError =
  | 'missing_token'
  | 'invalid_authorization_header'
  | 'invalid_token'
  | 'invalid_subject';

export type ApiErrorCode = 400 | 401 | 403 | 404 | 409 | 500;

export type ApiErrorMessage =
  | 'invalid_params'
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
