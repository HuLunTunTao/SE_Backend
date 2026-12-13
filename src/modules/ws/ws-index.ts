// 用户消息实时推送 WebSocket 端点。
// 对外路径:wss://<host>/api/v1/ws(本实例无 prefix,挂载在 /api/v1 应用下)。
//
// 握手鉴权:从 query ?token=<JWT> 校验(小程序/H5 都能传 query);校验失败直接关闭连接。
// 连接管理与推送见 connection-hub.ts。本通道以服务端单向推送为主,客户端仅发心跳 ping。
import { Elysia, t } from 'elysia';

import { authJwtPlugin } from '../../middleware/auth-shared';
import { logger } from '../../utils/logger';
import { registerConnection, unregisterConnection } from './connection-hub';

const WS_CLOSE_UNAUTHORIZED = 4001;

export const wsApp = new Elysia().use(authJwtPlugin).ws('/ws', {
  query: t.Object({ token: t.Optional(t.String()) }),
  async open(ws) {
    // 注意:不要打印完整 URL / token(token 在 query 里,避免进日志)。
    // 鉴权只要求"有效 JWT + 合法 userId";不限角色——WS 仅向该 userId 投递
    // 服务端为其产生的事件(发给他的消息/通知),不存在越权;具体动作权限由 HTTP 层把关。
    const payload = await ws.data.authJwt.verify(ws.data.query.token);
    if (payload === false) {
      ws.raw.close(WS_CLOSE_UNAUTHORIZED, 'unauthorized');
      return;
    }
    const userId = Number(payload.sub);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      ws.raw.close(WS_CLOSE_UNAUTHORIZED, 'unauthorized');
      return;
    }
    // 用底层 Bun socket(ws.raw)作为稳定身份:open/close 回调间标识一致,
    // 且 send 走原始通道(直接发预先 stringify 的 JSON,绕过响应校验)。
    registerConnection(userId, ws.raw);
    logger.info({ userId }, 'ws connection opened');
  },
  message(ws, message) {
    // 仅处理心跳;其余消息忽略(单向推送通道)。
    try {
      const parsed: unknown = typeof message === 'string' ? JSON.parse(message) : message;
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        (parsed as { type?: unknown }).type === 'ping'
      ) {
        ws.raw.send(JSON.stringify({ type: 'pong' }));
      }
    } catch {
      // 忽略非法消息
    }
  },
  close(ws) {
    unregisterConnection(ws.raw);
  },
});

export default wsApp;
