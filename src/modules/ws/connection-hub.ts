// WebSocket 连接中心(进程内单例)。
//
// 维护 userId → 该用户当前所有 WS 连接(一个用户可能多端/多标签)。
// 业务侧产生新消息/通知后调用 emitToUser() 即时推送,fire-and-forget,绝不影响主业务。
//
// 单实例部署足够;若将来后端水平扩展为多实例,需把这里换成
// Redis pub/sub 或 PostgreSQL LISTEN/NOTIFY 做跨实例广播。
import { logger } from '../../utils/logger';

/** 只依赖最小 WS 能力,避免耦合 Elysia 的泛型类型。 */
export interface WsLike {
  send: (data: string) => unknown;
  close: (code?: number, reason?: string) => unknown;
}

/** 服务端 → 客户端推送事件。 */
export type ServerEvent =
  | { type: 'message'; conversation_id: number; data?: unknown }
  | { type: 'notification' }
  | { type: 'pong' };

const connectionsByUser = new Map<number, Set<WsLike>>();
const userByConnection = new WeakMap<WsLike, number>();

export function registerConnection(userId: number, ws: WsLike): void {
  let set = connectionsByUser.get(userId);
  if (set === undefined) {
    set = new Set<WsLike>();
    connectionsByUser.set(userId, set);
  }
  set.add(ws);
  userByConnection.set(ws, userId);
}

/** 连接关闭时调用,按 ws 反查 userId 清理(close 回调拿不到 userId 时用)。 */
export function unregisterConnection(ws: WsLike): void {
  const userId = userByConnection.get(ws);
  if (userId === undefined) return;
  userByConnection.delete(ws);
  const set = connectionsByUser.get(userId);
  if (set === undefined) return;
  set.delete(ws);
  if (set.size === 0) connectionsByUser.delete(userId);
}

/** 向某用户的所有连接推送事件;失败仅记日志,不抛。 */
export function emitToUser(userId: number, event: ServerEvent): void {
  const set = connectionsByUser.get(userId);
  if (set === undefined || set.size === 0) return;
  const payload = JSON.stringify(event);
  for (const ws of set) {
    try {
      ws.send(payload);
    } catch (err) {
      logger.warn({ err, userId, eventType: event.type }, 'ws emitToUser send failed');
    }
  }
}
