// 站内私信消息 service —— 发送 / 列出历史。
//
// 设计取舍：
//   - 发送走 ensureUserCanWrite —— 游客 / 封禁用户被拒（forbidden）。
//   - kind=text 必须带 content 且非空、≤ MAX_TEXT_LENGTH；image 必须带 image_id 且本人上传。
//   - 写入和"更新会话最后一条 / 对端未读 +1"必须在同一事务，避免列表预览错位或未读丢更。
//   - 列表用偏移分页（沿用项目现有 PageQuery / buildPaginatedResponse），按 createdAt DESC 取最新一页。
//     已知缺陷：边界期间新消息插入会引起重复/缺失，由前端去重；接口文档已注明。

import { prisma } from '../../../../database/db-client';
import type { AuthenticatedUser } from '../../../../middleware/auth-user';
import type { ConversationId } from '../../../../utils/ids';
import { logger } from '../../../../utils/logger';
import { buildPagination, toPrismaPagination, type PageQuery } from '../../../../utils/pagination';
import type { Pagination } from '../../../../utils/api-response';
import type { Result } from '../../../../utils/result';
import { toUnixSeconds } from '../../../../utils/time';

import { getParticipantSide, MAX_TEXT_LENGTH } from './chat-validation';
import type { MessageDto, SendMessageInput } from './dto';
import { ensureUserCanWrite } from '../user-write-guard.service';
import { emitToUser } from '../../../ws/connection-hub';

export type SendMessageError = 'invalid_params' | 'forbidden' | 'not_found' | 'internal_error';

export type ListMessagesError = 'forbidden' | 'not_found' | 'internal_error';

// ─── 发送 ───────────────────────────────────────────────────────────

export async function sendMessage(
  actor: AuthenticatedUser,
  conversationId: ConversationId,
  input: SendMessageInput,
): Promise<Result<MessageDto, SendMessageError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  const validated = validateSendInput(input);
  if (!validated.ok) {
    return validated;
  }

  try {
    let peerId: number | null = null;
    const result = await prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: { id: true, userAId: true, userBId: true },
      });
      if (conversation === null) {
        return { ok: false, error: 'not_found' } as const;
      }
      const side = getParticipantSide(conversation, actor.userId);
      if (side === null) {
        return { ok: false, error: 'forbidden' } as const;
      }

      // image 必须由发送者本人上传，避免借图（拿别人 image_id 当自己的转发）。
      if (validated.value.kind === 'image') {
        const image = await tx.image.findUnique({
          where: { id: validated.value.imageId },
          select: { id: true, uploaderId: true, deletedAt: true },
        });
        if (image?.uploaderId !== actor.userId || image.deletedAt !== null) {
          return { ok: false, error: 'forbidden' } as const;
        }
      }

      const created = await tx.message.create({
        data: {
          conversationId,
          senderId: actor.userId,
          kind: validated.value.kind,
          content: validated.value.kind === 'text' ? validated.value.content : null,
          imageId: validated.value.kind === 'image' ? validated.value.imageId : null,
        },
        select: {
          id: true,
          conversationId: true,
          senderId: true,
          kind: true,
          content: true,
          imageId: true,
          image: { select: { url: true, deletedAt: true } },
          systemEvent: true,
          orderId: true,
          createdAt: true,
        },
      });

      // 对端未读 +1，更新最后一条引用与时间。
      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageAt: created.createdAt,
          lastMessageId: created.id,
          ...(side === 'A'
            ? { unreadCountB: { increment: 1 } }
            : { unreadCountA: { increment: 1 } }),
        },
      });

      // 记录对端 userId，事务提交后用于 WS 推送。
      peerId = side === 'A' ? conversation.userBId : conversation.userAId;

      return {
        ok: true,
        value: messageRowToDto(created),
      } as const;
    });

    // 事务成功提交后再推送(失败/回滚则不推);fire-and-forget,不影响返回。
    if (result.ok && peerId !== null) {
      emitToUser(peerId, {
        type: 'message',
        conversation_id: Number(conversationId),
        data: result.value,
      });
    }
    return result;
  } catch (err) {
    logger.error({ err, conversationId, userId: actor.userId }, 'sendMessage failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 历史分页 ───────────────────────────────────────────────────────

export async function listMessages(
  actor: AuthenticatedUser,
  conversationId: ConversationId,
  page: PageQuery,
): Promise<Result<{ list: MessageDto[]; pagination: Pagination }, ListMessagesError>> {
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, userAId: true, userBId: true },
    });
    if (conversation === null) {
      return { ok: false, error: 'not_found' };
    }
    if (getParticipantSide(conversation, actor.userId) === null) {
      return { ok: false, error: 'forbidden' };
    }

    const { skip, take } = toPrismaPagination(page);
    const [rows, total] = await Promise.all([
      prisma.message.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          conversationId: true,
          senderId: true,
          kind: true,
          content: true,
          imageId: true,
          image: { select: { url: true, deletedAt: true } },
          systemEvent: true,
          orderId: true,
          createdAt: true,
        },
      }),
      prisma.message.count({ where: { conversationId } }),
    ]);

    return {
      ok: true,
      value: {
        list: rows.map(messageRowToDto),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, conversationId, userId: actor.userId }, 'listMessages failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 内部 helper ────────────────────────────────────────────────────

type ValidatedInput = { kind: 'text'; content: string } | { kind: 'image'; imageId: number };

function validateSendInput(input: SendMessageInput): Result<ValidatedInput, 'invalid_params'> {
  if (input.kind === 'text') {
    if (input.image_id !== undefined) {
      return { ok: false, error: 'invalid_params' };
    }
    const content = (input.content ?? '').trim();
    if (content.length === 0 || content.length > MAX_TEXT_LENGTH) {
      return { ok: false, error: 'invalid_params' };
    }
    return { ok: true, value: { kind: 'text', content } };
  }
  if (input.kind === 'image') {
    if (input.content !== undefined) {
      return { ok: false, error: 'invalid_params' };
    }
    if (input.image_id === undefined || !Number.isInteger(input.image_id) || input.image_id <= 0) {
      return { ok: false, error: 'invalid_params' };
    }
    return { ok: true, value: { kind: 'image', imageId: input.image_id } };
  }
  return { ok: false, error: 'invalid_params' };
}

interface MessageRow {
  id: number;
  conversationId: number;
  senderId: number;
  kind: 'text' | 'image' | 'system';
  content: string | null;
  imageId: number | null;
  image: { url: string; deletedAt: Date | null } | null;
  systemEvent: string | null;
  orderId: number | null;
  createdAt: Date;
}

function messageRowToDto(row: MessageRow): MessageDto {
  return {
    message_id: row.id,
    conversation_id: row.conversationId,
    sender_id: row.senderId,
    kind: row.kind,
    content: row.kind === 'text' || row.kind === 'system' ? row.content : null,
    image_url:
      row.kind === 'image' && row.imageId !== null && row.image?.deletedAt === null
        ? row.image.url
        : null,
    system_event: row.systemEvent,
    order_id: row.orderId,
    created_at: toUnixSeconds(row.createdAt),
  };
}
