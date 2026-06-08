// 图片对象存储 service —— 二进制落腾讯云 COS，数据库只保存元数据。
//
// 设计取舍（详见对话记录）：
//   - 上传必须经过 ensureUserCanWrite —— 游客 / 封禁用户都不能上传，避免被滥用塞图。
//   - 单图 ≤ IMAGE_STORAGE_CONFIG.maxBytes（默认 2MB）；mime 必须命中白名单。
//   - 读路径按 id 返回公开 URL，由路由层 302 到 COS/CDN。
//   - Item / Avatar 解引用后 Image 行作为孤儿留在表里，靠低频清理任务删除 COS 对象。

import { prisma } from '../../../database/db-client';
import { IMAGE_STORAGE_CONFIG } from '../../../config/env';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { ImageId } from '../../../utils/ids';
import { ensureUserCanWrite } from './user-write-guard.service';
import { deleteImageObjects, putImageObject } from './image-storage.service';

export type UploadImageError =
  | 'invalid_params'
  | 'forbidden'
  | 'not_found'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'internal_error';

export interface UploadedImageDto {
  image_id: number;
  url: string;
  mime: string;
  size: number;
}

export interface ImageBlob {
  id: ImageId;
  mime: string;
  size: number;
  url: string;
  etag: string | null;
  createdAt: Date;
}

const ALLOWED_MIMES = new Set<string>(IMAGE_STORAGE_CONFIG.allowedMimes);

/**
 * 上传一张图。返回稳定 URL，调用方（前端）把 image_id 写进业务对象。
 */
export async function uploadImage(
  actor: AuthenticatedUser,
  file: Blob,
): Promise<Result<UploadedImageDto, UploadImageError>> {
  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }

  const mime = file.type.trim().toLowerCase();
  if (mime.length === 0 || !ALLOWED_MIMES.has(mime)) {
    return { ok: false, error: 'unsupported_media_type' };
  }

  if (file.size <= 0) {
    return { ok: false, error: 'invalid_params' };
  }
  if (file.size > IMAGE_STORAGE_CONFIG.maxBytes) {
    return { ok: false, error: 'payload_too_large' };
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.byteLength > IMAGE_STORAGE_CONFIG.maxBytes) {
      // 二次防线：file.size 可能撒谎（multipart 流式分块），实际读出来再核一次。
      return { ok: false, error: 'payload_too_large' };
    }

    const stored = await putImageObject({
      uploaderId: actor.userId,
      mime,
      bytes: buffer,
    });

    let created: { id: number; mime: string; size: number };
    try {
      created = await prisma.image.create({
        data: {
          uploaderId: actor.userId,
          mime,
          size: buffer.byteLength,
          storageKey: stored.storageKey,
          url: stored.url,
          etag: stored.etag,
        },
        select: { id: true, mime: true, size: true },
      });
    } catch (err) {
      try {
        await deleteImageObjects([stored.storageKey]);
      } catch (cleanupErr) {
        logger.warn(
          { err: cleanupErr, userId: actor.userId, storageKey: stored.storageKey },
          'Failed to cleanup COS object after image metadata insert failed',
        );
      }
      throw err;
    }

    return {
      ok: true,
      value: {
        image_id: created.id,
        url: stored.url,
        mime: created.mime,
        size: created.size,
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to upload image');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 公开读：按 id 返回公开 URL。不做权限校验 —— 图片走 URL 即视为公开。
 */
export async function getImage(
  imageId: ImageId,
): Promise<Result<ImageBlob, 'not_found' | 'internal_error'>> {
  try {
    const row = await prisma.image.findUnique({
      where: { id: imageId },
      select: {
        id: true,
        mime: true,
        size: true,
        url: true,
        etag: true,
        createdAt: true,
        deletedAt: true,
      },
    });
    if (row === null) {
      return { ok: false, error: 'not_found' };
    }
    if (row.deletedAt !== null) {
      return { ok: false, error: 'not_found' };
    }
    return {
      ok: true,
      value: {
        id: row.id as ImageId,
        mime: row.mime,
        size: row.size,
        url: row.url,
        etag: row.etag,
        createdAt: row.createdAt,
      },
    };
  } catch (err) {
    logger.error({ err, imageId }, 'Failed to read image');
    return { ok: false, error: 'internal_error' };
  }
}

export function buildImageUrl(imageId: number): string {
  return `/api/v1/image/${String(imageId)}`;
}

export async function getImageUrlMap(imageIds: readonly number[]): Promise<Map<number, string>> {
  if (imageIds.length === 0) {
    return new Map<number, string>();
  }

  const rows = await prisma.image.findMany({
    where: { id: { in: [...new Set(imageIds)] }, deletedAt: null },
    select: { id: true, url: true },
  });
  return new Map(rows.map((row) => [row.id, row.url]));
}

export async function getImageUrls(imageIds: readonly number[]): Promise<string[]> {
  const imageUrlMap = await getImageUrlMap(imageIds);
  return imageIds.flatMap((imageId) => {
    const url = imageUrlMap.get(imageId);
    return url === undefined ? [] : [url];
  });
}

export async function validateOwnedImageIds(
  uploaderId: number,
  imageIds: readonly number[],
): Promise<boolean> {
  const uniqueIds = [...new Set(imageIds)];
  if (uniqueIds.length !== imageIds.length) {
    return false;
  }
  if (uniqueIds.length === 0) {
    return true;
  }

  const count = await prisma.image.count({
    where: {
      id: { in: uniqueIds },
      uploaderId,
      deletedAt: null,
    },
  });
  return count === uniqueIds.length;
}
