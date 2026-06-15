// 管理员 AI 对话审计路由
import { Elysia, status } from 'elysia';
import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import { respond } from '../../../utils/respond';
import { buildErrorResponse } from '../../../utils/api-response';
import { logger } from '../../../utils/logger';
import {
  listAiConversations,
  getAiConversation,
  listAiMessages,
  listAiAgentRuns,
  getAiAgentRunDetail,
} from '../services/ai-conversation-audit.service';

export const adminAiConversationsRoutes = new Elysia()
  .use(createAdminAuthPlugin())

  // ── 对话列表 ──
  .get('/ai/conversations', async ({ query }) => {
    const page = Number(query?.['page']) || 1;
    const pageSize = Number(query?.['page_size']) || 20;
    const statusFilter = query?.['status'] as string | undefined;
    const keyword = query?.['keyword'] as string | undefined;

    const filters: Record<string, string> = {};
    if (statusFilter) filters['status'] = statusFilter;
    if (keyword) filters['keyword'] = keyword;

    const result = await listAiConversations(page, pageSize, filters);
    if (!result.ok) return respond(result);
    logger.info('Admin list AI conversations');
    return respond(result);
  })

  // ── 对话详情 ──
  .get('/ai/conversations/:id', async ({ params }) => {
    const conversationId = Number(params.id);
    if (!Number.isInteger(conversationId) || conversationId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }
    const result = await getAiConversation(conversationId);
    if (!result.ok) return respond(result);
    return respond(result);
  })

  // ── 消息列表 ──
  .get('/ai/conversations/:id/messages', async ({ params, query }) => {
    const conversationId = Number(params.id);
    if (!Number.isInteger(conversationId) || conversationId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }
    const page = Number(query?.['page']) || 1;
    const pageSize = Number(query?.['page_size']) || 50;
    const result = await listAiMessages(conversationId, page, pageSize);
    if (!result.ok) return respond(result);
    return respond(result);
  })

  // ── Agent 运行列表 ──
  .get('/ai/conversations/:id/runs', async ({ params }) => {
    const conversationId = Number(params.id);
    if (!Number.isInteger(conversationId) || conversationId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }
    const result = await listAiAgentRuns(conversationId);
    if (!result.ok) return respond(result);
    return respond(result);
  })

  // ── 单次运行详情 + 工具执行 ──
  .get('/ai/conversations/:id/runs/:run_id', async ({ params }) => {
    const conversationId = Number(params.id);
    const runId = Number(params.run_id);
    if (!Number.isInteger(conversationId) || conversationId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }
    if (!Number.isInteger(runId) || runId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }
    const result = await getAiAgentRunDetail(conversationId, runId);
    if (!result.ok) return respond(result);
    return respond(result);
  });
