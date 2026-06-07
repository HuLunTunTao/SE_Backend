import { AsyncLocalStorage } from 'node:async_hooks';
import { pino, type Logger } from 'pino';

import { LOGGER_CONFIG } from '../config/env';

/**
 * 请求级上下文：中间件负责在每个请求入口注入 request_id，
 * 后续任意层级的日志都会自动带上该字段。
 */
interface RequestContext {
  requestId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

/**
 * 根 logger：所有 info/warn/error 日志自动注入 request_id（若处于请求上下文内）；
 * error 日志由 pino 默认带上堆栈。
 */
export const logger: Logger = pino({
  level: LOGGER_CONFIG.level,
  mixin(): Record<string, unknown> {
    const ctx = requestContext.getStore();
    return ctx ? { request_id: ctx.requestId } : {};
  },
});

/**
 * 在一次请求的生命周期内运行 fn，并绑定 request_id 到异步上下文。
 */
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return requestContext.run({ requestId }, fn);
}
