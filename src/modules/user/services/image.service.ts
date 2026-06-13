// 图片对象存储 service —— 前端直传腾讯云 COS，数据库只保存元数据。
//
// 设计取舍（详见对话记录）：
//   - 上传授权必须经过 ensureUserCanWrite —— 游客 / 封禁用户不能拿到 COS 签名。
//   - COS PostObject policy 用 content-length-range 在上传阶段限制大小。
//   - confirm 时 HeadObject 复核真实对象元数据，通过后才创建 Image 行。
//   - 读路径按 id 返回公开 URL，由路由层 302 到 COS/CDN。
//   - Item / Avatar 解引用后 Image 行作为孤儿留在表里，靠低频清理任务删除 COS 对象。

import { prisma } from '../../../database/db-client';
import { IMAGE_STORAGE_CONFIG } from '../../../config/env';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { logger } from '../../../utils/logger';
import type { Result } from '../../../utils/result';
import type { ImageId } from '../../../utils/ids';
import { ensureUserCanWrite } from './user-write-guard.service';
import {
  createPostObjectPolicy,
  deleteImageObjects,
  headImageObject,
} from './image-storage.service';

export type UploadImageError =
  | 'invalid_params'
  | 'forbidden'
  | 'not_found'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'internal_error';

export type ConfirmImageError =
  | 'invalid_params'
  | 'forbidden'
  | 'not_found'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'conflict'
  | 'internal_error';

export interface ImageUploadPolicyDto {
  upload_url: string;
  method: 'POST';
  storage_key: string;
  form_fields: Record<string, string>;
  expires_at: string;
}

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

export type ImageUploadPurpose = 'default' | 'appeal_evidence' | 'profile_avatar' | 'image_search';

const ALLOWED_MIMES = new Set<string>(IMAGE_STORAGE_CONFIG.allowedMimes);

/**
 * 签发前端直传 COS 的 PostObject policy。图片二进制不经过后端。
 */
export async function createImageUploadPolicy(
  actor: AuthenticatedUser,
  input: { mime: string; size: number; purpose?: ImageUploadPurpose },
): Promise<Result<ImageUploadPolicyDto, UploadImageError>> {
  const purpose = input.purpose ?? 'default';
  if (!isValidImageUploadPurpose(purpose)) {
    return { ok: false, error: 'invalid_params' };
  }

  if (purpose === 'default' || purpose === 'image_search') {
    const writeGuardResult = await ensureUserCanWrite(actor);
    if (!writeGuardResult.ok) {
      return {
        ok: false,
        error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
      };
    }
  } else if (purpose === 'appeal_evidence') {
    if (actor.token.role !== 'guest') {
      return { ok: false, error: 'forbidden' };
    }
  } else {
    const profileAvatarPermission = await canUploadProfileAvatar(actor);
    if (!profileAvatarPermission.ok) {
      return profileAvatarPermission;
    }
  }

  const mime = input.mime.trim().toLowerCase();
  if (mime.length === 0 || !ALLOWED_MIMES.has(mime)) {
    return { ok: false, error: 'unsupported_media_type' };
  }

  if (!Number.isSafeInteger(input.size) || input.size <= 0) {
    return { ok: false, error: 'invalid_params' };
  }
  if (input.size > IMAGE_STORAGE_CONFIG.maxBytes) {
    return { ok: false, error: 'payload_too_large' };
  }

  try {
    const policy = createPostObjectPolicy({
      uploaderId: actor.userId,
      mime,
    });

    await prisma.imageUploadGrant.create({
      data: {
        userId: actor.userId,
        storageKey: policy.storageKey,
        mime,
        size: input.size,
        purpose,
        expiresAt: policy.expiresAt,
      },
    });

    return {
      ok: true,
      value: {
        upload_url: policy.upload_url,
        method: policy.method,
        storage_key: policy.storageKey,
        form_fields: policy.formFields,
        expires_at: policy.expiresAt.toISOString(),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to create image upload policy');
    return { ok: false, error: 'internal_error' };
  }
}

/**
 * 确认前端已直传的 COS 对象。只有确认成功后，业务才能拿到 image_id。
 */
export async function confirmUploadedImage(
  actor: AuthenticatedUser,
  input: { storageKey: string; etag?: string; purpose?: ImageUploadPurpose },
): Promise<Result<UploadedImageDto, ConfirmImageError>> {
  const purpose = input.purpose ?? 'default';
  if (!isValidImageUploadPurpose(purpose)) {
    return { ok: false, error: 'invalid_params' };
  }

  const storageKey = input.storageKey.trim();
  if (storageKey.length === 0) {
    return { ok: false, error: 'invalid_params' };
  }

  try {
    const grant = await prisma.imageUploadGrant.findUnique({
      where: { storageKey },
      select: {
        userId: true,
        mime: true,
        purpose: true,
        expiresAt: true,
        confirmedAt: true,
      },
    });
    if (grant?.userId !== actor.userId) {
      return { ok: false, error: 'not_found' };
    }
    if (grant.purpose !== purpose) {
      return { ok: false, error: 'invalid_params' };
    }
    const permission = await canConfirmImage(actor, purpose);
    if (!permission.ok) {
      return permission;
    }
    if (grant.confirmedAt !== null) {
      const existing = await findConfirmedImageByStorageKey(storageKey, actor.userId);
      return existing === null ? { ok: false, error: 'conflict' } : { ok: true, value: existing };
    }
    if (grant.expiresAt.getTime() <= Date.now()) {
      logger.warn({ userId: actor.userId, storageKey }, 'Expired image upload grant confirmed');
      await cleanupInvalidUploadedObject(storageKey, actor.userId);
      return { ok: false, error: 'not_found' };
    }

    const object = await headImageObject(storageKey);
    if (object === null) {
      return { ok: false, error: 'not_found' };
    }
    if (object.size <= 0 || object.size > IMAGE_STORAGE_CONFIG.maxBytes) {
      await cleanupInvalidUploadedObject(storageKey, actor.userId);
      return { ok: false, error: 'payload_too_large' };
    }
    const objectMime = object.mime.trim().toLowerCase();
    if (objectMime !== grant.mime || !ALLOWED_MIMES.has(objectMime)) {
      await cleanupInvalidUploadedObject(storageKey, actor.userId);
      return { ok: false, error: 'unsupported_media_type' };
    }
    if (input.etag !== undefined && !sameEtag(input.etag, object.etag)) {
      return { ok: false, error: 'invalid_params' };
    }

    const confirmed = await prisma.imageUploadGrant.updateMany({
      where: {
        storageKey,
        userId: actor.userId,
        confirmedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { confirmedAt: new Date() },
    });
    if (confirmed.count !== 1) {
      return { ok: false, error: 'conflict' };
    }

    const created = await prisma.image.create({
      data: {
        uploaderId: actor.userId,
        mime: objectMime,
        size: object.size,
        storageKey,
        url: object.url,
        etag: object.etag,
      },
      select: { id: true, mime: true, size: true, url: true },
    });

    return {
      ok: true,
      value: {
        image_id: created.id,
        url: created.url,
        mime: created.mime,
        size: created.size,
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId, storageKey }, 'Failed to confirm uploaded image');
    return { ok: false, error: 'internal_error' };
  }
}

async function canConfirmImage(
  actor: AuthenticatedUser,
  purpose: ImageUploadPurpose,
): Promise<Result<void, ConfirmImageError>> {
  if (purpose === 'appeal_evidence') {
    return actor.token.role === 'guest'
      ? { ok: true, value: undefined }
      : { ok: false, error: 'forbidden' };
  }
  if (purpose === 'profile_avatar') {
    return await canUploadProfileAvatar(actor);
  }

  const writeGuardResult = await ensureUserCanWrite(actor);
  if (!writeGuardResult.ok) {
    return {
      ok: false,
      error: writeGuardResult.error === 'not_found' ? 'forbidden' : writeGuardResult.error,
    };
  }
  return { ok: true, value: undefined };
}

function isValidImageUploadPurpose(value: string): value is ImageUploadPurpose {
  return (
    value === 'default' ||
    value === 'appeal_evidence' ||
    value === 'profile_avatar' ||
    value === 'image_search'
  );
}

async function canUploadProfileAvatar(
  actor: AuthenticatedUser,
): Promise<Result<void, 'forbidden' | 'internal_error'>> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: actor.userId },
      select: { status: true, bannedUntil: true },
    });
    if (user === null) {
      return { ok: false, error: 'forbidden' };
    }
    if (user.status === 'banned' && (user.bannedUntil === null || user.bannedUntil > new Date())) {
      return { ok: false, error: 'forbidden' };
    }
    return { ok: true, value: undefined };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to check profile avatar upload permission');
    return { ok: false, error: 'internal_error' };
  }
}

async function findConfirmedImageByStorageKey(
  storageKey: string,
  uploaderId: number,
): Promise<UploadedImageDto | null> {
  const image = await prisma.image.findFirst({
    where: {
      storageKey,
      uploaderId,
      deletedAt: null,
    },
    select: {
      id: true,
      url: true,
      mime: true,
      size: true,
    },
  });
  if (image === null) {
    return null;
  }
  return {
    image_id: image.id,
    url: image.url,
    mime: image.mime,
    size: image.size,
  };
}

async function cleanupInvalidUploadedObject(storageKey: string, userId: number): Promise<void> {
  try {
    await deleteImageObjects([storageKey]);
  } catch (err) {
    logger.warn({ err, userId, storageKey }, 'Failed to cleanup invalid direct-uploaded image');
  }
}

function sameEtag(inputEtag: string, objectEtag: string | null): boolean {
  if (objectEtag === null) {
    return false;
  }
  return normalizeEtag(inputEtag) === normalizeEtag(objectEtag);
}

function normalizeEtag(etag: string): string {
  return etag.trim().replace(/^"+|"+$/g, '');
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

export async function validateOwnedProfileAvatarImageId(
  uploaderId: number,
  imageId: number,
): Promise<boolean> {
  const image = await prisma.image.findFirst({
    where: { id: imageId, uploaderId, deletedAt: null },
    select: { storageKey: true },
  });
  if (image === null) {
    return false;
  }
  const grant = await prisma.imageUploadGrant.findUnique({
    where: { storageKey: image.storageKey },
    select: { purpose: true, confirmedAt: true },
  });
  return grant?.purpose === 'profile_avatar' && grant.confirmedAt !== null;
}
