// AI 模块入口
import '../../utils/elysia-numeric';
import { Elysia } from 'elysia';
import { userAiRoutes } from './routes/user-ai.routes';

const aiApp = new Elysia({ prefix: '/user' }).use(userAiRoutes);

export default aiApp;
