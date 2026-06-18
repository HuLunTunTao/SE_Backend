// 统一违禁词检测器 —— DB 词库 + 内存缓存。
//
// 词库来源：BannedKeyword 表（管理员通过 /admin/banned_keywords 维护）。
// 缓存策略：惰性加载（首次调用查 DB），reloadCache() 清空缓存（admin CRUD 触发）。
// 匹配方式：大小写折叠子串匹配，与旧 prohibited-words.ts 行为一致。
//
// 已知限制：多进程部署时各进程独立缓存，admin 操作只刷新当前进程。

import { prisma } from '../database/db-client';

type WordCache = readonly string[];

let cache: WordCache | null = null;

async function ensureCache(): Promise<WordCache> {
  if (cache !== null) return cache;
  const rows = await prisma.bannedKeyword.findMany({ select: { keyword: true } });
  cache = rows
    .map((r) => r.keyword.toLowerCase())
    .filter((k) => k.length > 0);
  return cache;
}

/**
 * 在文本中查找违禁词。
 * 返回命中的词条列表（去重前按遍历顺序，不保证顺序稳定）。
 */
export async function findProhibitedWords(text: string): Promise<readonly string[]> {
  const words = await ensureCache();
  const lowered = text.toLowerCase();
  const hits: string[] = [];
  for (const word of words) {
    if (lowered.includes(word)) {
      hits.push(word);
    }
  }
  return hits;
}

/**
 * 清空缓存，下次 findProhibitedWords 调用时重新从 DB 加载。
 * admin CRUD 在 create/delete 成功后调用此函数。
 */
export function reloadCache(): void {
  cache = null;
}
