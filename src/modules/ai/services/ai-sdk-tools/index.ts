// AI SDK 工具适配层
//
// 将现有 5 个只读工具包装为 AI SDK Tool，供 streamText/generateText 使用。
// 每个工具复用现有业务逻辑、校验和审计，不重写数据库查询和业务规则。
//
// 使用方式：每个请求调用 buildAgentTools(ctx) 创建带上下文闭包的工具集合。

import type { Tool } from 'ai';
import { zodSchema } from 'ai';

import type { AgentExecutionContext, ToolResult, UiArtifact } from '../tools/types';

import { searchItemsTool } from '../tools/search-items.tool';
import { getItemDetailTool } from '../tools/get-item-detail.tool';
import { compareItemsTool } from '../tools/compare-items.tool';
import { calculateTool } from '../tools/calculate.tool';
import { getPlatformHelpTool } from '../tools/get-platform-help.tool';
import { displayItemsTool } from '../tools/display-items.tool';
import { recommendForMeTool } from '../tools/recommend-for-me.tool';

import { prisma } from '../../../../database/db-client';
import { Prisma } from '../../../../database/schema/client';
import { logger } from '../../../../utils/logger';

import { z } from 'zod/v4';

// ─── Zod Schemas ───────────────────────────────────────────────────────────

const searchItemsSchema = z.object({
  想找什么: z
    .string()
    .min(1)
    .max(120)
    .describe(
      '用户想找的核心商品名称或需求，使用中文，例如：水杯、台灯、高数教材、iPhone 13。不要把价格、地点、成色写进这里。',
    ),
  分类: z
    .string()
    .max(50)
    .optional()
    .describe(
      '用户提到的商品分类中文原话，例如：教材、数码、宿舍用品、办公用品、运动户外。没有明确分类就不填。',
    ),
  成色: z
    .string()
    .max(30)
    .optional()
    .describe(
      '用户要求的商品成色中文原话或近义词，例如：全新、未拆封、几乎全新、九五新、轻微使用、明显使用、有瑕疵、坏的。',
    ),
  交易地点: z
    .array(z.string().max(30))
    .max(6)
    .optional()
    .describe(
      '用户要求的交易地点中文词数组，例如：["东校区"]、["东区", "西区"]、["线上"]。没有明确地点就不填。',
    ),
  最低价: z.number().min(0).optional().describe('最低价格，单位为元。'),
  最高价: z.number().min(0).optional().describe('最高价格，单位为元。'),
  排序: z
    .string()
    .max(30)
    .optional()
    .describe(
      '排序方式中文原话，例如：相关优先、最新发布、价格从低到高、价格从高到低、便宜优先、贵的优先。默认相关优先。',
    ),
  数量: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('最多返回多少个商品，默认 5，上限 20。'),
  排除商品ID: z
    .array(z.number().int().positive())
    .max(50)
    .optional()
    .describe('不想重复返回的商品 ID，用于换一批或更多结果。'),
});

const getItemDetailSchema = z.object({
  item_id: z.number().int().min(1).describe('商品 ID'),
});

const compareItemsSchema = z.object({
  item_ids: z
    .array(z.number().int().min(1))
    .min(2)
    .max(5)
    .describe('要比较的商品 ID 列表（2-5 个）'),
  dimensions: z
    .array(z.enum(['price', 'condition', 'location', 'category', 'description']))
    .min(1)
    .max(5)
    .describe('比较维度'),
});

const calculateSchema = z.object({
  expression: z.string().min(1).max(200).describe('数学表达式，支持 + - * / % 和括号'),
});

const displayItemsSchema = z.object({
  item_ids: z
    .array(z.number().int().min(1))
    .min(1)
    .max(5)
    .describe('要展示的商品 ID 列表，建议 1-5 个'),
});

const recommendForMeSchema = z.object({
  数量: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('最多返回多少个商品，默认 5，上限 20。'),
  排除商品ID: z
    .array(z.number().int().positive())
    .max(50)
    .optional()
    .describe('不想重复返回的商品 ID，用于"换一批"。'),
});

const helpTopics = [
  'publishing',
  'buying',
  'payment_simulation',
  'dispute',
  'reporting',
  'verification',
  'image_search',
] as const;
const getPlatformHelpSchema = z.object({
  topic: z.enum(helpTopics).describe('帮助主题'),
});

// ─── 工具工厂 ──────────────────────────────────────────────────────────────

export interface AiSdkToolSet {
  search_items: Tool;
  recommend_for_me: Tool;
  get_item_detail: Tool;
  compare_items: Tool;
  calculate: Tool;
  get_platform_help: Tool;
  display_items: Tool;
}

/**
 * 为当前请求构建 AI SDK 工具集合。
 * 每个工具的 execute 函数通过闭包持有 AgentExecutionContext。
 */
export function buildAgentTools(ctx: AgentExecutionContext): AiSdkToolSet {
  return {
    search_items: wrapExistingTool(searchItemsTool, searchItemsSchema, ctx, (output: unknown) => {
      const o = output as Record<string, unknown> | null | undefined;
      if (!o?.['ok']) {
        const msg = o?.['message'];
        return `搜索失败: ${typeof msg === 'string' ? msg : '未知错误'}`;
      }
      const data = o['data'] as
        | {
            items?: {
              item_id: number;
              name: string;
              price: string;
              condition_label: string;
              trade_location_labels: string[];
            }[];
            total?: number;
            normalized_query?: {
              condition_label?: string | null;
              trade_location_labels?: string[];
              sort?: string;
            };
            warnings?: string[];
          }
        | undefined;
      if (data?.items === undefined || data.items.length === 0) return '未找到匹配的商品。';
      const lines = data.items.map((it) => {
        const locs = it.trade_location_labels?.length ? it.trade_location_labels.join('、') : '';
        return `item_id=${it.item_id}, ${it.name}, ¥${it.price}, ${it.condition_label}${locs ? ', ' + locs : ''}`;
      });
      let result = `找到 ${data.total ?? data.items.length} 件商品:\n${lines.join('\n')}`;
      if (data.normalized_query) {
        const nq = data.normalized_query;
        const parts: string[] = [];
        if (nq.condition_label) parts.push(`成色筛选: ${nq.condition_label}`);
        if (nq.trade_location_labels?.length)
          parts.push(`地点筛选: ${nq.trade_location_labels.join('、')}`);
        if (nq.sort) parts.push(`排序: ${nq.sort}`);
        if (parts.length > 0) result += `\n[筛选条件: ${parts.join(' | ')}]`;
      }
      return result;
    }),
    get_item_detail: wrapExistingTool(getItemDetailTool, getItemDetailSchema, ctx),
    compare_items: wrapExistingTool(compareItemsTool, compareItemsSchema, ctx),
    calculate: wrapExistingTool(calculateTool, calculateSchema, ctx),
    get_platform_help: wrapExistingTool(getPlatformHelpTool, getPlatformHelpSchema, ctx),
    display_items: wrapExistingTool(displayItemsTool, displayItemsSchema, ctx),
    recommend_for_me: wrapExistingTool(
      recommendForMeTool,
      recommendForMeSchema,
      ctx,
      (output: unknown) => {
        const o = output as Record<string, unknown> | null | undefined;
        if (!o?.['ok']) {
          const code = typeof o?.['error'] === 'string' ? o['error'] : '';
          const msg = typeof o?.['message'] === 'string' ? o['message'] : '推荐失败';
          if (code === 'cold_start') {
            return `推荐失败 (cold_start): ${msg} 请反问用户具体类别后再调用 search_items 搜索。`;
          }
          return `推荐失败: ${msg}`;
        }
        const data = o['data'] as
          | {
              items?: {
                item_id: number;
                name: string;
                price: string;
                condition_label: string;
                trade_location_labels: string[];
              }[];
              total?: number;
              signal_summary?: {
                favorite_count?: number;
                purchase_count?: number;
              } | null;
            }
          | undefined;
        if (data?.items === undefined || data.items.length === 0) {
          return '暂无符合偏好的在售商品。';
        }
        const lines = data.items.map((it) => {
          const locs = it.trade_location_labels?.length ? it.trade_location_labels.join('、') : '';
          return `item_id=${it.item_id}, ${it.name}, ¥${it.price}, ${it.condition_label}${locs ? ', ' + locs : ''}`;
        });
        let result = `基于偏好为你挑选了 ${data.total ?? data.items.length} 件商品:\n${lines.join('\n')}`;
        const sig = data.signal_summary;
        if (sig) {
          result += `\n[兴趣信号: 收藏 ${sig.favorite_count ?? 0} 件 · 有效购买 ${sig.purchase_count ?? 0} 件]`;
        }
        return result;
      },
    ),
  };
}

/**
 * 获取工具对应的 UiArtifact 构建器（用于在 agent runtime 中提取商品卡片等 UI 元素）。
 */
export function getToolUiBuilder(
  toolName: string,
): ((result: ToolResult<unknown>) => UiArtifact[]) | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const map: Record<string, { buildUiArtifacts: (result: ToolResult<any>) => UiArtifact[] }> = {
    display_items: displayItemsTool,
  };
  const def = map[toolName];
  if (def === undefined) return null;
  return (result: ToolResult<unknown>) => def.buildUiArtifacts(result);
}

// ─── Tool 包装器 ───────────────────────────────────────────────────────────

function wrapExistingTool<TArgs>(
  def: {
    name: string;
    description: string;
    timeoutMs: number;
    validateArgs: (raw: unknown) => { ok: true; value: TArgs } | { ok: false; error: string };
    execute: (args: TArgs, ctx: AgentExecutionContext) => Promise<ToolResult<unknown>>;
  },
  schema: ReturnType<typeof z.object>,
  ctx: AgentExecutionContext,
  toModelOutput?: (output: unknown) => string,
): Tool {
  const toolObj: Tool = {
    description: def.description,
    inputSchema: zodSchema(schema),
    execute: async (input: unknown): Promise<ToolResult<unknown>> => {
      // 1. 用现有校验器验证
      const validated = def.validateArgs(input);
      if (!validated.ok) {
        return { ok: false, error: 'INVALID_ARGS', message: validated.error, retryable: false };
      }

      // 2. 执行工具（带超时）
      const startedAt = Date.now();
      let result: ToolResult<unknown>;
      try {
        const timeoutSignal = AbortSignal.timeout(def.timeoutMs);
        const combined = AbortSignal.any([timeoutSignal, ctx.signal]);
        result = await Promise.race([
          def.execute(validated.value, { ...ctx, signal: combined }),
          new Promise<never>((_, reject) => {
            const onAbort = (): void => reject(new DOMException('Aborted', 'AbortError'));
            combined.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
      } catch (err) {
        const code =
          err instanceof DOMException && err.name === 'AbortError' ? 'TIMEOUT' : 'EXECUTION_FAILED';
        result = { ok: false, error: code, message: '工具执行失败', retryable: false };
      }

      const durationMs = Date.now() - startedAt;

      // 3. 审计（含唯一计数器防并行碰撞）
      const auditId =
        'tool_' + def.name + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      void recordAudit(
        ctx.runId,
        auditId,
        def.name,
        validated.value,
        result.ok ? 'succeeded' : 'failed',
        result,
        result.ok ? undefined : result.error,
        durationMs,
      );

      return result;
    },
  };

  if (toModelOutput !== undefined) {
    toolObj.toModelOutput = ({
      output,
    }: {
      toolCallId: string;
      input: unknown;
      output: unknown;
    }): { type: 'text'; value: string } => {
      const text = toModelOutput(output);
      return { type: 'text' as const, value: text };
    };
  }

  return toolObj;
}

// ─── 审计 ──────────────────────────────────────────────────────────────────

async function recordAudit(
  runId: number,
  toolCallId: string,
  toolName: string,
  args: unknown,
  status: string,
  result: unknown,
  errorCode: string | undefined,
  durationMs: number,
): Promise<void> {
  try {
    const summary = safeSummary(result);
    const data: Prisma.AiToolExecutionUncheckedCreateInput = {
      runId,
      toolCallId,
      toolName,
      argumentsJson: (args ?? {}) as Prisma.InputJsonValue,
      status,
      resultSummaryJson: (summary ?? Prisma.JsonNull) as
        | Prisma.InputJsonValue
        | Prisma.NullableJsonNullValueInput,
      durationMs,
      completedAt: new Date(),
    };
    if (errorCode !== undefined) {
      data.errorCode = errorCode;
    }
    await prisma.aiToolExecution.create({ data });
  } catch (err) {
    logger.warn({ err, runId, toolCallId }, 'Failed to record AI SDK tool audit');
  }
}

function safeSummary(result: unknown): Record<string, unknown> | null {
  if (result === null || result === undefined || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  return {
    ok: r['ok'],
    error: r['error'],
    message: r['message'],
    data: r['data'],
  };
}
