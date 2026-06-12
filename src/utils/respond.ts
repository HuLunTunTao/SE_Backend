import { status, type ElysiaCustomStatusResponse } from 'elysia';

import type { ApiErrorCode, ApiErrorMessage } from './errors';
import { apiErrorDefinitions } from './errors';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
  type ApiResponse,
  type EmptyData,
  type ErrorResponse,
} from './api-response';
import type { Result } from './result';

export type RespondOverrides = Record<string, number>;

export interface RespondOptions {
  overrides?: RespondOverrides;
  message?: string;
}

function resolveError(
  error: string,
  overrides?: RespondOverrides,
): ElysiaCustomStatusResponse<number, ErrorResponse> {
  const overrideCode = overrides?.[error];
  if (overrideCode !== undefined) {
    return status(overrideCode, buildErrorResponse(overrideCode as ApiErrorCode));
  }

  const def = apiErrorDefinitions[error as ApiErrorMessage];
  if (def) {
    return status(
      def.code,
      buildErrorResponse(def.message),
    ) as unknown as ElysiaCustomStatusResponse<number, ErrorResponse>;
  }

  return status(500, buildErrorResponse('internal_error')) as unknown as ElysiaCustomStatusResponse<
    number,
    ErrorResponse
  >;
}

function parseOptions(options?: RespondOptions | string): RespondOptions {
  if (typeof options === 'string') {
    return { message: options };
  }
  return options ?? {};
}

/**
 * 将 Result<T, string> 映射为 Elysia HTTP 响应。
 *
 * 错误映射优先级：options.overrides → apiErrorDefinitions → 500 fallback。
 * 支持通过 options.message 自定义成功消息。
 *
 * @example
 * // 默认映射
 * return respond(result);
 *
 * @example
 * // 自定义覆盖 + 成功消息
 * return respond(result, { overrides: { wallet_not_found: 409 }, message: '支付成功' });
 *
 * @example
 * // 仅成功消息
 * return respond(result, '下单成功');
 */
export function respond<T, TMessage extends string>(
  result: Result<T, string>,
  options?: RespondOptions | string,
): ElysiaCustomStatusResponse<200, ApiResponse<T> & { code: 200; message: TMessage | 'ok' }> {
  const opts = parseOptions(options);

  if (result.ok) {
    return status(200, buildApiResponse(result.value, (opts.message ?? 'ok') as TMessage | 'ok'));
  }

  return resolveError(result.error, opts.overrides) as never;
}

/**
 * 将 Result<void, string> 映射为 Elysia HTTP 响应（data 为空对象）。
 *
 * @example
 * return respondEmpty(result);
 * return respondEmpty(result, '操作成功');
 */
export function respondEmpty<TMessage extends string>(
  result: Result<unknown, string>,
  options?: RespondOptions | string,
): ElysiaCustomStatusResponse<
  200,
  ApiResponse<EmptyData> & { code: 200; message: TMessage | 'ok' }
> {
  const opts = parseOptions(options);

  if (result.ok) {
    return status(200, buildEmptyApiResponse((opts.message ?? 'ok') as TMessage | 'ok'));
  }

  return resolveError(result.error, opts.overrides) as never;
}
