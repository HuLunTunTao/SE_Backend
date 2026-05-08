// 图片对象存储 service —— BYTEA 落 Postgres，URL 形如 `/api/v1/image/:id`。
//
// 设计取舍（详见对话记录）：
//   - 上传必须经过 ensureUserCanWrite —— 游客 / 封禁用户都不能上传，避免被滥用塞图。
//   - 单图 ≤ IMAGE_STORAGE_CONFIG.maxBytes（默认 2MB）；mime 必须命中白名单。
//   - 读路径返回原始字节 + 长缓存头；id 命中即不可变（不会改写已有行）。
//   - 暂不做软删；Item / Avatar 解引用后 Image 行作为孤儿留在表里，靠后续 cron 清理。

import { prisma } from '../../../database/db-client';
import { IMAGE_STORAGE_CONFIG } from '../../../config/env';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { ImageId } from '../../../utils/ids';
import { ensureUserCanWrite } from './user-write-guard.service';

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
  bytes: Uint8Array;
  createdAt: Date;
}

const ALLOWED_MIMES = new Set<string>(IMAGE_STORAGE_CONFIG.allowedMimes);

/**
 * 上传一张图。返回稳定 URL，调用方（前端）把它写进 item.images 或 user.avatar。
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

    const created = await prisma.image.create({
      data: {
        uploaderId: actor.userId,
        mime,
        size: buffer.byteLength,
        bytes: buffer,
      },
      select: { id: true, mime: true, size: true },
    });

    return {
      ok: true,
      value: {
        image_id: created.id,
        url: buildImageUrl(created.id),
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
 * 公开读：按 id 返回原始字节。不做权限校验 —— 图片走 URL 即视为公开。
 * 调用方（路由层）把 bytes 写进 Response，并设置 Content-Type / Cache-Control / ETag。
 */
export async function getImage(
  imageId: ImageId,
): Promise<Result<ImageBlob, 'not_found' | 'internal_error'>> {
  try {
    const row = await prisma.image.findUnique({
      where: { id: imageId },
      select: { id: true, mime: true, size: true, bytes: true, createdAt: true },
    });
    if (row === null) {
      return { ok: false, error: 'not_found' };
    }
    return {
      ok: true,
      value: {
        id: row.id as ImageId,
        mime: row.mime,
        size: row.size,
        bytes: row.bytes,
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
