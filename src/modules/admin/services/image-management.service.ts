// 管理员图片管理 service —— 列表 / 软删除 / 恢复
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { ImageId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { prisma } from '../../../database/db-client';
import { writeLog } from './operation-log.service';
import type { ImageListItemDto, ImageStatusWire } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListImagesQuery extends PageQuery {
  uploader_id?: number;
  mime_type?: string;
  status?: ImageStatusWire;
  is_orphan?: boolean;
}

export async function listImages(
  q: ListImagesQuery,
): Promise<Result<Paginated<ImageListItemDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);
  const where: Record<string, unknown> = {};

  if (q.uploader_id !== undefined) where['uploaderId'] = q.uploader_id;
  if (q.mime_type !== undefined) where['mime'] = { startsWith: q.mime_type };
  if (q.status === 'deleted') {
    where['deletedAt'] = { not: null };
  } else if (q.status === 'normal') {
    where['deletedAt'] = null;
  }

  try {
    const [total, images] = await Promise.all([
      prisma.image.count({ where }),
      prisma.image.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: {
          id: true,
          uploaderId: true,
          mime: true,
          size: true,
          storageKey: true,
          deletedAt: true,
          createdAt: true,
        },
      }),
    ]);

    // 批量计算 ref_count
    const imageIds = images.map((img) => img.id);
    const [itemCounts, messageCounts, avatarCounts] = await Promise.all([
      Promise.all(imageIds.map((id) => prisma.item.count({ where: { imageIds: { has: id } } }))),
      Promise.all(imageIds.map((id) => prisma.message.count({ where: { imageId: id } }))),
      Promise.all(imageIds.map((id) => prisma.user.count({ where: { avatarImageId: id } }))),
    ]);

    return {
      ok: true,
      value: {
        list: images.map((img, i) => ({
          image_id: img.id,
          filename: img.storageKey.split('/').pop() ?? img.storageKey,
          mime_type: img.mime,
          size: img.size,
          uploader_id: img.uploaderId,
          status: (img.deletedAt === null ? 'normal' : 'deleted') as ImageStatusWire,
          ref_count: (itemCounts[i] ?? 0) + (messageCounts[i] ?? 0) + (avatarCounts[i] ?? 0),
          created_at: Math.floor(img.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function softDeleteImage(
  actor: AuthenticatedAdmin,
  imageId: ImageId,
  input: { reason: string },
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const image = await prisma.image.findUnique({
      where: { id: imageId },
      select: { id: true, deletedAt: true },
    });
    if (image === null) return { ok: false, error: 'not_found' };
    if (image.deletedAt !== null) return { ok: false, error: 'conflict' };

    // 检查活跃引用
    const [itemRefs, messageRefs, avatarRefs] = await Promise.all([
      prisma.item.count({ where: { imageIds: { has: imageId } } }),
      prisma.message.count({ where: { imageId } }),
      prisma.user.count({ where: { avatarImageId: imageId } }),
    ]);
    if (itemRefs + messageRefs + avatarRefs > 0) {
      return { ok: false, error: 'conflict' };
    }

    await prisma.image.update({
      where: { id: imageId },
      data: { deletedAt: new Date() },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'image_soft_delete',
      targetType: 'image',
      targetId: imageId,
      meta: { reason: input.reason },
    });

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function restoreImage(
  actor: AuthenticatedAdmin,
  imageId: ImageId,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const image = await prisma.image.findUnique({
      where: { id: imageId },
      select: { id: true, deletedAt: true },
    });
    if (image === null) return { ok: false, error: 'not_found' };
    if (image.deletedAt === null) return { ok: false, error: 'conflict' };

    await prisma.image.update({
      where: { id: imageId },
      data: { deletedAt: null },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'image_restore',
      targetType: 'image',
      targetId: imageId,
    });

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
