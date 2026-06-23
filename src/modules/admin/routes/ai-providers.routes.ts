import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  createAiProvider,
  deleteAiProvider,
  listAiProviders,
  testAiProvider,
  updateAiProvider,
} from '../services/ai-provider-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond, respondEmpty } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import { prisma } from '../../../database/db-client';
import type { AiFeature } from '../../../database/schema/enums';
import { invalidateProviderCache } from '../../ai/services/ai-provider-resolver.service';

export const adminAiProvidersRoutes = new Elysia()
  .use(createAdminAuthPlugin())

  // ── 列表 ──
  .get('/ai-providers', async ({ query }) => {
    const page = Number(query?.['page']) || 1;
    const pageSize = Number(query?.['page_size']) || 20;
    const result = await listAiProviders(page, pageSize);
    if (!result.ok) return respond(result);
    logger.info('Admin list AI providers endpoint hit');
    return respond(result);
  })

  // ── 创建 ──
  .post(
    '/ai-providers',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await createAiProvider(authenticatedAdmin, body);
      if (!result.ok) return respond(result);
      logger.info({ providerId: result.value.id }, 'Admin create AI provider endpoint hit');
      return respond(result);
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        api_key: t.String({ minLength: 1 }),
        base_url: t.String({ minLength: 1 }),
        model_name: t.String({ minLength: 1 }),
        has_vision: t.Optional(t.Boolean()),
        is_active: t.Optional(t.Boolean()),
        supports_tools: t.Optional(t.Boolean()),
      }),
    },
  )

  // ── 更新 ──
  .post(
    '/ai-providers/:id/update',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const providerId = Number(params.id);
      if (!Number.isInteger(providerId) || providerId < 1) {
        return status(400, buildErrorResponse('invalid_params'));
      }
      const result = await updateAiProvider(authenticatedAdmin, providerId, body);
      if (!result.ok) return respond(result);
      logger.info({ providerId }, 'Admin update AI provider endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1 })),
        api_key: t.Optional(t.String({ minLength: 1 })),
        base_url: t.Optional(t.String({ minLength: 1 })),
        model_name: t.Optional(t.String({ minLength: 1 })),
        has_vision: t.Optional(t.Boolean()),
        is_active: t.Optional(t.Boolean()),
        supports_tools: t.Optional(t.Boolean()),
      }),
    },
  )

  // ── 删除 ──
  .post(
    '/ai-providers/:id/delete',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const providerId = Number(params.id);
      if (!Number.isInteger(providerId) || providerId < 1) {
        return status(400, buildErrorResponse('invalid_params'));
      }
      const result = await deleteAiProvider(authenticatedAdmin, providerId);
      if (!result.ok) return respondEmpty(result);
      logger.info({ providerId }, 'Admin delete AI provider endpoint hit');
      return respondEmpty(result);
    },
    {
      params: t.Object({ id: t.String() }),
    },
  )

  // ── 测试连通性 ──
  .post(
    '/ai-providers/:id/test',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const providerId = Number(params.id);
      if (!Number.isInteger(providerId) || providerId < 1) {
        return status(400, buildErrorResponse('invalid_params'));
      }
      const result = await testAiProvider(providerId);
      if (!result.ok) return respond(result);
      logger.info(
        { providerId, latencyMs: result.value.latency_ms },
        'Admin test AI provider endpoint hit',
      );
      return respond(result);
    },
    {
      params: t.Object({ id: t.String() }),
    },
  )

  // ── 功能绑定列表 ──
  .get('/ai-providers/:id/features', async ({ params }) => {
    const providerId = Number(params.id);
    if (!Number.isInteger(providerId) || providerId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }
    const features = await prisma.aiProviderFeature.findMany({
      where: { providerId },
      orderBy: { feature: 'asc' },
    });
    return respond({ ok: true as const, value: features });
  })

  // ── 设置功能绑定 ──
  .post(
    '/ai-providers/:id/features',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const providerId = Number(params.id);
      if (!Number.isInteger(providerId) || providerId < 1) {
        return status(400, buildErrorResponse('invalid_params'));
      }

      const feature = body.feature as AiFeature;
      const result = await prisma.aiProviderFeature.upsert({
        where: { providerId_feature: { providerId, feature } },
        create: {
          providerId,
          feature,
          isActive: body.is_active ?? true,
          priority: body.priority ?? 0,
        },
        update: { isActive: body.is_active ?? true, priority: body.priority ?? 0 },
      });

      // 改动了 feature 绑定，cached ResolvedProvider 必须立刻失效。
      invalidateProviderCache();

      logger.info({ providerId, feature }, 'Admin set AI provider feature');
      return respond({ ok: true as const, value: result });
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        feature: t.String({ minLength: 1 }),
        is_active: t.Optional(t.Boolean()),
        priority: t.Optional(t.Number()),
      }),
    },
  );
