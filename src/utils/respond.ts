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

/**
 * 为 ApiErrorCode 字面量构建 HTTP 错误响应。
 *
 * Elysia 的 status() 返回类型依赖于 code 的字面量类型。switch 将 ApiErrorCode
 * 联合类型收窄为每个分支的字面量，TypeScript 可正确推断返回类型。
 * 这是「穷举的 switch + 每分支显式标注」模式，不含 as unknown as 绕过。
 */
function buildStatus(
  code: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 502,
  message?: ApiErrorMessage,
): ElysiaCustomStatusResponse<number, ErrorResponse> {
  const msg = message ?? getDefaultMessage(code);
  // Elysia status() 的每个字面量分支返回不同精确类型，统一 as 到通用类型
  switch (code) {
    case 400:
      return status(
        400,
        buildErrorResponse(
          msg as
            | 'invalid_params'
            | 'content_blocked'
            | 'email_required'
            | 'email_domain_not_allowed'
            | 'email_identity_format_not_allowed'
            | 'altcha_expired'
            | 'altcha_invalid'
            | 'invalid_code'
            | 'invalid_username',
        ),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 401:
      return status(
        401,
        buildErrorResponse(msg as 'unauthorized' | 'wechat_exchange_failed' | 'invalid_password'),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 403:
      return status(
        403,
        buildErrorResponse(msg as 'forbidden' | 'user_banned'),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 404:
      return status(
        404,
        buildErrorResponse(
          msg as
            | 'not_found'
            | 'user_not_found'
            | 'wallet_not_found'
            | 'altcha_disabled'
            | 'dev_login_disabled',
        ),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 409:
      return status(
        409,
        buildErrorResponse(
          msg as
            | 'conflict'
            | 'email_already_verified'
            | 'email_already_bound'
            | 'email_rate_limited'
            | 'altcha_replayed'
            | 'wallet_unavailable'
            | 'insufficient_balance',
        ),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 413:
      return status(
        413,
        buildErrorResponse(msg as 'payload_too_large'),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 415:
      return status(
        415,
        buildErrorResponse(msg as 'unsupported_media_type'),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 429:
      return status(
        429,
        buildErrorResponse(msg as 'altcha_rate_limited' | 'rate_limited'),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 500:
      return status(
        500,
        buildErrorResponse(msg as 'internal_error' | 'email_send_failed'),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
    case 502:
      return status(
        502,
        buildErrorResponse(
          msg as 'ai_test_failed' | 'embedding_api_failed' | 'ai_provider_unavailable',
        ),
      ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
  }
}

function getDefaultMessage(code: ApiErrorCode): ApiErrorMessage {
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

function resolveError(
  error: string,
  overrides?: RespondOverrides,
): ElysiaCustomStatusResponse<number, ErrorResponse> {
  const overrideCode = overrides?.[error];
  if (overrideCode !== undefined) {
    // override 已显式指定 HTTP 状态码，直接据此构造响应体，保留原始错误字符串作为 message。
    // 不走 buildStatus / apiErrorDefinitions 查表，原因有二：
    //  1. 否则 message 会回退成该状态码的默认值（如 409 → 'conflict'），
    //     前端会把 insufficient_balance 误判为状态冲突；
    //  2. 部分 override 的 error（如 ai_provider_unavailable）并未注册在 apiErrorDefinitions，
    //     查表会读到 undefined 而抛错。
    // 这样 body.code 与 HTTP 状态码一致，且对未注册的 error 字符串也安全。
    return status(
      overrideCode,
      buildEmptyApiResponse(error, overrideCode),
    ) as ElysiaCustomStatusResponse<number, ErrorResponse>;
  }

  const def = apiErrorDefinitions[error as ApiErrorMessage];
  if (def) {
    return buildStatus(def.code, def.message);
  }

  return buildStatus(500);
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
 * return respond(result);
 * @example
 * return respond(result, { overrides: { wallet_not_found: 409 }, message: '支付成功' });
 * @example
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

  // resolveError 总是返回 4xx/5xx 错误，与 success 分支的 200 类型不兼容。
  // as never 告知 TypeScript：此分支永远不会走 success 路径。
  return resolveError(result.error, opts.overrides) as never;
}

/**
 * 将 Result<void, string> 映射为 Elysia HTTP 响应（data 为空对象）。
 *
 * @example
 * return respondEmpty(result);
 * @example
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
