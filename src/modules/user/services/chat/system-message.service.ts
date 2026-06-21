// 系统消息发送服务 —— fire-and-forget，失败不影响主业务。
import { prisma } from '../../../../database/db-client';
import { logger } from '../../../../utils/logger';
import { canonicalizePair } from './chat-validation';
import type { UserId } from '../../../../utils/ids';
import { getSystemEventText, type SystemEvent } from './system-events';
import { emitToUser } from '../../../ws/connection-hub';

export interface SendSystemMessageParams {
  conversationId: number;
  senderId: number;
  systemEvent: SystemEvent;
  orderId?: number;
}

/**
 * 在指定会话中插入系统消息，同时更新 conversation 的 lastMessageAt 和对方未读数。
 * 不返回 Result——写入失败仅记录日志，不影响调用方的主业务。
 */
export async function sendSystemMessage(params: SendSystemMessageParams): Promise<void> {
  const content = getSystemEventText(params.systemEvent);

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: params.conversationId },
      select: { userAId: true, userBId: true },
    });

    if (conversation === null) {
      logger.warn(
        { conversationId: params.conversationId },
        'sendSystemMessage: conversation not found',
      );
      return;
    }

    const peerIsA = conversation.userAId !== params.senderId;
    const unreadUpdate = peerIsA
      ? { unreadCountA: { increment: 1 } }
      : { unreadCountB: { increment: 1 } };

    await prisma.message.create({
      data: {
        conversationId: params.conversationId,
        senderId: params.senderId,
        kind: 'system',
        content,
        systemEvent: params.systemEvent,
        orderId: params.orderId ?? null,
      },
    });

    await prisma.conversation.update({
      where: { id: params.conversationId },
      data: { lastMessageAt: new Date(), ...unreadUpdate },
    });

    // WS 推送:通知对端"该会话有更新"(不带 data,客户端按 conversation_id 自行拉取最新)。
    const peerId = peerIsA ? conversation.userAId : conversation.userBId;
    emitToUser(peerId, { type: 'message', conversation_id: params.conversationId });
  } catch (err) {
    logger.error({ err, ...params }, 'sendSystemMessage failed');
  }
}

/**
 * 查找或创建一个 buyer-seller 或 admin-seller 会话，返回 conversationId。
 * 如果会话不存在，自动创建。
 */
export async function findOrCreateConversation(
  userAId: number,
  userBId: number,
  itemId?: number,
): Promise<number | null> {
  try {
    const pair = canonicalizePair(userAId as UserId, userBId as UserId);

    const existing = await prisma.conversation.findFirst({
      where: {
        userAId: pair.userAId,
        userBId: pair.userBId,
        itemId: itemId ?? null,
      },
      select: { id: true },
    });

    if (existing !== null) return existing.id;

    const created = await prisma.conversation.create({
      data: {
        userAId: pair.userAId,
        userBId: pair.userBId,
        itemId: itemId ?? null,
        lastMessageAt: new Date(),
      },
      select: { id: true },
    });

    return created.id;
  } catch (err) {
    logger.error({ err, userAId, userBId, itemId }, 'findOrCreateConversation failed');
    return null;
  }
}
