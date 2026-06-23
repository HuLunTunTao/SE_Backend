// AI 会话与消息持久化
//
// spec 第 5.1-5.2 节

import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import { buildPagination, normalizePageQuery, toPrismaPagination } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { getImageUrlMap } from '../../user/services/image.service';

// ─── DTO ─────────────────────────────────────────────────────────────────

export interface AiConversationDto {
  id: number;
  title: string;
  status: string;
  last_message_at: number;
  created_at: number;
  updated_at: number;
}

export interface AiItemCardDto {
  item_id: number;
  name: string;
  price: string;
  cover_image: string | null;
}

export interface AiMessageDto {
  id: number;
  role: string;
  content_markdown: string;
  status: string;
  item_cards?: AiItemCardDto[];
  created_at: number;
}

// ─── 会话 CRUD ───────────────────────────────────────────────────────────

export async function createConversation(
  userId: number,
): Promise<Result<AiConversationDto, 'internal_error'>> {
  try {
    const conv = await prisma.aiConversation.create({
      data: { userId, title: '新对话' },
    });
    return { ok: true, value: toConversationDto(conv) };
  } catch (err) {
    logger.warn({ err }, 'createConversation failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function listConversations(
  userId: number,
  page: number,
  pageSize: number,
): Promise<Result<{ list: AiConversationDto[]; pagination: Pagination }, 'internal_error'>> {
  try {
    const query = normalizePageQuery({ page, pageSize });
    const { skip, take } = toPrismaPagination(query);

    const [convs, total] = await Promise.all([
      prisma.aiConversation.findMany({
        where: { userId, status: 'active' },
        orderBy: { lastMessageAt: 'desc' },
        skip,
        take,
      }),
      prisma.aiConversation.count({ where: { userId, status: 'active' } }),
    ]);

    return {
      ok: true,
      value: {
        list: convs.map(toConversationDto),
        pagination: buildPagination(query, total),
      },
    };
  } catch (err) {
    logger.warn({ err }, 'listConversations failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function getConversation(
  conversationId: number,
  userId: number,
): Promise<Result<AiConversationDto, 'not_found' | 'internal_error'>> {
  try {
    const conv = await prisma.aiConversation.findFirst({
      where: { id: conversationId, userId, status: 'active' },
    });
    if (conv === null) return { ok: false, error: 'not_found' };
    return { ok: true, value: toConversationDto(conv) };
  } catch (err) {
    logger.warn({ err, conversationId }, 'getConversation failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function deleteConversation(
  conversationId: number,
  userId: number,
): Promise<Result<void, 'not_found' | 'internal_error'>> {
  try {
    const conv = await prisma.aiConversation.findFirst({
      where: { id: conversationId, userId, status: 'active' },
      select: { id: true },
    });
    if (conv === null) return { ok: false, error: 'not_found' };

    await prisma.aiConversation.update({
      where: { id: conversationId },
      data: { status: 'deleted', deletedAt: new Date() },
    });
    return { ok: true, value: undefined };
  } catch (err) {
    logger.warn({ err, conversationId }, 'deleteConversation failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 消息 ────────────────────────────────────────────────────────────────

export async function listMessages(
  conversationId: number,
  userId: number,
  page: number,
  pageSize: number,
): Promise<
  Result<{ list: AiMessageDto[]; pagination: Pagination }, 'not_found' | 'internal_error'>
> {
  try {
    const conv = await prisma.aiConversation.findFirst({
      where: { id: conversationId, userId, status: 'active' },
      select: { id: true },
    });
    if (conv === null) return { ok: false, error: 'not_found' };

    const query = normalizePageQuery({ page, pageSize });
    const { skip, take } = toPrismaPagination(query);

    const [msgs, total] = await Promise.all([
      prisma.aiMessage.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
        skip,
        take,
      }),
      prisma.aiMessage.count({ where: { conversationId } }),
    ]);

    // 收集所有 AI 消息引用的商品 ID，批量查库反查卡片数据
    const allItemIds = [...new Set(msgs.flatMap((m) => m.retrievedItemIds ?? []))];
    const cardMap = new Map<number, AiItemCardDto>();
    if (allItemIds.length > 0) {
      try {
        const items = await prisma.item.findMany({
          where: { id: { in: allItemIds } },
          select: { id: true, name: true, price: true, imageIds: true },
        });
        for (const it of items) {
          cardMap.set(it.id, {
            item_id: it.id,
            name: it.name,
            price: (it.price / 100).toFixed(2),
            cover_image: null,
          });
        }

        // 解析封面图 URL（imageId → 公开 URL）
        const coverImageIds = items.flatMap((it) => it.imageIds.slice(0, 1));
        if (coverImageIds.length > 0) {
          try {
            const coverUrlMap = await getImageUrlMap(coverImageIds);
            for (const it of items) {
              const coverId = it.imageIds[0];
              if (coverId !== undefined) {
                const url = coverUrlMap.get(coverId) ?? null;
                const card = cardMap.get(it.id);
                if (card) card.cover_image = url;
              }
            }
          } catch (imgErr) {
            logger.warn(
              { imgErr, conversationId },
              'listMessages cover image URL resolution failed',
            );
          }
        }
      } catch (err) {
        logger.warn({ err, conversationId }, 'listMessages item card lookup failed');
      }
    }

    return {
      ok: true,
      value: {
        list: msgs.map((m) => toMessageDto(m, cardMap)),
        pagination: buildPagination(query, total),
      },
    };
  } catch (err) {
    logger.warn({ err, conversationId }, 'listMessages failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function createUserMessage(
  conversationId: number,
  content: string,
): Promise<Result<AiMessageDto, 'internal_error'>> {
  try {
    const [msg] = await Promise.all([
      prisma.aiMessage.create({
        data: {
          conversationId,
          role: 'user',
          contentMarkdown: content,
          status: 'completed',
        },
      }),
      prisma.aiConversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: new Date() },
      }),
    ]);
    return { ok: true, value: toMessageDto(msg) };
  } catch (err) {
    logger.warn({ err, conversationId }, 'createUserMessage failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function createPendingAssistantMessage(
  conversationId: number,
): Promise<Result<{ id: number }, 'internal_error'>> {
  try {
    const msg = await prisma.aiMessage.create({
      data: {
        conversationId,
        role: 'assistant',
        contentMarkdown: '',
        status: 'pending',
      },
      select: { id: true },
    });
    return { ok: true, value: { id: msg.id } };
  } catch (err) {
    logger.warn({ err, conversationId }, 'createPendingAssistantMessage failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function completeAssistantMessage(
  messageId: number,
  contentMarkdown: string,
  retrievedItemIds: number[],
): Promise<Result<void, 'internal_error'>> {
  try {
    await prisma.aiMessage.update({
      where: { id: messageId },
      data: {
        contentMarkdown,
        status: 'completed',
        retrievedItemIds,
      },
    });
    return { ok: true, value: undefined };
  } catch (err) {
    logger.warn({ err, messageId }, 'completeAssistantMessage failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function failAssistantMessage(
  messageId: number,
  errorCode: string,
): Promise<Result<void, 'internal_error'>> {
  try {
    await prisma.aiMessage.update({
      where: { id: messageId },
      data: { status: 'failed', errorCode },
    });
    return { ok: true, value: undefined };
  } catch (err) {
    logger.warn({ err, messageId }, 'failAssistantMessage failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function updateConversationTitle(
  conversationId: number,
  userInput: string,
): Promise<void> {
  try {
    const title = userInput.slice(0, 20);
    await prisma.aiConversation.update({
      where: { id: conversationId },
      data: { title, lastMessageAt: new Date() },
    });
  } catch (err) {
    logger.warn({ err, conversationId }, 'Failed to update conversation title');
  }
}

export async function touchConversation(conversationId: number): Promise<void> {
  try {
    await prisma.aiConversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    });
  } catch (err) {
    logger.warn({ err, conversationId }, 'touchConversation failed');
  }
}

// ─── 内部 ────────────────────────────────────────────────────────────────

function toConversationDto(c: {
  id: number;
  title: string;
  status: string;
  lastMessageAt: Date;
  createdAt: Date;
  updatedAt: Date;
}): AiConversationDto {
  return {
    id: c.id,
    title: c.title,
    status: c.status,
    last_message_at: Math.floor(c.lastMessageAt.getTime() / 1000),
    created_at: Math.floor(c.createdAt.getTime() / 1000),
    updated_at: Math.floor(c.updatedAt.getTime() / 1000),
  };
}

function toMessageDto(
  m: {
    id: number;
    role: string;
    contentMarkdown: string;
    status: string;
    retrievedItemIds: number[];
    createdAt: Date;
  },
  cardMap?: Map<number, AiItemCardDto>,
): AiMessageDto {
  const itemCards: AiItemCardDto[] = [];
  if (cardMap && m.retrievedItemIds.length > 0) {
    for (const id of m.retrievedItemIds) {
      const card = cardMap.get(id);
      if (card) itemCards.push(card);
    }
  }

  return {
    id: m.id,
    role: m.role,
    content_markdown: m.contentMarkdown,
    status: m.status,
    ...(itemCards.length > 0 ? { item_cards: itemCards } : {}),
    created_at: Math.floor(m.createdAt.getTime() / 1000),
  };
}
