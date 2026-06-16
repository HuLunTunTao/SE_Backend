// 会话上下文加载器
//
// 从 AiMessage 表加载有效历史消息作为 LLM 上下文，做边界裁剪。
// 规则见 AI编排优化计划.md 第 5 节。

import { prisma } from '../../../database/db-client';
import type { OpenAiMessage } from './chat-completion-client.service';
import { SYSTEM_PROMPT, AGENT_TOOL_RULES } from './system-prompts';

// ─── 配置 ──────────────────────────────────────────────────────────────────

/** 最多加载的有效消息条数（user + assistant 消息总数） */
const MAX_HISTORY_MESSAGES = 12;
/** 历史消息正文总字符数上限 */
const MAX_HISTORY_CHARS = 12_000;

// ─── 输出类型 ──────────────────────────────────────────────────────────────

export interface ConversationContext {
  /** 可直接传入模型的消息列表（含 system prompt） */
  messages: OpenAiMessage[];
  /** 加载的有效历史消息条数 */
  historyCount: number;
}

// ─── 公开接口 ──────────────────────────────────────────────────────────────

/**
 * 加载会话上下文：system prompt + 有效历史消息 + 当前用户消息。
 *
 * @param conversationId - 会话 ID
 * @param currentUserMessage - 当前用户消息正文（不重复入历史）
 * @returns 包含 system prompt 和历史消息的完整上下文
 */
export async function loadConversationContext(
  conversationId: number,
  currentUserMessage: string,
): Promise<ConversationContext> {
  // 1. 查询有效历史消息
  const rows = await prisma.aiMessage.findMany({
    where: {
      conversationId,
      status: 'completed',
      role: { in: ['user', 'assistant'] },
    },
    orderBy: { createdAt: 'desc' },
    take: MAX_HISTORY_MESSAGES + 1, // +1 以防包含当前用户消息时需要更多
    select: { role: true, contentMarkdown: true },
  });

  // 2. 滤掉空 assistant 消息，反转为时间正序
  const valid = rows
    .filter((r) => {
      if (
        r.role === 'assistant' &&
        (r.contentMarkdown === null || r.contentMarkdown.trim().length === 0)
      ) {
        return false;
      }
      return true;
    })
    .reverse();

  // 3. 应用条数和字符数裁剪（从旧端开始裁剪，保留最新消息）
  const trimmed = trimHistory(valid, MAX_HISTORY_MESSAGES, MAX_HISTORY_CHARS);

  // 4. 组装 OpenAiMessage 列表（按 role 分支以匹配 discriminated union）
  const systemMsg: OpenAiMessage = { role: 'system', content: buildSystemPromptWithRules() };
  const historyMsgs: OpenAiMessage[] = trimmed.map((r): OpenAiMessage => {
    if (r.role === 'user') return { role: 'user', content: r.contentMarkdown ?? '' };
    return { role: 'assistant', content: r.contentMarkdown ?? '', tool_calls: undefined };
  });

  // 5. 拼接：system prompt + 历史 + 当前用户消息
  const messages: OpenAiMessage[] = [systemMsg, ...historyMsgs];
  messages.push({ role: 'user', content: currentUserMessage });

  return { messages, historyCount: trimmed.length };
}

// ─── 裁剪逻辑 ──────────────────────────────────────────────────────────────

interface HistoryRow {
  role: string;
  contentMarkdown: string | null;
}

function trimHistory(rows: HistoryRow[], maxCount: number, maxChars: number): HistoryRow[] {
  if (rows.length <= maxCount) {
    // 仍需检查字符数
    const totalChars = rows.reduce((sum, r) => sum + (r.contentMarkdown?.length ?? 0), 0);
    if (totalChars <= maxChars) return rows;
  }

  // 从旧端（数组头部）裁剪
  const result: HistoryRow[] = [];
  let charCount = 0;

  // 从最新消息（数组尾部）向前选取
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    const len = r.contentMarkdown?.length ?? 0;

    // 检查：再添加这条是否会超限
    if (result.length >= maxCount) break;
    if (charCount + len > maxChars && result.length > 0) break;

    result.unshift(r); // 头插以保持时间正序
    charCount += len;
  }

  return result;
}

// ─── System Prompt ─────────────────────────────────────────────────────────

function buildSystemPromptWithRules(): string {
  return `${SYSTEM_PROMPT}\n\n${AGENT_TOOL_RULES}`;
}
