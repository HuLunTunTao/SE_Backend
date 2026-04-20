import { t, type TSchema } from 'elysia';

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
export type ErrorResponse = ApiResponse<EmptyData>;

export const apiErrorCodeSchema = t.Union([
  t.Literal(400),
  t.Literal(401),
  t.Literal(403),
  t.Literal(404),
  t.Literal(409),
  t.Literal(500),
]);

export const apiErrorMessageSchema = t.Union([
  t.Literal('invalid_params'),
  t.Literal('unauthorized'),
  t.Literal('forbidden'),
  t.Literal('not_found'),
  t.Literal('conflict'),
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

export function buildEmptyApiResponse(message = 'ok', code = 200): ApiResponse<EmptyData> {
  return buildApiResponse({}, message, code);
}

export function buildErrorResponse(
  codeOrMessage: ApiErrorCode | ApiErrorMessage | ApiErrorDefinition,
): ErrorResponse {
  if (typeof codeOrMessage === 'object') {
    return buildEmptyApiResponse(codeOrMessage.message, codeOrMessage.code);
  }

  if (typeof codeOrMessage === 'number') {
    return buildEmptyApiResponse(getErrorMessageByCode(codeOrMessage), codeOrMessage);
  }

  const definition = apiErrorDefinitions[codeOrMessage];
  return buildEmptyApiResponse(definition.message, definition.code);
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
  unauthorized: createErrorResponseSchema(apiErrorDefinitions.unauthorized),
  forbidden: createErrorResponseSchema(apiErrorDefinitions.forbidden),
  not_found: createErrorResponseSchema(apiErrorDefinitions.not_found),
  conflict: createErrorResponseSchema(apiErrorDefinitions.conflict),
  internal_error: createErrorResponseSchema(apiErrorDefinitions.internal_error),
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
    case 500:
      return 'internal_error';
  }
}
