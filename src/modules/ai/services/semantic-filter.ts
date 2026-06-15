// 语义搜索结果过滤器 —— 断崖检测
//
// 用于 用户浏览 和 AI Agent 工具搜索 两处语义召回的过滤。
// 不依赖固定的相对阈值，而是检测排序结果中余弦距离跳变最大的位置（断崖），
// 在断崖处截断，仅保留真正相关的候选。
//
// 原理：语义相关的商品会密集聚集，余弦距离差小；
//       不相关的商品之间的距离差会突然变大，形成断崖。

/** 绝对上限：余弦距离超过此值绝不算相关 */
export const ABSOLUTE_MAX_DISTANCE = 0.7;
/** 断崖检测后至少保留条数 */
const MIN_RESULTS = 2;
/** 断崖检测后最多保留条数 */
const MAX_RESULTS = 20;

export interface SemanticRow {
  cosineDistance: number;
}

/**
 * 对语义搜索结果做断崖检测过滤。
 *
 * 1. 按余弦距离升序
 * 2. 过滤 > 0.7 的绝对无关项
 * 3. 计算相邻项距离差，找到最大差距的位置
 * 4. 在断崖处截断，保留 [2, 20] 条
 */
export function filterSemanticResults<T extends SemanticRow>(rows: T[]): T[] {
  if (rows.length === 0) return [];

  // 1. 按余弦距离升序（越近越相似）
  const sorted = [...rows].sort((a, b) => a.cosineDistance - b.cosineDistance);

  // 2. 绝对上限过滤
  const withinRange = sorted.filter((r) => r.cosineDistance <= ABSOLUTE_MAX_DISTANCE);
  if (withinRange.length <= 1) return withinRange.slice(0, MAX_RESULTS);

  // 3. 检测断崖：相邻项余弦距离差最大的位置
  let maxGap = 0;
  let maxGapIndex = withinRange.length; // 默认保留全部
  for (let i = 1; i < withinRange.length; i++) {
    const gap = withinRange[i]!.cosineDistance - withinRange[i - 1]!.cosineDistance;
    if (gap > maxGap) {
      maxGap = gap;
      maxGapIndex = i; // 断崖在此项之前，它本身不保留
    }
  }

  // 4. 在断崖处截断，夹紧到 [MIN_RESULTS, MAX_RESULTS]
  let keep = maxGapIndex;
  if (keep < MIN_RESULTS) keep = Math.min(MIN_RESULTS, withinRange.length);
  if (keep > MAX_RESULTS) keep = MAX_RESULTS;

  return withinRange.slice(0, keep);
}
