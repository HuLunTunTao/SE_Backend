import { status, t, type ElysiaCustomStatusResponse, type TSchema } from 'elysia';

import {
  apiErrorDefinitions,
  type ApiErrorCode,
  type ApiErrorDefinition,
  type ApiErrorMessage,
} from './errors';
import { requestContext } from './logger';

export const requestIdSchema = t.String({ minLength: 1 });

export const paginationSchema = t.Object({
  page: t.Integer({ minimum: 1 }),
  page_size: t.Integer({ minimum: 1 }),
  total: t.Integer({ minimum: 0 }),
  total_pages: t.Integer({ minimum: 0 }),
});

export const emptyDataSchema = t.Object({});

export type RequestId = typeof requestIdSchema.static;
export type Pagination = typeof paginationSchema.static;
export type EmptyData = typeof emptyDataSchema.static;

export interface ApiResponse<TData> {
  code: number;
  message: string;
  data: TData;
  request_id: RequestId;
}

export interface PaginatedData<TItem> {
  list: TItem[];
  pagination: Pagination;
}

export type PaginatedResponse<TItem> = ApiResponse<PaginatedData<TItem>>;
export type ErrorResponse<
  TCode extends ApiErrorCode = ApiErrorCode,
  TMessage extends ApiErrorMessage = ApiErrorMessage,
> = ApiResponse<EmptyData> & {
  code: TCode;
  message: TMessage;
};

export type CommonServiceError = 'not_found' | 'conflict' | 'internal_error';

export type CommonServiceErrorResponse =
  | ElysiaCustomStatusResponse<404, ErrorResponse<404, 'not_found'>>
  | ElysiaCustomStatusResponse<409, ErrorResponse<409, 'conflict'>>
  | ElysiaCustomStatusResponse<500, ErrorResponse<500, 'internal_error'>>;

export const apiErrorCodeSchema = t.Union([
  t.Literal(400),
  t.Literal(401),
  t.Literal(403),
  t.Literal(404),
  t.Literal(409),
  t.Literal(429),
  t.Literal(500),
]);

export const apiErrorMessageSchema = t.Union([
  t.Literal('invalid_params'),
  t.Literal('email_required'),
  t.Literal('email_domain_not_allowed'),
  t.Literal('email_identity_format_not_allowed'),
  t.Literal('email_already_verified'),
  t.Literal('email_already_bound'),
  t.Literal('email_rate_limited'),
  t.Literal('email_send_failed'),
  t.Literal('altcha_disabled'),
  t.Literal('altcha_expired'),
  t.Literal('altcha_invalid'),
  t.Literal('altcha_rate_limited'),
  t.Literal('altcha_replayed'),
  t.Literal('unauthorized'),
  t.Literal('forbidden'),
  t.Literal('not_found'),
  t.Literal('conflict'),
  t.Literal('content_blocked'),
  t.Literal('internal_error'),
]);

export function createApiResponseSchema<TDataSchema extends TSchema>(
  dataSchema: TDataSchema,
): ReturnType<typeof t.Object> {
  return t.Object({
    code: t.Integer(),
    message: t.String(),
    data: dataSchema,
    request_id: requestIdSchema,
  });
}

export function createPaginatedResponseSchema<TItemSchema extends TSchema>(
  itemSchema: TItemSchema,
): ReturnType<typeof t.Object> {
  return createApiResponseSchema(
    t.Object({
      list: t.Array(itemSchema),
      pagination: paginationSchema,
    }),
  );
}

export function createErrorResponseSchema(
  definition?: Partial<ApiErrorDefinition>,
): ReturnType<typeof t.Object> {
  return t.Object({
    code: definition?.code === undefined ? apiErrorCodeSchema : t.Literal(definition.code),
    message:
      definition?.message === undefined ? apiErrorMessageSchema : t.Literal(definition.message),
    data: emptyDataSchema,
    request_id: requestIdSchema,
  });
}

export function buildApiResponse<TData, TMessage extends string, TCode extends number>(
  data: TData,
  message: TMessage,
  code: TCode,
): ApiResponse<TData> & { code: TCode; message: TMessage };
export function buildApiResponse<TData, TMessage extends string>(
  data: TData,
  message: TMessage,
): ApiResponse<TData> & { code: 200; message: TMessage };
export function buildApiResponse<TData>(
  data: TData,
): ApiResponse<TData> & { code: 200; message: 'ok' };
export function buildApiResponse<TData>(
  data: TData,
  message = 'ok',
  code = 200,
): ApiResponse<TData> {
  return {
    code,
    message,
    data,
    request_id: getRequestId(),
  };
}

export function buildEmptyApiResponse<TMessage extends string, TCode extends number>(
  message: TMessage,
  code: TCode,
): ApiResponse<EmptyData> & { code: TCode; message: TMessage };
export function buildEmptyApiResponse<TMessage extends string>(
  message: TMessage,
): ApiResponse<EmptyData> & { code: 200; message: TMessage };
export function buildEmptyApiResponse(): ApiResponse<EmptyData> & { code: 200; message: 'ok' };
export function buildEmptyApiResponse(message = 'ok', code = 200): ApiResponse<EmptyData> {
  return buildApiResponse({}, message, code);
}

export function buildErrorResponse(code: 400): ErrorResponse<400, 'invalid_params'>;
export function buildErrorResponse(code: 401): ErrorResponse<401, 'unauthorized'>;
export function buildErrorResponse(code: 403): ErrorResponse<403, 'forbidden'>;
export function buildErrorResponse(code: 404): ErrorResponse<404, 'not_found'>;
export function buildErrorResponse(code: 409): ErrorResponse<409, 'conflict'>;
export function buildErrorResponse(code: 413): ErrorResponse<413, 'payload_too_large'>;
export function buildErrorResponse(code: 415): ErrorResponse<415, 'unsupported_media_type'>;
export function buildErrorResponse(code: 429): ErrorResponse<429, 'altcha_rate_limited'>;
export function buildErrorResponse(code: 500): ErrorResponse<500, 'internal_error'>;
export function buildErrorResponse(code: 502): ErrorResponse<502, 'ai_test_failed'>;
export function buildErrorResponse(message: 'invalid_params'): ErrorResponse<400, 'invalid_params'>;
export function buildErrorResponse(
  message: 'content_blocked',
): ErrorResponse<400, 'content_blocked'>;
export function buildErrorResponse(message: 'unauthorized'): ErrorResponse<401, 'unauthorized'>;
export function buildErrorResponse(message: 'forbidden'): ErrorResponse<403, 'forbidden'>;
export function buildErrorResponse(message: 'not_found'): ErrorResponse<404, 'not_found'>;
export function buildErrorResponse(message: 'conflict'): ErrorResponse<409, 'conflict'>;
export function buildErrorResponse(message: 'internal_error'): ErrorResponse<500, 'internal_error'>;
export function buildErrorResponse(
  message: 'payload_too_large',
): ErrorResponse<413, 'payload_too_large'>;
export function buildErrorResponse(
  message: 'unsupported_media_type',
): ErrorResponse<415, 'unsupported_media_type'>;
export function buildErrorResponse(message: 'ai_test_failed'): ErrorResponse<502, 'ai_test_failed'>;
export function buildErrorResponse(code: ApiErrorCode): ErrorResponse;
export function buildErrorResponse(definition: {
  code: 400;
  message: 'invalid_params';
}): ErrorResponse<400, 'invalid_params'>;
export function buildErrorResponse(definition: {
  code: 401;
  message: 'unauthorized';
}): ErrorResponse<401, 'unauthorized'>;
export function buildErrorResponse(definition: {
  code: 403;
  message: 'forbidden';
}): ErrorResponse<403, 'forbidden'>;
export function buildErrorResponse(definition: {
  code: 404;
  message: 'not_found';
}): ErrorResponse<404, 'not_found'>;
export function buildErrorResponse(definition: {
  code: 409;
  message: 'conflict';
}): ErrorResponse<409, 'conflict'>;
export function buildErrorResponse(definition: {
  code: 500;
  message: 'internal_error';
}): ErrorResponse<500, 'internal_error'>;
export function buildErrorResponse(definition: {
  code: 502;
  message: 'ai_test_failed';
}): ErrorResponse<502, 'ai_test_failed'>;
export function buildErrorResponse(message: ApiErrorMessage): ErrorResponse;
export function buildErrorResponse(
  codeOrMessage: ApiErrorCode | ApiErrorMessage | ApiErrorDefinition,
): ErrorResponse {
  if (typeof codeOrMessage === 'object') {
    return buildEmptyApiResponse(codeOrMessage.message, codeOrMessage.code) as ErrorResponse;
  }

  if (typeof codeOrMessage === 'number') {
    return buildEmptyApiResponse(
      getErrorMessageByCode(codeOrMessage),
      codeOrMessage,
    ) as ErrorResponse;
  }

  const definition = apiErrorDefinitions[codeOrMessage];
  return buildEmptyApiResponse(definition.message, definition.code) as ErrorResponse;
}

export function buildServiceErrorResponse(error: CommonServiceError): CommonServiceErrorResponse {
  switch (error) {
    case 'not_found':
      return status(404, buildErrorResponse('not_found'));
    case 'conflict':
      return status(409, buildErrorResponse('conflict'));
    case 'internal_error':
      return status(500, buildErrorResponse('internal_error'));
    default:
      return status(500, buildErrorResponse('internal_error'));
  }
}

export function buildPaginatedResponse<TItem>(
  list: TItem[],
  pagination: Pagination,
  message = 'ok',
  code = 200,
): PaginatedResponse<TItem> {
  return buildApiResponse(
    {
      list,
      pagination,
    },
    message,
    code,
  );
}

export const errorResponseSchemas = {
  invalid_params: createErrorResponseSchema(apiErrorDefinitions.invalid_params),
  email_required: createErrorResponseSchema(apiErrorDefinitions.email_required),
  email_domain_not_allowed: createErrorResponseSchema(apiErrorDefinitions.email_domain_not_allowed),
  email_identity_format_not_allowed: createErrorResponseSchema(
    apiErrorDefinitions.email_identity_format_not_allowed,
  ),
  email_already_verified: createErrorResponseSchema(apiErrorDefinitions.email_already_verified),
  email_already_bound: createErrorResponseSchema(apiErrorDefinitions.email_already_bound),
  email_rate_limited: createErrorResponseSchema(apiErrorDefinitions.email_rate_limited),
  email_send_failed: createErrorResponseSchema(apiErrorDefinitions.email_send_failed),
  altcha_disabled: createErrorResponseSchema(apiErrorDefinitions.altcha_disabled),
  altcha_expired: createErrorResponseSchema(apiErrorDefinitions.altcha_expired),
  altcha_invalid: createErrorResponseSchema(apiErrorDefinitions.altcha_invalid),
  altcha_rate_limited: createErrorResponseSchema(apiErrorDefinitions.altcha_rate_limited),
  altcha_replayed: createErrorResponseSchema(apiErrorDefinitions.altcha_replayed),
  unauthorized: createErrorResponseSchema(apiErrorDefinitions.unauthorized),
  forbidden: createErrorResponseSchema(apiErrorDefinitions.forbidden),
  not_found: createErrorResponseSchema(apiErrorDefinitions.not_found),
  conflict: createErrorResponseSchema(apiErrorDefinitions.conflict),
  internal_error: createErrorResponseSchema(apiErrorDefinitions.internal_error),
  content_blocked: createErrorResponseSchema(apiErrorDefinitions.content_blocked),
} as const;

function getRequestId(): RequestId {
  return requestContext.getStore()?.requestId ?? 'req_unknown';
}

function getErrorMessageByCode(code: ApiErrorCode): ApiErrorMessage {
  switch (code) {
    case 400:
      return 'invalid_params';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 413:
      return 'payload_too_large';
    case 415:
      return 'unsupported_media_type';
    case 429:
      return 'altcha_rate_limited';
    case 500:
      return 'internal_error';
    case 502:
      return 'ai_test_failed';
  }
}
