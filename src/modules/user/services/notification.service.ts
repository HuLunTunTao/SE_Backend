// 系统通知服务（平台 → 用户单向通知）。
// 与私聊会话解耦：管理员/系统事件写入 SystemNotification 表，不再塞进 Conversation/Message，
// 从根本上避免把非 User 实体（如管理员）当成会话参与者或消息发送者。
import { prisma } from '../../../database/db-client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { Pagination } from '../../../utils/api-response';
import { logger } from '../../../utils/logger';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Result } from '../../../utils/result';
import { toUnixSeconds } from '../../../utils/time';
import type { SystemNotificationDto } from '../dto';
import { getSystemEventText } from './chat/system-events';
import { emitToUser } from '../../ws/connection-hub';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

// 目前仅商品审核事件会产生系统通知；后续可扩展。
export type NotificationEvent = 'item_approved' | 'item_rejected' | 'item_off_shelf';

export interface CreateSystemNotificationParams {
  recipientId: number;
  event: NotificationEvent;
  itemId?: number;
}

/**
 * 写入一条系统通知。fire-and-forget：失败仅记日志，不影响调用方主业务。
 * content 写入文案快照（复用 getSystemEventText），保证历史展示稳定。
 */
export async function createSystemNotification(
  params: CreateSystemNotificationParams,
): Promise<void> {
  try {
    await prisma.systemNotification.create({
      data: {
        recipientId: params.recipientId,
        event: params.event,
        content: getSystemEventText(params.event),
        itemId: params.itemId ?? null,
      },
    });
    // WS 推送:通知收件人有新系统通知(不带 data,客户端自行刷新未读数/列表)。
    emitToUser(params.recipientId, { type: 'notification' });
  } catch (err) {
    logger.error({ err, ...params }, 'createSystemNotification failed');
  }
}

export async function listNotifications(
  actor: AuthenticatedUser,
  query: PageQuery,
): Promise<Result<Paginated<SystemNotificationDto>, 'internal_error'>> {
  const page = normalizePageQuery(query);
  try {
    const [total, notifications] = await Promise.all([
      prisma.systemNotification.count({ where: { recipientId: actor.userId } }),
      prisma.systemNotification.findMany({
        where: { recipientId: actor.userId },
        ...toPrismaPagination(page),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          event: true,
          content: true,
          itemId: true,
          readAt: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: notifications.map((n) => ({
          notification_id: n.id,
          event: n.event,
          content: n.content,
          item_id: n.itemId,
          is_read: n.readAt !== null,
          created_at: toUnixSeconds(n.createdAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'listNotifications failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function getUnreadNotificationCount(
  actor: AuthenticatedUser,
): Promise<Result<{ unread_count: number }, 'internal_error'>> {
  try {
    const unreadCount = await prisma.systemNotification.count({
      where: { recipientId: actor.userId, readAt: null },
    });
    return { ok: true, value: { unread_count: unreadCount } };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'getUnreadNotificationCount failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function markAllNotificationsRead(
  actor: AuthenticatedUser,
): Promise<Result<{ updated: number }, 'internal_error'>> {
  try {
    const result = await prisma.systemNotification.updateMany({
      where: { recipientId: actor.userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true, value: { updated: result.count } };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'markAllNotificationsRead failed');
    return { ok: false, error: 'internal_error' };
  }
}
