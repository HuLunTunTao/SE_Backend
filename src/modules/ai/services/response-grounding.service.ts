// 确定性输出验证 —— 不调用模型
//
// spec 第 10.5 节：清洗 Markdown、截断、金额/商品编号校验、模板降级

import type { GroundedItem } from './query-intent.service';
import {
  SEARCH_FALLBACK_TEXT,
  EMPTY_RESULT_TEXT,
  AI_UNAVAILABLE_TEXT,
} from './system-prompts';

const MAX_CHARS = 4000;

export interface ValidatedResponse {
  contentMarkdown: string;
  usedFallback: boolean;
}

// ─── 公开 API ────────────────────────────────────────────────────────────

export function validateResponse(
  rawContent: string,
  groundedItems: GroundedItem[],
  isSearch: boolean,
): ValidatedResponse {
  // 1. 去除 HTML 标签和注释
  let cleaned = rawContent
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '');

  // 2. 去除 Markdown 图片
  cleaned = cleaned.replace(/!\[[^\]]*\]\([^)]*\)/g, '');

  // 3. 非 https 链接转纯文本
  cleaned = cleaned.replace(/\[([^\]]*)\]\((?!https:\/\/)([^)]*)\)/g, '$1');

  // 4. 删除超过三级的标题
  cleaned = cleaned.replace(/^#{4,}\s/gm, '');

  // 5. 截断
  if (cleaned.length > MAX_CHARS) {
    cleaned = cleaned.slice(0, MAX_CHARS);
  }

  // 6. 清洗后为空 → 降级
  if (cleaned.trim().length === 0) {
    if (isSearch && groundedItems.length > 0) {
      return { contentMarkdown: SEARCH_FALLBACK_TEXT, usedFallback: true };
    }
    if (isSearch) {
      return { contentMarkdown: EMPTY_RESULT_TEXT, usedFallback: true };
    }
    return { contentMarkdown: AI_UNAVAILABLE_TEXT, usedFallback: true };
  }

  // 7. 搜索场景：校验模型输出中的金额和商品编号
  if (isSearch && groundedItems.length > 0) {
    if (hasFabricatedPrices(cleaned, groundedItems)) {
      return { contentMarkdown: SEARCH_FALLBACK_TEXT, usedFallback: true };
    }
    if (hasFabricatedItemIds(cleaned, groundedItems)) {
      return { contentMarkdown: SEARCH_FALLBACK_TEXT, usedFallback: true };
    }
  }

  return { contentMarkdown: cleaned.trim(), usedFallback: false };
}

// ─── 虚构检测 ────────────────────────────────────────────────────────────

function hasFabricatedPrices(text: string, items: GroundedItem[]): boolean {
  const validPrices = new Set(items.map((it) => it.priceCents));
  const priceMatches = text.matchAll(/(\d+(?:\.\d{1,2})?)\s*元/g);
  for (const match of priceMatches) {
    const priceText = match[1];
    if (priceText === undefined) continue;
    const cents = Math.round(parseFloat(priceText) * 100);
    if (!validPrices.has(cents)) return true;
  }
  return false;
}

function hasFabricatedItemIds(text: string, items: GroundedItem[]): boolean {
  const validIds = new Set(items.map((it) => it.itemId));
  const idMatches = text.matchAll(/item[_\s]?id[=:\s]*(\d+)/gi);
  for (const match of idMatches) {
    const idText = match[1];
    if (idText === undefined) continue;
    if (!validIds.has(parseInt(idText, 10))) return true;
  }
  return false;
}
