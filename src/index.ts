import { Elysia } from 'elysia';
import { logger } from './utils/logger';

const app = new Elysia()
  .get('/', () => 'Hello Elysia')
  .get('/health', () => ({ status: 'ok' }))
  .listen(3000);

logger.info({ host: app.server?.hostname, port: app.server?.port }, '🦊 Elysia is running. Visit at http://localhost:3000');
