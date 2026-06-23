import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { listImages, restoreImage, softDeleteImage } from '../services/image-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ImageId } from '../../../utils/ids';

export const adminImagesRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/images',
    async ({ query }) => {
      const result = await listImages({
        ...toPageQuery(query),
        ...(query.uploader_id !== undefined ? { uploader_id: query.uploader_id } : {}),
        ...(query.mime_type !== undefined ? { mime_type: query.mime_type } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.is_orphan !== undefined ? { is_orphan: query.is_orphan } : {}),
      });
      if (!result.ok) return respond(result);
      logger.info('Admin list images endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        uploader_id: t.Optional(t.Numeric({ minimum: 1 })),
        mime_type: t.Optional(t.String()),
        status: t.Optional(t.Union([t.Literal('normal'), t.Literal('deleted')])),
        is_orphan: t.Optional(t.Boolean()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .post(
    '/images/:image_id/soft_delete',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const imageId = params.image_id as ImageId;
      const result = await softDeleteImage(authenticatedAdmin, imageId, body);
      if (!result.ok) return respond(result);
      logger.info({ imageId }, 'Admin soft delete image endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ image_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ reason: t.String({ minLength: 1 }) }),
    },
  )
  .post(
    '/images/:image_id/restore',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const imageId = params.image_id as ImageId;
      const result = await restoreImage(authenticatedAdmin, imageId);
      if (!result.ok) return respond(result);
      logger.info({ imageId }, 'Admin restore image endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ image_id: t.Numeric({ minimum: 1 }) }),
    },
  );
