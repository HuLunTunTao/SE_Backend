// 管理员会话管理 service —— 争议取证（查看会话/消息 + 隐藏消息）
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { OrderId, MessageId, ConversationId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { prisma } from '../../../database/db-client';
import { writeLog } from './operation-log.service';
import type { ConversationListItemDto, ConversationMessageDto } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export async function listOrderConversations(
  orderId: OrderId,
  page: PageQuery,
): Promise<Result<Paginated<ConversationListItemDto>, 'internal_error'>> {
  const p = normalizePageQuery(page);

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { itemId: true, buyerId: true, sellerId: true, status: true },
    });
    if (order === null) return { ok: false, error: 'internal_error' };

    // 查询与订单商品关联的、且双方为买卖家的会话
    const [total, conversations] = await Promise.all([
      prisma.conversation.count({
        where: {
          itemId: order.itemId,
          userAId: { in: [order.buyerId, order.sellerId] },
          userBId: { in: [order.buyerId, order.sellerId] },
        },
      }),
      prisma.conversation.findMany({
        where: {
          itemId: order.itemId,
          userAId: { in: [order.buyerId, order.sellerId] },
          userBId: { in: [order.buyerId, order.sellerId] },
        },
        orderBy: { lastMessageAt: 'desc' },
        ...toPrismaPagination(p),
        select: {
          id: true,
          userAId: true,
          userBId: true,
          itemId: true,
          lastMessageAt: true,
          createdAt: true,
          _count: { select: { messages: true } },
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: conversations.map((c) => ({
          conversation_id: c.id,
          order_id: orderId,
          buyer_id: order.buyerId,
          seller_id: order.sellerId,
          message_count: c._count.messages,
          status: 'active',
          created_at: Math.floor(c.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(p, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function listConversationMessages(
  conversationId: ConversationId,
  page: PageQuery,
): Promise<Result<Paginated<ConversationMessageDto>, 'not_found' | 'internal_error'>> {
  const p = normalizePageQuery(page);

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { userAId: true, userBId: true },
    });
    if (conversation === null) return { ok: false, error: 'not_found' };

    const [total, messages] = await Promise.all([
      prisma.message.count({ where: { conversationId } }),
      prisma.message.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
        ...toPrismaPagination(p),
        select: {
          id: true,
          senderId: true,
          kind: true,
          content: true,
          hiddenAt: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: messages.map((m) => ({
          message_id: m.id,
          sender_type:
            m.senderId === conversation.userAId || m.senderId === conversation.userBId
              ? m.senderId === conversation.userAId
                ? ('buyer' as const)
                : ('seller' as const)
              : ('buyer' as const),
          sender_id: m.senderId,
          content: m.content,
          hidden: m.hiddenAt !== null,
          created_at: Math.floor(m.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(p, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function hideMessage(
  actor: AuthenticatedAdmin,
  messageId: MessageId,
  input: { reason?: string },
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const message = await prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, hiddenAt: true },
    });
    if (message === null) return { ok: false, error: 'not_found' };
    if (message.hiddenAt !== null) return { ok: false, error: 'conflict' };

    await prisma.message.update({
      where: { id: messageId },
      data: { hiddenAt: new Date(), hiddenByAdminId: actor.adminId },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'conversation_message_hide',
      targetType: 'message',
      targetId: messageId,
      meta: { reason: input.reason },
    });

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function getOrderForConversationAccess(
  orderId: OrderId,
): Promise<{ itemId: number; buyerId: number; sellerId: number; status: string } | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { itemId: true, buyerId: true, sellerId: true, status: true },
  });
  return order;
}

export async function verifyConversationBelongsToOrder(
  conversationId: ConversationId,
  orderItemId: number,
  orderBuyerId: number,
  orderSellerId: number,
): Promise<boolean> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { itemId: true, userAId: true, userBId: true },
  });
  if (conversation === null) return false;
  return (
    conversation.itemId === orderItemId &&
    (conversation.userAId === orderBuyerId || conversation.userAId === orderSellerId) &&
    (conversation.userBId === orderBuyerId || conversation.userBId === orderSellerId)
  );
}
