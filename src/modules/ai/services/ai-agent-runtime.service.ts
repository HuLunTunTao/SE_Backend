// 统一 Agent Runtime —— 唯一模型与工具执行入口
//
// 使用 AI SDK streamText 作为核心引擎。
// 流式和非流式接口均通过本模块执行，通过 AgentEvent 流统一输出。
//
// 约束（保留现有业务限制）：
// - 最多 6 个步骤（stepCountIs(6)）
// - 最多 8 次工具调用
// - 相同工具+参数最多重复 2 次（在 onStepFinish 中检查）
// - 总超时 35s

import { streamText, stepCountIs } from 'ai';
import type { ModelMessage } from 'ai';

import { createUserAgentModel } from './ai-model-factory.service';
import { loadConversationContext } from './conversation-context.service';
import { buildAgentTools, getToolUiBuilder } from './ai-sdk-tools/index';
import type { OpenAiMessage } from './chat-completion-client.service';
import type { AgentExecutionContext, UiArtifact, ToolResult } from './tools/types';
import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import { logger } from '../../../utils/logger';

// ─── 配置 ──────────────────────────────────────────────────────────────────

const MAX_RUN_MS = 35_000;

// ─── 事件类型 ──────────────────────────────────────────────────────────────

export type AgentEvent =
  | { type: 'run_started'; runId: number; assistantMessageId: number }
  | { type: 'phase_changed'; phase: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call_started'; toolCallId: string; toolName: string }
  | { type: 'tool_call_completed'; toolCallId: string; toolName: string; artifacts: UiArtifact[] }
  | {
      type: 'item_cards';
      items: { item_id: number; name: string; price: string; cover_image: string | null }[];
    }
  | { type: 'completed'; contentMarkdown: string; artifacts: UiArtifact[]; runId: number }
  | { type: 'failed'; code: string; recoverable: boolean; runId: number };

// ─── 输入/输出 ─────────────────────────────────────────────────────────────

export interface AgentRunInput {
  conversationId: number;
  userId: number;
  userMessage: string;
  userMessageId: number;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  contentMarkdown: string;
  artifacts: UiArtifact[];
  runId: number;
  assistantMessageId: number;
  stopReason: string;
  modelCallCount: number;
  toolCallCount: number;
}

export type AgentEventCallback = (event: AgentEvent) => void;

// ─── 非流式入口 ────────────────────────────────────────────────────────────

export async function runAiAgent(input: AgentRunInput): Promise<AgentRunResult> {
  return runAiAgentStreaming(input, () => {
    /* 非流式入口:忽略流事件 */
  });
}

// ─── 流式入口（统一核心）───────────────────────────────────────────────────

export async function runAiAgentStreaming(
  input: AgentRunInput,
  onEvent: AgentEventCallback,
): Promise<AgentRunResult> {
  const startedAt = Date.now();
  const signal = input.signal ?? new AbortController().signal;

  // 1. 创建模型（warm 命中 resolveProvider 内存缓存时近 0 ms；冷启动一次 DB 查询）
  const modelResult = await createUserAgentModel();
  if (!modelResult.ok) {
    onEvent({ type: 'failed', code: modelResult.error, recoverable: false, runId: 0 });
    return emptyResult(modelResult.error);
  }
  const { model, provider } = modelResult.value;
  const useTools = provider.supportsTools;

  // 2 + 3. 并发：写 pending 行（aiMessage + aiAgentRun）与加载历史上下文。
  // 二者互不依赖：lifecycle 内部 aiAgentRun.assistantMessageId FK 仍要求先写 aiMessage,
  // 但 loadConversationContext 只查既往已 completed 的消息，跟本轮新生成的 pending 行无关。
  // 节省 min(lifecycle, ctx) 的 DB 串行往返时间。
  const [lifecycle, ctx] = await Promise.all([
    prepareRunLifecycle(input.conversationId, input.userId, input.userMessageId),
    loadConversationContext(input.conversationId, input.userMessage),
  ]);
  onEvent({
    type: 'run_started',
    runId: lifecycle.runId,
    assistantMessageId: lifecycle.assistantMessageId,
  });
  onEvent({ type: 'phase_changed', phase: 'context_loaded' });

  // 4. 构建工具 + agent 上下文
  const agentCtx: AgentExecutionContext = {
    userId: input.userId,
    conversationId: input.conversationId,
    runId: lifecycle.runId,
    startedAt,
    signal,
  };
  const toolSet = useTools ? buildAgentTools(agentCtx) : undefined;

  // 5. 收集器
  let contentMarkdown = '';
  const artifacts: UiArtifact[] = [];
  let modelCallCount = 0;
  let toolCallCount = 0;
  const callSignatures = new Map<string, number>();
  let stopReason = 'final_answer';
  let runFailed = false;

  try {
    const messages = convertToModelMessages(ctx.messages);

    // 组装 streamText 选项（条件包含 tools 以兼容 exactOptionalPropertyTypes）
    const streamOptions: Parameters<typeof streamText>[0] = {
      model,
      messages,
      toolChoice: useTools ? 'auto' : 'none',
      stopWhen: [stepCountIs(6)],
      maxOutputTokens: 1024,
      temperature: 0.2,
      abortSignal: signal,
      onChunk: ({ chunk }) => {
        // 真实模型文本增量 → 流式输出
        if (chunk.type === 'text-delta') {
          onEvent({ type: 'text_delta', delta: chunk.text });
          contentMarkdown += chunk.text;
        }
      },
      onStepFinish: (step) => {
        modelCallCount += 1;

        // 超时检查
        if (Date.now() - startedAt > MAX_RUN_MS) {
          stopReason = 'deadline_exceeded';
        }

        // 工具调用次数检查
        if (step.toolCalls.length > 0) {
          for (const tc of step.toolCalls) {
            toolCallCount += 1;
            if (toolCallCount > 8) {
              stopReason = 'tool_call_limit';
            }

            // 重复调用检查
            const rawInput =
              'input' in tc && tc.input !== undefined
                ? typeof tc.input === 'string'
                  ? tc.input
                  : JSON.stringify(tc.input)
                : '{}';
            const sig = toolCallSignature(tc.toolName, rawInput);
            const repeated = (callSignatures.get(sig) ?? 0) + 1;
            callSignatures.set(sig, repeated);
            if (repeated > 2) {
              stopReason = 'repeated_call';
            }
          }
        }

        // 收集 tool results → artifacts
        if (step.toolResults.length > 0) {
          for (const tr of step.toolResults) {
            const uiBuilder = getToolUiBuilder(tr.toolName);
            if (uiBuilder !== null) {
              try {
                const r = tr.output as ToolResult<unknown>;
                if (r.ok) {
                  const built = uiBuilder(r);
                  artifacts.push(...built);
                  if (built.length > 0) {
                    onEvent({
                      type: 'item_cards',
                      items: built.map((a: UiArtifact) => ({
                        item_id: a.itemId,
                        name: a.name,
                        price: a.price,
                        cover_image: a.coverImage,
                      })),
                    });
                  }
                }
              } catch (artifactErr) {
                logger.warn(
                  { err: artifactErr, toolName: tr.toolName },
                  'UI artifact build failed',
                );
              }
            }
          }
        }
      },
    };

    // 条件添加 tools（避免 exactOptionalPropertyTypes 报错）
    if (toolSet !== undefined) {
      // AiSdkToolSet 与 AI SDK 的 ToolSet 结构兼容,但缺少索引签名,经 unknown 中转再断言
      streamOptions.tools = toolSet as unknown as NonNullable<typeof streamOptions.tools>;
    }

    const result = streamText(streamOptions);

    // 消费 fullStream 以驱动整个流程
    for await (const part of result.fullStream) {
      void part;
    }

    // 获取最终文本
    const finalText = await result.text;
    if (finalText.length > 0 && finalText !== contentMarkdown) {
      contentMarkdown = finalText;
    }
  } catch (err) {
    runFailed = true;
    const msg = err instanceof Error ? err.message : String(err);
    stopReason =
      msg.includes('abort') || msg.includes('AbortError') ? 'cancelled' : 'runtime_error';
    logger.warn({ err, runId: lifecycle.runId }, 'Agent run failed');
  }

  // 6. 失败处理
  if (runFailed) {
    const code = stopReason === 'cancelled' ? 'cancelled' : 'internal_error';
    onEvent({ type: 'failed', code, recoverable: code !== 'cancelled', runId: lifecycle.runId });

    if (contentMarkdown.length === 0) {
      contentMarkdown =
        artifacts.length > 0
          ? '抱歉，本次查询未能在限定时间内完成。以下是已找到的商品。'
          : '抱歉，回复生成失败，请稍后重试。';
    }

    await failRunLifecycle(lifecycle.assistantMessageId, lifecycle.runId, code);
  }

  // 7. 完成生命周期
  if (!runFailed) {
    await completeRunLifecycle(
      lifecycle.assistantMessageId,
      lifecycle.runId,
      contentMarkdown,
      artifacts,
      stopReason,
      modelCallCount,
      toolCallCount,
      provider.modelName,
    );

    onEvent({
      type: 'completed',
      contentMarkdown,
      artifacts,
      runId: lifecycle.runId,
    });
  }

  return {
    contentMarkdown,
    artifacts,
    runId: lifecycle.runId,
    assistantMessageId: lifecycle.assistantMessageId,
    stopReason,
    modelCallCount,
    toolCallCount,
  };
}

// ─── 消息转换 ──────────────────────────────────────────────────────────────

function convertToModelMessages(messages: OpenAiMessage[]): ModelMessage[] {
  return messages.map((m): ModelMessage => {
    if (m.role === 'system') {
      return { role: 'system', content: m.content };
    }
    if (m.role === 'user') {
      return { role: 'user', content: m.content };
    }
    if (m.role === 'assistant') {
      return { role: 'assistant', content: m.content ?? '' };
    }
    if (m.role === 'tool') {
      // 历史 tool 消息仅用于完整上下文，output 格式不重要

      return {
        role: 'tool' as const,
        content: [
          {
            type: 'tool-result' as const,
            toolCallId: m.tool_call_id,
            toolName: '',
            output: { type: 'text' as const, value: m.content },
          } as Extract<ModelMessage, { role: 'tool' }>['content'][number],
        ],
      };
    }
    return { role: 'user', content: '' };
  });
}

// ─── 签名 ──────────────────────────────────────────────────────────────────

function toolCallSignature(name: string, argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson);
    const sorted = sortKeys(parsed);
    return `${name}:${JSON.stringify(sorted)}`;
  } catch {
    return `${name}:${argsJson}`;
  }
}

function sortKeys(obj: unknown): unknown {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sortKeys);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
    sorted[key] = sortKeys((obj as Record<string, unknown>)[key]);
  }
  return sorted;
}

// ─── 生命周期 ──────────────────────────────────────────────────────────────

interface RunLifecycle {
  runId: number;
  assistantMessageId: number;
  requestKey: string;
}

async function prepareRunLifecycle(
  conversationId: number,
  userId: number,
  userMessageId: number,
): Promise<RunLifecycle> {
  const requestKey = `${conversationId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

  const pending = await prisma.aiMessage.create({
    data: {
      conversationId,
      role: 'assistant',
      contentMarkdown: '',
      status: 'pending',
    },
  });

  const run = await prisma.aiAgentRun.create({
    data: {
      conversationId,
      userId,
      requestKey,
      userMessageId,
      assistantMessageId: pending.id,
      status: 'running',
      stateJson: {},
      startedAt: new Date(),
    } satisfies Prisma.AiAgentRunUncheckedCreateInput,
  });

  return { runId: run.id, assistantMessageId: pending.id, requestKey };
}

async function completeRunLifecycle(
  assistantMessageId: number,
  runId: number,
  contentMarkdown: string,
  artifacts: UiArtifact[],
  stopReason: string,
  modelCallCount: number,
  toolCallCount: number,
  modelName: string,
): Promise<void> {
  try {
    await prisma.aiMessage.update({
      where: { id: assistantMessageId },
      data: {
        contentMarkdown,
        status: 'completed',
        retrievedItemIds: artifacts.map((a) => a.itemId),
      },
    });

    await prisma.aiAgentRun.update({
      where: { id: runId },

      data: {
        status: 'completed',
        stateJson: {
          stopReason,
          modelCallCount,
          toolCallCount,
          modelName,
          completedAt: Date.now(),
        },
      } satisfies Prisma.AiAgentRunUncheckedUpdateInput,
    });

    const msg = await prisma.aiMessage.findUnique({
      where: { id: assistantMessageId },
      select: { conversationId: true },
    });
    if (msg !== null) {
      await prisma.aiConversation.update({
        where: { id: msg.conversationId },
        data: { lastMessageAt: new Date() },
      });
    }
  } catch (err) {
    logger.error({ err, runId, assistantMessageId }, 'Failed to complete run lifecycle');
  }
}

export async function failRunLifecycle(
  assistantMessageId: number,
  runId: number,
  errorCode: string,
): Promise<void> {
  try {
    if (assistantMessageId > 0) {
      await prisma.aiMessage.update({
        where: { id: assistantMessageId },
        data: { status: 'failed', contentMarkdown: `[${errorCode}]` },
      });
    }
    if (runId > 0) {
      await prisma.aiAgentRun.update({
        where: { id: runId },
        data: {
          status: 'failed',
          stateJson: { error: errorCode, failedAt: Date.now() },
        } satisfies Prisma.AiAgentRunUncheckedUpdateInput,
      });
    }
  } catch (err) {
    logger.error({ err, runId, assistantMessageId }, 'Failed to mark run as failed');
  }
}

function emptyResult(reason: string): AgentRunResult {
  return {
    contentMarkdown: '抱歉，AI 服务暂时不可用，请稍后重试。',
    artifacts: [],
    runId: 0,
    assistantMessageId: 0,
    stopReason: reason,
    modelCallCount: 0,
    toolCallCount: 0,
  };
}
