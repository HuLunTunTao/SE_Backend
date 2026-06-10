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

export const adminAiProvidersRoutes = new Elysia()
  .use(createAdminAuthPlugin())

  // ── 列表 ──
  .get('/ai-providers', async () => {
    const result = await listAiProviders();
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
      }),
    },
  )

  // ── 更新 ──
  .put(
    '/ai-providers/:id',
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
        api_key: t.Optional(t.String()),
        base_url: t.Optional(t.String({ minLength: 1 })),
        model_name: t.Optional(t.String({ minLength: 1 })),
        has_vision: t.Optional(t.Boolean()),
        is_active: t.Optional(t.Boolean()),
      }),
    },
  )

  // ── 删除 ──
  .delete(
    '/ai-providers/:id',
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
      if (!result.ok) {
        // 测试失败使用 502 Bad Gateway，语义更准确
        if (result.error === 'ai_test_failed') {
          return status(502, buildErrorResponse('internal_error'));
        }
        return respond(result);
      }
      logger.info(
        { providerId, latencyMs: result.value.latency_ms },
        'Admin test AI provider endpoint hit',
      );
      return respond(result);
    },
    {
      params: t.Object({ id: t.String() }),
    },
  );
