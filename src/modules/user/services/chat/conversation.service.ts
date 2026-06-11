// 站内私信会话 service —— 起会话 / 列表 / 详情 / 标记已读。
//
// 设计取舍：
//   - 写动作（startConversation / markRead）走 ensureUserCanWrite —— 游客 / 封禁用户被拒（forbidden）。
//   - 会话规范化键 (userAId, userBId, itemId)，Postgres 对 NULL 不视为相等，因此 itemId=null 时
//     不能直接依赖唯一约束 upsert；用 findFirst → create 兜底，并发竞态认账（chat MVP 不开 SERIALIZABLE）。
//   - getConversation / list 不做写动作，封禁用户也能读自己的历史，但路由层依旧需登录。
//   - 列表预览取 messages 的最新一条（include take:1）；冗余字段 lastMessageId 暂仅用于事务里加锁/对比。

import { prisma } from '../../../../database/db-client';
import type { Prisma } from '../../../../database/schema/client';
import type { AuthenticatedUser } from '../../../../middleware/auth-user';
import type { ConversationId, ItemId, UserId } from '../../../../utils/ids';
import { logger } from '../../../../utils/logger';
import { buildPagination, toPrismaPagination, type PageQuery } from '../../../../utils/pagination';
import type { Pagination } from '../../../../utils/api-response';
import type { Result } from '../../../../utils/result';
import { toUnixSeconds } from '../../../../utils/time';
import { getImageUrlMap } from '../image.service';
import { serializeAmount } from '../../../../utils/amount';

import { canonicalizePair, getParticipantSide } from './chat-validation';
import type {
  ConversationSummaryDto,
  MarkReadResultDto,
  MessagePreviewDto,
  StartConversationInput,
} from './dto';
import { ensureUserCanWrite } from '../user-write-guard.service';

export type StartConversationError =
  | 'invalid_params'
  | 'forbidden'
  | 'not_found'
  | 'internal_error';

export type ListConversationsError = 'internal_error';

export type GetConversationError = 'forbidden' | 'not_found' | 'internal_error';

export type MarkReadError = 'forbidden' | 'not_found' | 'internal_error';

// ─── 起会话 ─────────────────────────────────────────────────────────

export async function startConversation(
  actor: AuthenticatedUser,
  input: StartConversationInput,
): Promise<Result<ConversationSummaryDto, StartConversationError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  const peerId = input.peer_user_id as UserId;
  if (!Number.isInteger(peerId) || peerId <= 0 || peerId === actor.userId) {
    return { ok: false, error: 'invalid_params' };
  }

  const itemId =
    input.item_id === undefined || input.item_id === null ? null : (input.item_id as ItemId);

  try {
    const peer = await prisma.user.findUnique({
      where: { id: peerId },
      select: { id: true },
    });
    if (peer === null) {
      return { ok: false, error: 'not_found' };
    }

    if (itemId !== null) {
      const item = await prisma.item.findUnique({
        where: { id: itemId },
        select: { id: true },
      });
      if (item === null) {
        return { ok: false, error: 'not_found' };
      }
    }

    const { userAId, userBId } = canonicalizePair(actor.userId, peerId);

    const existing = await prisma.conversation.findFirst({
      where: { userAId, userBId, itemId },
      select: { id: true },
    });

    const conversationId =
      existing?.id ??
      (
        await prisma.conversation.create({
          data: { userAId, userBId, itemId },
          select: { id: true },
        })
      ).id;

    const summary = await loadConversationSummary(conversationId as ConversationId, actor.userId);
    if (summary === null) {
      return { ok: false, error: 'internal_error' };
    }
    return { ok: true, value: summary };
  } catch (err) {
    logger.error({ err, userId: actor.userId, peerId, itemId }, 'startConversation failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 列出我的会话 ───────────────────────────────────────────────────

export async function listConversations(
  actor: AuthenticatedUser,
  page: PageQuery,
): Promise<
  Result<{ list: ConversationSummaryDto[]; pagination: Pagination }, ListConversationsError>
> {
  const { skip, take } = toPrismaPagination(page);

  try {
    const where: Prisma.ConversationWhereInput = {
      OR: [{ userAId: actor.userId }, { userBId: actor.userId }],
    };

    const [rows, total] = await Promise.all([
      prisma.conversation.findMany({
        where,
        orderBy: { lastMessageAt: 'desc' },
        skip,
        take,
        include: {
          userA: { select: { id: true, nickname: true, avatar: true } },
          userB: { select: { id: true, nickname: true, avatar: true } },
          item: { select: { id: true, name: true, price: true, imageIds: true } },
          messages: {
            take: 1,
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              kind: true,
              content: true,
              imageId: true,
              image: { select: { url: true, deletedAt: true } },
              systemEvent: true,
              orderId: true,
              senderId: true,
              createdAt: true,
            },
          },
        },
      }),
      prisma.conversation.count({ where }),
    ]);

    const coverUrlMap = await getImageUrlMap(
      rows.flatMap((row) => row.item?.imageIds.slice(0, 1) ?? []),
    );
    const list = rows.map((row) => mapRowToSummary(row, actor.userId, coverUrlMap));
    return {
      ok: true,
      value: {
        list,
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'listConversations failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 单个会话详情 ───────────────────────────────────────────────────

export async function getConversation(
  actor: AuthenticatedUser,
  conversationId: ConversationId,
): Promise<Result<ConversationSummaryDto, GetConversationError>> {
  try {
    const summary = await loadConversationSummary(conversationId, actor.userId);
    if (summary === null) {
      return { ok: false, error: 'not_found' };
    }
    return { ok: true, value: summary };
  } catch (err) {
    if (err instanceof ConversationForbidden) {
      return { ok: false, error: 'forbidden' };
    }
    logger.error({ err, conversationId, userId: actor.userId }, 'getConversation failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 标记已读 ───────────────────────────────────────────────────────

export async function markRead(
  actor: AuthenticatedUser,
  conversationId: ConversationId,
): Promise<Result<MarkReadResultDto, MarkReadError>> {
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, userAId: true, userBId: true },
    });
    if (conversation === null) {
      return { ok: false, error: 'not_found' };
    }
    const side = getParticipantSide(conversation, actor.userId);
    if (side === null) {
      return { ok: false, error: 'forbidden' };
    }

    const now = new Date();
    await prisma.conversation.update({
      where: { id: conversationId },
      data:
        side === 'A'
          ? { unreadCountA: 0, userALastReadAt: now }
          : { unreadCountB: 0, userBLastReadAt: now },
    });

    return {
      ok: true,
      value: {
        conversation_id: conversation.id,
        unread_count: 0,
      },
    };
  } catch (err) {
    logger.error({ err, conversationId, userId: actor.userId }, 'markRead failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 内部 helper ────────────────────────────────────────────────────

class ConversationForbidden extends Error {
  constructor() {
    super('conversation_forbidden');
  }
}

interface ConversationRow {
  id: number;
  userAId: number;
  userBId: number;
  itemId: number | null;
  lastMessageAt: Date;
  unreadCountA: number;
  unreadCountB: number;
  userA: { id: number; nickname: string; avatar: string | null };
  userB: { id: number; nickname: string; avatar: string | null };
  item: { id: number; name: string; price: unknown; imageIds: number[] } | null;
  messages: {
    id: number;
    kind: 'text' | 'image' | 'system';
    content: string | null;
    imageId: number | null;
    image: { url: string; deletedAt: Date | null } | null;
    systemEvent: string | null;
    orderId: number | null;
    senderId: number;
    createdAt: Date;
  }[];
}

async function loadConversationSummary(
  conversationId: ConversationId,
  actorId: UserId,
): Promise<ConversationSummaryDto | null> {
  const row = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      userA: { select: { id: true, nickname: true, avatar: true } },
      userB: { select: { id: true, nickname: true, avatar: true } },
      item: { select: { id: true, name: true, price: true, imageIds: true } },
      messages: {
        take: 1,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          content: true,
          imageId: true,
          image: { select: { url: true, deletedAt: true } },
          systemEvent: true,
          orderId: true,
          senderId: true,
          createdAt: true,
        },
      },
    },
  });
  if (row === null) {
    return null;
  }
  if (getParticipantSide(row, actorId) === null) {
    throw new ConversationForbidden();
  }
  return mapRowToSummary(row, actorId, await getImageUrlMap(row.item?.imageIds.slice(0, 1) ?? []));
}

function mapRowToSummary(
  row: ConversationRow,
  actorId: UserId,
  imageUrlMap: Map<number, string>,
): ConversationSummaryDto {
  const side = getParticipantSide(row, actorId);
  // side 在调用前已校验非 null；这里保险起见用 'A' 作为默认避免 throw 影响列表整体加载。
  const peer = side === 'B' ? row.userA : row.userB;
  const unreadCount = side === 'B' ? row.unreadCountB : row.unreadCountA;

  const lastMessageRow = row.messages[0] ?? null;
  const lastMessage: MessagePreviewDto | null =
    lastMessageRow === null
      ? null
      : {
          message_id: lastMessageRow.id,
          kind: lastMessageRow.kind,
          content:
            lastMessageRow.kind === 'text' || lastMessageRow.kind === 'system'
              ? lastMessageRow.content
              : null,
          image_url:
            lastMessageRow.kind === 'image' &&
            lastMessageRow.imageId !== null &&
            lastMessageRow.image?.deletedAt === null
              ? lastMessageRow.image.url
              : null,
          sender_id: lastMessageRow.senderId,
          system_event: lastMessageRow.systemEvent ?? null,
          order_id: lastMessageRow.orderId ?? null,
          created_at: toUnixSeconds(lastMessageRow.createdAt),
        };

  return {
    conversation_id: row.id,
    peer: {
      user_id: peer.id,
      nickname: peer.nickname,
      avatar: peer.avatar,
    },
    item:
      row.item === null
        ? null
        : {
            item_id: row.item.id,
            name: row.item.name,
            price: serializeAmount(row.item.price as number),
            cover_image: getFirstImageUrl(row.item.imageIds, imageUrlMap),
          },
    last_message: lastMessage,
    unread_count: unreadCount,
    last_message_at: toUnixSeconds(row.lastMessageAt),
  };
}

function getFirstImageUrl(
  imageIds: readonly number[],
  imageUrlMap: Map<number, string>,
): string | null {
  const firstImageId = imageIds[0];
  return firstImageId === undefined ? null : (imageUrlMap.get(firstImageId) ?? null);
}
