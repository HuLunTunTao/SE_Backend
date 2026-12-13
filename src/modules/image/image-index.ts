// 图片对象存储模块。前缀 `/image`，挂在 `/api/v1` 之下。
//
// 路由：
//   POST /image/upload-policy —— 鉴权，签发 COS PostObject 直传 policy
//   POST /image/confirm       —— 鉴权，确认已直传对象并创建 Image 元数据
//   GET  /image/:id      —— 公开读，302 到 COS/CDN 公开 URL
//
// 注意：GET /image/:id 不走 buildApiResponse 包装，直接返回重定向响应。

import '../../utils/elysia-numeric';
import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../middleware/auth-user';
import { buildApiResponse, buildErrorResponse } from '../../utils/api-response';
import { respond } from '../../utils/respond';
import { logger } from '../../utils/logger';
import type { ImageId } from '../../utils/ids';
import { IMAGE_STORAGE_CONFIG } from '../../config/env';
import {
  confirmUploadedImage,
  createImageUploadPolicy,
  getImage,
} from '../user/services/image.service';

const uploadPolicyBodySchema = t.Object({
  mime: t.String({ minLength: 1 }),
  size: t.Numeric({ minimum: 1 }),
  purpose: t.Optional(
    t.Union([
      t.Literal('default'),
      t.Literal('appeal_evidence'),
      t.Literal('profile_avatar'),
      t.Literal('image_search'),
    ]),
  ),
});

const confirmBodySchema = t.Object({
  storage_key: t.String({ minLength: 1 }),
  etag: t.Optional(t.String({ minLength: 1 })),
  purpose: t.Optional(
    t.Union([
      t.Literal('default'),
      t.Literal('appeal_evidence'),
      t.Literal('profile_avatar'),
      t.Literal('image_search'),
    ]),
  ),
});

const protectedImageApp = new Elysia()
  .use(createUserAuthPlugin())
  .post(
    '/upload-policy',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await createImageUploadPolicy(authenticatedUser, body);
      if (!result.ok) return respond(result);
      logger.info(
        { userId: authenticatedUser.userId, storageKey: result.value.storage_key },
        'Image upload policy issued',
      );
      return buildApiResponse(result.value, '上传授权已签发');
    },
    { body: uploadPolicyBodySchema },
  )
  .post(
    '/confirm',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await confirmUploadedImage(authenticatedUser, {
        storageKey: body.storage_key,
        ...(body.etag === undefined ? {} : { etag: body.etag }),
        ...(body.purpose === undefined ? {} : { purpose: body.purpose }),
      });
      if (!result.ok) return respond(result);
      logger.info(
        { userId: authenticatedUser.userId, imageId: result.value.image_id },
        'Image direct upload confirmed',
      );
      return buildApiResponse(result.value, '上传成功');
    },
    { body: confirmBodySchema },
  );

const imageApp = new Elysia({ prefix: '/image' })
  .get(
    '/:id',
    async ({ params }) => {
      const idResult = await getImage(params.id as ImageId);
      if (!idResult.ok) return respond(idResult);

      return new Response(null, {
        status: 302,
        headers: {
          location: idResult.value.url,
          ...(idResult.value.etag === null ? {} : { etag: idResult.value.etag }),
          'cache-control': `public, max-age=${String(IMAGE_STORAGE_CONFIG.cacheMaxAgeSeconds)}, immutable`,
        },
      });
    },
    { params: t.Object({ id: t.Numeric({ minimum: 1 }) }) },
  )
  .use(protectedImageApp);

export default imageApp;
