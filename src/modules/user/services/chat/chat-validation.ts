// 站内私信复用工具：会话双端规范化、参与者校验、文本长度上限。
// 不依赖 prisma —— 纯函数，方便单测覆盖。

import type { ConversationId, UserId } from '../../../../utils/ids';

export const MAX_TEXT_LENGTH = 2000;

/**
 * 把一对用户 ID 规范化为 (userAId, userBId)，userAId 始终更小。
 * 写入 Conversation 行前必走这一步——配合 schema 的 (userAId, userBId, itemId) 唯一约束，
 * 同一对 (a,b,item) 不会因为发起方调换而冒出两行。
 */
export function canonicalizePair(a: UserId, b: UserId): { userAId: UserId; userBId: UserId } {
  if (a < b) {
    return { userAId: a, userBId: b };
  }
  return { userAId: b, userBId: a };
}

export interface ConversationParticipants {
  userAId: number;
  userBId: number;
}

/**
 * 判断 actor 是会话的哪一侧。返回 null 表示不是参与者，路由层翻 forbidden。
 */
export function getParticipantSide(
  conversation: ConversationParticipants,
  actorId: UserId,
): 'A' | 'B' | null {
  if (conversation.userAId === actorId) {
    return 'A';
  }
  if (conversation.userBId === actorId) {
    return 'B';
  }
  return null;
}

/**
 * 取出对端 user id。调用方需先通过 getParticipantSide 确认 actor 在会话里。
 */
export function getPeerId(conversation: ConversationParticipants, actorId: UserId): UserId {
  return (conversation.userAId === actorId ? conversation.userBId : conversation.userAId) as UserId;
}

/**
 * 把数字主键标记成 ConversationId。仅用于服务内部把 prisma 返回值升格成品牌类型，
 * 不在路由层使用——路由层用 t.Numeric 后再 `as ConversationId`。
 */
export function asConversationId(id: number): ConversationId {
  return id as ConversationId;
}
