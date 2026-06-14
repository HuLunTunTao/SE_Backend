// Tool Registry —— 注册和校验工具

import type { OpenAiToolDefinition, ParsedToolCall } from '../chat-completion-client.service';
import type { ToolDefinition, AgentExecutionContext, ExecutedToolCall, UiArtifact, ToolResult } from './types';
import { searchItemsTool } from './search-items.tool';
import { getItemDetailTool } from './get-item-detail.tool';
import { compareItemsTool } from './compare-items.tool';
import { calculateTool } from './calculate.tool';
import { getPlatformHelpTool } from './get-platform-help.tool';
import { prisma } from '../../../../database/db-client';
import { logger } from '../../../../utils/logger';

const registry: Map<string, ToolDefinition<unknown, unknown>> = new Map();

function register<TArgs, TResult>(def: ToolDefinition<TArgs, TResult>): void {
  registry.set(def.name, def as unknown as ToolDefinition<unknown, unknown>);
}

register(searchItemsTool);
register(getItemDetailTool);
register(compareItemsTool);
register(calculateTool);
register(getPlatformHelpTool);

export function getAgentToolDefinitions(): OpenAiToolDefinition[] {
  return [...registry.values()].map((d) => ({
    type: 'function' as const,
    function: { name: d.name, description: d.description, parameters: d.parameters },
  }));
}

export function getToolByName(name: string): ToolDefinition<unknown, unknown> | null {
  return registry.get(name) ?? null;
}

export async function executeRegisteredTool(
  call: ParsedToolCall,
  context: AgentExecutionContext,
): Promise<ExecutedToolCall> {
  const toolName = call.function.name;
  const tool = getToolByName(toolName);

  // 1. 拒绝未知工具
  if (tool === null) {
    return buildToolError(call.id, toolName, 'UNKNOWN_TOOL', '未知工具');
  }

  // 2. 只允许 read_only
  if (tool.risk !== 'read_only') {
    return buildToolError(call.id, toolName, 'FORBIDDEN', '该工具不可用');
  }

  // 3. 解析 arguments
  let rawArgs: unknown;
  try {
    rawArgs = JSON.parse(call.function.arguments);
  } catch {
    return buildToolError(call.id, toolName, 'INVALID_ARGS_JSON', '参数格式错误');
  }

  // 4. 校验参数
  const validated = tool.validateArgs(rawArgs);
  if (!validated.ok) {
    return buildToolError(call.id, toolName, 'INVALID_ARGS', validated.error);
  }

  // 5. 执行工具（带超时）
  const startedAt = Date.now();
  let status = 'succeeded';
  let result: unknown;
  let errorCode: string | undefined;

  try {
    const signal = AbortSignal.timeout(tool.timeoutMs);
    const combined = AbortSignal.any([signal, context.signal]);
    result = await Promise.race([
      tool.execute(validated.value, { ...context, signal: combined }),
      new Promise<never>((_, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        combined.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } catch (err) {
    status = err instanceof DOMException && err.name === 'AbortError' ? 'timed_out' : 'failed';
    errorCode = status === 'timed_out' ? 'TIMEOUT' : 'EXECUTION_FAILED';
    result = { ok: false, error: errorCode, message: '工具执行失败', retryable: false };
  }

  const durationMs = Date.now() - startedAt;
  const toolResult = result as ToolResult<unknown>;

  // 6. 记录审计
  void recordAudit(context.runId, call.id, toolName, validated.value, status, toolResult, errorCode, durationMs);

  // 7. 截断结果
  const truncated = truncateResult(toolResult);
  const uiArtifacts: UiArtifact[] = tool.buildUiArtifacts(truncated);

  return {
    toolCallId: call.id,
    toolName,
    ok: truncated.ok,
    toolMessage: {
      role: 'tool',
      tool_call_id: call.id,
      content: JSON.stringify(truncated),
    },
    uiArtifacts,
    errorCode,
  };
}

// ─── 辅助 ────────────────────────────────────────────────────────────────

function buildToolError(callId: string, toolName: string, code: string, msg: string): ExecutedToolCall {
  return {
    toolCallId: callId,
    toolName,
    ok: false,
    toolMessage: {
      role: 'tool',
      tool_call_id: callId,
      content: JSON.stringify({ ok: false, error: code, message: msg, retryable: false }),
    },
    uiArtifacts: [],
    errorCode: code,
  };
}

function truncateResult(r: { ok: boolean; data?: unknown; [k: string]: unknown }): { ok: boolean; data?: unknown; [k: string]: unknown } {
  const json = JSON.stringify(r);
  if (json.length <= 12000) return r;
  // 截断：只返回摘要
  return {
    ok: r.ok,
    error: r.error,
    message: r.message ?? '(结果过长已截断)',
    meta: { truncated: true, original_size: json.length },
  };
}

async function recordAudit(
  runId: number, toolCallId: string, toolName: string,
  args: unknown, status: string, result: unknown, errorCode: string | undefined, durationMs: number,
): Promise<void> {
  try {
    await prisma.aiToolExecution.create({
      data: {
        runId, toolCallId, toolName,
        argumentsJson: args as object,
        status,
        resultSummaryJson: safeSummaryJson(result),
        errorCode,
        durationMs,
        completedAt: new Date(),
      },
    });
  } catch (err) {
    logger.warn({ err, runId, toolCallId }, 'Failed to record tool audit');
  }
}

function safeSummaryJson(result: unknown): object | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  return {
    ok: r['ok'],
    error: r['error'],
    message: r['message'],
    data_type: r['data'] !== undefined ? typeof r['data'] : 'undefined',
  };
}
