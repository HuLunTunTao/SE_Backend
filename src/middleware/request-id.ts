// 请求级 request_id 注入：
//   - 优先使用上游传入的 X-Request-Id（便于网关/前端串联链路），否则生成 `req_<uuid>`
//   - 通过 AsyncLocalStorage 让后续的 logger.info / buildApiResponse 自动带上 request_id
//   - 同步写回响应头 X-Request-Id，方便客户端排错

import { randomUUID } from 'node:crypto';
import { Elysia } from 'elysia';

import { requestContext } from '../utils/logger';

function resolveRequestId(incoming: string | null): string {
  if (incoming !== null && incoming.trim().length > 0) {
    return incoming.trim();
  }
  return `req_${randomUUID()}`;
}

export const requestIdPlugin = new Elysia({ name: 'request-id' }).onRequest(({ request, set }) => {
  const requestId = resolveRequestId(request.headers.get('x-request-id'));
  requestContext.enterWith({ requestId });
  set.headers['x-request-id'] = requestId;
});
