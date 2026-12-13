import './utils/elysia-numeric';
import { Elysia } from 'elysia';
import { openapi } from '@elysiajs/openapi';

import adminApp from './modules/admin/admin-index';
import userApp from './modules/user/user-index';
import aiApp from './modules/ai/ai-index';
import imageApp from './modules/image/image-index';
import altchaApp from './modules/altcha/altcha-index';
import wsApp from './modules/ws/ws-index';
import { requestIdPlugin } from './middleware/request-id';
import { APP_ENV, IMAGE_STORAGE_CONFIG } from './config/env';
import { logger } from './utils/logger';
import { buildApiResponse } from './utils/api-response';
import { startOrphanImageCleanupScheduler } from './modules/user/services/orphan-image-cleanup.service';
import { startEmbeddingScheduler } from './modules/ai/services/item-text-embedding.service';
import { startPreferenceEmbeddingScheduler } from './modules/ai/services/item-preference-embedding.service';
import { startUserInterestScheduler } from './modules/ai/services/user-interest-embedding.service';

const app = new Elysia({ prefix: '/api/v1' })
  .use(requestIdPlugin)
  .use(openapi())
  .use(adminApp)
  .use(userApp)
  .use(aiApp)
  .use(imageApp)
  .use(altchaApp)
  .use(wsApp)
  .get('/', () => 'Hello Elysia')
  .get('/health', () => ({ status: 'ok' }))
  // 公开运行时配置：返回非敏感字段，便于前端动态适配（例如 AI Markdown 的 COS 图片白名单）。
  // 本接口不需要鉴权；不要在此暴露 secret/region/bucket 等非展示字段。
  .get('/runtime-config', () =>
    buildApiResponse({
      image_public_base_url: IMAGE_STORAGE_CONFIG.storage.cos.publicBaseUrl,
      image_prefix: IMAGE_STORAGE_CONFIG.storage.cos.prefix,
    }),
  )
  .listen(3000);

logger.info(
  { host: app.server?.hostname, port: app.server?.port },
  '🦊 Elysia is running. Visit at http://localhost:3000',
);

startOrphanImageCleanupScheduler();
startEmbeddingScheduler();
startPreferenceEmbeddingScheduler();
startUserInterestScheduler();

if (APP_ENV !== 'production') {
  const healthCheck = await app.handle(new Request('http://localhost:3000/api/v1/health'));
  logger.info({ status: healthCheck.status }, 'Health check response received');
}
