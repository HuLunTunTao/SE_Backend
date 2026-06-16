import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import { generateEmbedding } from '../../../utils/embedding';
import type { EmbeddingDimensions } from '../../../utils/embedding';

export const adminGlmEmbeddingRoutes = new Elysia()
  .use(createAdminAuthPlugin())

  // ── 测试 Embedding 服务 ──
  .post(
    '/glm-embedding/test',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const dimensions: EmbeddingDimensions | undefined =
        body.dimensions !== undefined ? (body.dimensions as EmbeddingDimensions) : undefined;

      const result = await generateEmbedding(body.text, dimensions);

      if (!result.ok) {
        logger.warn({ error: result.error }, 'GLM Embedding test failed');
        return respond(result);
      }

      const embedding = result.value.embeddings[0]!;
      logger.info(
        {
          input_length: body.text.length,
          dimensions: embedding.length,
          prompt_tokens: result.value.usage.promptTokens,
          total_tokens: result.value.usage.totalTokens,
        },
        'Admin GLM Embedding test endpoint hit',
      );

      return respond({
        ok: true,
        value: {
          embedding,
          dimensions: embedding.length,
          usage: result.value.usage,
        },
      });
    },
    {
      body: t.Object({
        text: t.String({ minLength: 1 }),
        dimensions: t.Optional(
          t.Union([t.Literal(256), t.Literal(512), t.Literal(1024), t.Literal(2048)]),
        ),
      }),
    },
  );
