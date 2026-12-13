// 语义搜索结果过滤器 —— 断崖检测
//
// 用于 用户浏览 / AI Agent 工具搜索 / 图片搜索 三处语义召回的过滤。
// 不依赖固定的相对阈值，而是检测排序结果中余弦距离跳变最大的位置（断崖），
// 在断崖处截断，仅保留真正相关的候选。
//
// 原理：语义相关的商品会密集聚集，余弦距离差小；
//       不相关的商品之间的距离差会突然变大，形成断崖。
//
// 注意：文本 embedding 与图片 embedding 的距离分布不同，绝对上限/最少保留条数
//       不应共用同一组魔数。默认值保持图片搜索的历史行为不变；文本检索路径通过
//       options 传入更严格的阈值（见 item-retrieval.service.ts）。

/** 默认绝对上限：余弦距离超过此值绝不算相关（图片搜索沿用此默认值） */
export const ABSOLUTE_MAX_DISTANCE = 0.7;
/** 默认断崖检测后至少保留条数 */
const DEFAULT_MIN_RESULTS = 2;
/** 默认断崖检测后最多保留条数 */
const DEFAULT_MAX_RESULTS = 20;

export interface SemanticRow {
  cosineDistance: number;
}

export interface SemanticFilterOptions {
  /** 余弦距离绝对上限，超过此值的候选直接丢弃。默认 {@link ABSOLUTE_MAX_DISTANCE} */
  maxDistance?: number;
  /**
   * 断崖截断后至少保留条数。
   * 取 1 表示「宁缺毋滥」：当只有一个紧密候选、其后是断崖时不强行凑数，
   * 避免把弱相关项当作结果返回（如「喝水」「饮料」召回噪声）。
   */
  minResults?: number;
  /** 断崖截断后最多保留条数。默认 {@link DEFAULT_MAX_RESULTS} */
  maxResults?: number;
}

/**
 * 对语义搜索结果做断崖检测过滤。
 *
 * 1. 按余弦距离升序
 * 2. 过滤超过 maxDistance 的绝对无关项
 * 3. 计算相邻项距离差，找到最大差距的位置（断崖）
 * 4. 在断崖处截断，夹紧到 [minResults, maxResults]
 *
 * @param rows 含 cosineDistance 的候选行
 * @param options 阈值覆盖；不传则使用图片搜索的历史默认值
 */
export function filterSemanticResults<T extends SemanticRow>(
  rows: T[],
  options: SemanticFilterOptions = {},
): T[] {
  const maxDistance = options.maxDistance ?? ABSOLUTE_MAX_DISTANCE;
  const minResults = options.minResults ?? DEFAULT_MIN_RESULTS;
  const maxResults = options.maxResults ?? DEFAULT_MAX_RESULTS;

  if (rows.length === 0) return [];

  // 1. 按余弦距离升序（越近越相似）
  const sorted = [...rows].sort((a, b) => a.cosineDistance - b.cosineDistance);

  // 2. 绝对上限过滤
  const withinRange = sorted.filter((r) => r.cosineDistance <= maxDistance);
  if (withinRange.length <= 1) return withinRange.slice(0, maxResults);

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

  // 4. 在断崖处截断，夹紧到 [minResults, maxResults]
  let keep = maxGapIndex;
  if (keep < minResults) keep = Math.min(minResults, withinRange.length);
  if (keep > maxResults) keep = maxResults;

  return withinRange.slice(0, keep);
}
