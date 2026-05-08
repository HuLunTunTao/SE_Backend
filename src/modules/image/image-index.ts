// 图片对象存储模块。前缀 `/image`，挂在 `/api/v1` 之下。
//
// 路由：
//   POST /image/upload   —— 鉴权（需要正式用户，guest 被 ensureUserCanWrite 拦下）
//   GET  /image/:id      —— 公开读，返回原始字节 + 长缓存
//
// 注意：GET /image/:id 不走 buildApiResponse 包装，直接返回 Response（二进制+正确 Content-Type）。

import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../middleware/auth-user';
import {
  buildApiResponse,
  buildErrorResponse,
  buildServiceErrorResponse,
} from '../../utils/api-response';
import { logger } from '../../utils/logger';
import { IMAGE_STORAGE_CONFIG } from '../../config/env';
import type { ImageId } from '../../utils/ids';
import { getImage, uploadImage } from '../user/services/image.service';

const uploadBodySchema = t.Object({
  // 注意：这里不写 `type:` 限制 mime —— Elysia 一旦带上 `type:` 就会走 file-type 包的
  // magic-byte 检测，而该包不在依赖里，所有上传都会被打 422。mime 校验由 image.service
  // 层面用 Blob.type 完成（虽然标签可伪造，但不弱于现状；后续如要严格校验，再装 file-type）。
  file: t.File({ maxSize: IMAGE_STORAGE_CONFIG.maxBytes }),
});

const protectedImageApp = new Elysia().use(createUserAuthPlugin()).post(
  '/upload',
  async ({ authenticatedUser, body }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await uploadImage(authenticatedUser, body.file);
    if (!result.ok) {
      if (result.error === 'invalid_params') {
        return status(400, buildErrorResponse('invalid_params'));
      }
      if (result.error === 'forbidden') {
        return status(403, buildErrorResponse('forbidden'));
      }
      if (result.error === 'unsupported_media_type' || result.error === 'payload_too_large') {
        // 接口契约只放 400/401/403/404/409/500；超大 / 不支持的 mime 都翻成 400 invalid_params。
        return status(400, buildErrorResponse('invalid_params'));
      }
      return buildServiceErrorResponse(result.error);
    }
    logger.info(
      { userId: authenticatedUser.userId, imageId: result.value.image_id },
      'Image upload endpoint hit',
    );
    return buildApiResponse(result.value, '上传成功');
  },
  { body: uploadBodySchema, type: 'multipart/form-data' },
);

const imageApp = new Elysia({ prefix: '/image' })
  .get(
    '/:id',
    async ({ params, request }) => {
      const idResult = await getImage(params.id as ImageId);
      if (!idResult.ok) {
        if (idResult.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        return buildServiceErrorResponse(idResult.error);
      }

      const etag = `"img-${String(params.id)}"`;
      const ifNoneMatch = request.headers.get('if-none-match');
      if (ifNoneMatch !== null && ifNoneMatch === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            etag,
            'cache-control': `public, max-age=${String(IMAGE_STORAGE_CONFIG.cacheMaxAgeSeconds)}, immutable`,
          },
        });
      }

      // 单字节复制：Prisma 返回的 Bytes (Uint8Array) 在 Bun 里能直接喂给 Response。
      // 不做 Range 支持 —— 图片场景不需要。
      return new Response(idResult.value.bytes, {
        status: 200,
        headers: {
          'content-type': idResult.value.mime,
          'content-length': String(idResult.value.size),
          etag,
          'cache-control': `public, max-age=${String(IMAGE_STORAGE_CONFIG.cacheMaxAgeSeconds)}, immutable`,
        },
      });
    },
    { params: t.Object({ id: t.Numeric({ minimum: 1 }) }) },
  )
  .use(protectedImageApp);

export default imageApp;
