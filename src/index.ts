import { Elysia } from 'elysia';
import { openapi } from '@elysiajs/openapi';

import adminApp from './modules/admin/admin-index';
import userApp from './modules/user/user-index';
import aiApp from './modules/ai/ai-index';
import imageApp from './modules/image/image-index';
import altchaApp from './modules/altcha/altcha-index';
import { requestIdPlugin } from './middleware/request-id';
import { APP_ENV } from './config/env';
import { logger } from './utils/logger';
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
  .get('/', () => 'Hello Elysia')
  .get('/health', () => ({ status: 'ok' }))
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
