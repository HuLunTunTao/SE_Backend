// AI Agent 固定状态机编排器
//
// spec 第 2.3-2.4 节：固定转移表、检查点、非流式闭环

import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import {
  classifyIntent,
  type SearchPlan,
  type GroundedItem,
  type IntentResult,
} from './query-intent.service';
import { retrieveItems, type RetrievalResult } from './item-retrieval.service';
import { chatCompletion, type ChatMessage } from './chat-completion-client.service';
import { validateResponse } from './response-grounding.service';
import { SYSTEM_PROMPT, SEARCH_USER_PROMPT_TEMPLATE } from './system-prompts';
import {
  createUserMessage,
  createPendingAssistantMessage,
  completeAssistantMessage,
  failAssistantMessage,
  updateConversationTitle,
  touchConversation,
} from './ai-conversation.service';

// ─── 状态类型 ────────────────────────────────────────────────────────────

export interface AgentRunState {
  runId: number;
  conversationId: number;
  userId: number;
  rawInput: string;
  intent: string | null;
  previousSearchPlan: SearchPlan | null;
  searchPlan: SearchPlan | null;
  referencedItemId: number | null;
  groundedItems: GroundedItem[];
  generatedMarkdown: string;
  finalMarkdown: string;
  isSearch: boolean;
  nodeErrors: Array<{ node: string; code: string }>;
  startedAt: number;
}

export interface RunResult {
  runId: number;
  userMessageId: number;
  assistantMessageId: number;
  contentMarkdown: string;
  itemCards: GroundedItem[];
  status: 'completed' | 'failed';
}

// ─── 公开 API ────────────────────────────────────────────────────────────

export async function executeAgentRun(
  conversationId: number,
  userId: number,
  rawInput: string,
  requestKey: string,
  context: {
    previousSearchPlan: SearchPlan | null;
    previousGroundedItems: GroundedItem[];
  },
): Promise<RunResult> {
  const startedAt = Date.now();

  // 创建用户消息和待定 assistant 消息
  const userMsg = await createUserMessage(conversationId, rawInput);
  if (!userMsg.ok) throw new Error('Failed to create user message');

  const pendingMsg = await createPendingAssistantMessage(conversationId);
  if (!pendingMsg.ok) throw new Error('Failed to create pending assistant message');

  // 更新标题（首条消息后）
  void updateConversationTitle(conversationId, rawInput);

  // 创建 run 记录
  const run = await prisma.aiAgentRun.create({
    data: {
      conversationId,
      userId,
      requestKey,
      userMessageId: userMsg.value.id,
      assistantMessageId: pendingMsg.value.id,
      status: 'running',
      startedAt: new Date(),
    },
  });

  // 初始状态
  let state: AgentRunState = {
    runId: run.id,
    conversationId,
    userId,
    rawInput,
    intent: null,
    previousSearchPlan: context.previousSearchPlan,
    searchPlan: null,
    referencedItemId: null,
    groundedItems: [],
    generatedMarkdown: '',
    finalMarkdown: '',
    isSearch: false,
    nodeErrors: [],
    startedAt,
  };

  try {
    // ── ROUTE_INTENT ─────────────────────────────────────────────────
    const intentResult = classifyIntent({
      rawInput: state.rawInput,
      previousSearchPlan: state.previousSearchPlan,
      previousGroundedItems: context.previousGroundedItems,
    });

    state.intent = intentResult.intent;
    state.searchPlan = intentResult.searchPlan;
    state.referencedItemId = intentResult.referencedItemId;

    await checkpoint(run.id, 'ROUTE_INTENT', state);

    // ── 检索阶段 ─────────────────────────────────────────────────────
    if (
      intentResult.intent === 'item_search_new' ||
      intentResult.intent === 'item_search_refine' ||
      intentResult.intent === 'item_search_more'
    ) {
      state.isSearch = true;

      if (state.searchPlan !== null) {
        const retrieval = await retrieveItems(state.searchPlan);
        state.groundedItems = retrieval.items;
        if (!retrieval.keywordOk) {
          state.nodeErrors.push({ node: 'RETRIEVE_KEYWORD', code: 'keyword_search_failed' });
        }
        if (!retrieval.semanticOk) {
          state.nodeErrors.push({ node: 'RETRIEVE_SEMANTIC', code: 'semantic_search_failed' });
        }
      }
    }

    if (intentResult.intent === 'item_reference_detail' && intentResult.referencedItemId !== null) {
      state.isSearch = true;
      // 从上一轮结果中找到引用商品
      const refItem = context.previousGroundedItems.find(
        (g) => g.itemId === intentResult.referencedItemId,
      );
      if (refItem !== undefined) {
        state.groundedItems = [refItem];
      }
    }

    await checkpoint(run.id, 'RETRIEVE', state);

    // ── 构造消息 ─────────────────────────────────────────────────────
    const messages = buildMessages(state);

    // ── GENERATE_RESPONSE ─────────────────────────────────────────────
    const chatResult = await chatCompletion(messages);

    if (chatResult.ok) {
      state.generatedMarkdown = chatResult.value.content;
    } else {
      state.nodeErrors.push({ node: 'GENERATE_RESPONSE', code: chatResult.error });
    }

    await checkpoint(run.id, 'GENERATE_RESPONSE', state);

    // ── VALIDATE_RESPONSE ─────────────────────────────────────────────
    if (chatResult.ok && state.generatedMarkdown.length > 0) {
      const validated = validateResponse(
        state.generatedMarkdown,
        state.groundedItems,
        state.isSearch,
      );
      state.finalMarkdown = validated.contentMarkdown;
    } else if (state.isSearch && state.groundedItems.length > 0) {
      // LLM 失败但有搜索结果 → 模板降级
      const validated = validateResponse('', state.groundedItems, true);
      state.finalMarkdown = validated.contentMarkdown;
    } else if (state.isSearch) {
      const validated = validateResponse('', [], true);
      state.finalMarkdown = validated.contentMarkdown;
    } else {
      const validated = validateResponse('', [], false);
      state.finalMarkdown = validated.contentMarkdown;
    }

    await checkpoint(run.id, 'VALIDATE_RESPONSE', state);

    // ── PERSIST_RESULT ────────────────────────────────────────────────
    await completeAssistantMessage(
      pendingMsg.value.id,
      state.finalMarkdown,
      state.groundedItems.map((g) => g.itemId),
    );

    await prisma.aiAgentRun.update({
      where: { id: run.id },
      data: {
        status: 'completed',
        completedAt: new Date(),
        stateJson: state as unknown as Record<string, unknown>,
      },
    });

    void touchConversation(conversationId);

    return {
      runId: run.id,
      userMessageId: userMsg.value.id,
      assistantMessageId: pendingMsg.value.id,
      contentMarkdown: state.finalMarkdown,
      itemCards: state.groundedItems,
      status: 'completed',
    };
  } catch (err) {
    logger.error({ err, runId: run.id }, 'Agent run failed');

    const validated = validateResponse('', state.groundedItems, state.isSearch);
    state.finalMarkdown = validated.contentMarkdown;

    try {
      await completeAssistantMessage(
        pendingMsg.value.id,
        state.finalMarkdown,
        state.groundedItems.map((g) => g.itemId),
      );
    } catch {
      void failAssistantMessage(pendingMsg.value.id, 'internal_error');
    }

    try {
      const now = new Date();
      await prisma.aiAgentRun.update({
        where: { id: run.id },
        data: {
          status: 'failed',
          completedAt: now,
          stateJson: state as unknown as Record<string, unknown>,
          errorCode: 'internal_error',
        },
      });
    } catch {
      // best-effort
    }

    return {
      runId: run.id,
      userMessageId: userMsg.value.id,
      assistantMessageId: pendingMsg.value.id,
      contentMarkdown: state.finalMarkdown,
      itemCards: state.groundedItems,
      status: 'failed',
    };
  }
}

// ─── Prompt 构造 ─────────────────────────────────────────────────────────

function buildMessages(state: AgentRunState): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: SYSTEM_PROMPT }];

  if (state.isSearch && state.groundedItems.length > 0) {
    const itemLines = state.groundedItems
      .map(
        (it, idx) =>
          `${idx + 1}. item_id=${it.itemId}; name=${it.name}; price=${(it.priceCents / 100).toFixed(2)};`,
      )
      .join('\n');

    const userPrompt = SEARCH_USER_PROMPT_TEMPLATE.replace('{userInput}', state.rawInput).replace(
      '{itemLines}',
      itemLines,
    );
    messages.push({ role: 'user', content: userPrompt });
  } else {
    messages.push({ role: 'user', content: state.rawInput });
  }

  return messages;
}

// ─── 检查点 ──────────────────────────────────────────────────────────────

async function checkpoint(runId: number, node: string, state: AgentRunState): Promise<void> {
  try {
    await prisma.aiAgentRun.update({
      where: { id: runId },
      data: {
        currentNode: node,
        stateJson: state as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });
  } catch (err) {
    logger.warn({ err, runId, node }, 'Checkpoint update failed');
  }
}

// ─── 流式执行 ────────────────────────────────────────────────────────────

export async function executeAgentRunStream(
  conversationId: number,
  userId: number,
  rawInput: string,
  requestKey: string,
  context: { previousSearchPlan: SearchPlan | null; previousGroundedItems: GroundedItem[] },
  userMessageId: number,
  assistantMessageId: number,
  emit: (event: { type: string; seq: number; [k: string]: unknown }) => void,
  signal: AbortSignal,
): Promise<void> {
  emit({ type: 'run_start', seq: 0, run_id: 0, assistant_message_id: assistantMessageId });

  // ROUTE_INTENT
  const intentResult = classifyIntent({
    rawInput,
    previousSearchPlan: context.previousSearchPlan,
    previousGroundedItems: context.previousGroundedItems,
  });

  // RETRIEVE
  let groundedItems: GroundedItem[] = [];
  if (
    intentResult.intent === 'item_search_new' ||
    intentResult.intent === 'item_search_refine' ||
    intentResult.intent === 'item_search_more'
  ) {
    emit({ type: 'phase', seq: 0, phase: 'retrieving' });

    if (intentResult.searchPlan !== null && !signal.aborted) {
      const retrieval = await retrieveItems(intentResult.searchPlan);
      groundedItems = retrieval.items;
    }
  }

  if (
    intentResult.intent === 'item_reference_detail' &&
    intentResult.referencedItemId !== null
  ) {
    const ref = context.previousGroundedItems.find(
      (g) => g.itemId === intentResult.referencedItemId,
    );
    if (ref !== undefined) groundedItems = [ref];
  }

  // 商品卡片事件
  if (groundedItems.length > 0) {
    emit({
      type: 'item_cards',
      seq: 0,
      items: groundedItems.map((it) => ({
        item_id: it.itemId,
        name: it.name,
        price: (it.priceCents / 100).toFixed(2),
      })),
    });
  }

  const isSearch = groundedItems.length > 0;

  if (signal.aborted) return;
  emit({ type: 'phase', seq: 0, phase: 'generating' });

  // GENERATE
  const messages = buildMessages({
    runId: 0, conversationId, userId, rawInput,
    intent: intentResult.intent, previousSearchPlan: context.previousSearchPlan,
    searchPlan: intentResult.searchPlan, referencedItemId: intentResult.referencedItemId,
    groundedItems, generatedMarkdown: '', finalMarkdown: '', isSearch,
    nodeErrors: [], startedAt: Date.now(),
  });

  const chatResult = await chatCompletion(messages);

  if (signal.aborted) return;

  let finalMarkdown: string;

  if (chatResult.ok) {
    // 流式输出内容
    const content = chatResult.value.content;
    const { typewriterStream } = await import('./stream.service');
    await typewriterStream(content, emit, signal);

    const validated = validateResponse(content, groundedItems, isSearch);
    finalMarkdown = validated.contentMarkdown;
  } else {
    // 降级
    const validated = validateResponse('', groundedItems, isSearch);
    finalMarkdown = validated.contentMarkdown;
  }

  emit({
    type: 'done',
    seq: 0,
    content_markdown: finalMarkdown,
    status: chatResult.ok ? 'completed' : 'failed',
  });

  // PERSIST
  try {
    await completeAssistantMessage(assistantMessageId, finalMarkdown, groundedItems.map((g) => g.itemId));
    await prisma.aiAgentRun.create({
      data: {
        conversationId, userId, requestKey,
        userMessageId, assistantMessageId,
        status: chatResult.ok ? 'completed' : 'failed',
        startedAt: new Date(),
        completedAt: new Date(),
      },
    });
    void touchConversation(conversationId);
  } catch (err) {
    logger.error({ err }, 'Failed to persist stream result');
  }
}
