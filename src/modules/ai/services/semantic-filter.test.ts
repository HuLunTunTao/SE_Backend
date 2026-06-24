import { describe, expect, test } from 'bun:test';

import { filterSemanticResults, ABSOLUTE_MAX_DISTANCE, type SemanticRow } from './semantic-filter';

function rows(...distances: number[]): SemanticRow[] {
  return distances.map((cosineDistance) => ({ cosineDistance }));
}

describe('filterSemanticResults — 默认行为（图片搜索沿用）', () => {
  test('空输入返回空', () => {
    expect(filterSemanticResults([])).toEqual([]);
  });

  test('默认绝对上限为 0.7', () => {
    expect(ABSOLUTE_MAX_DISTANCE).toBe(0.7);
  });

  test('单个候选在范围内则保留', () => {
    expect(filterSemanticResults(rows(0.3))).toEqual(rows(0.3));
  });

  test('丢弃超过默认上限 0.7 的候选', () => {
    // 0.8 超过 0.7 被丢弃，仅余 0.2
    expect(filterSemanticResults(rows(0.2, 0.8))).toEqual(rows(0.2));
  });

  test('断崖检测：在最大间隔处截断', () => {
    // 间隔 .05/.45/.08 → 最大断崖在第 3 项之前 → 保留前 2
    expect(filterSemanticResults(rows(0.1, 0.15, 0.6, 0.68))).toEqual(rows(0.1, 0.15));
  });

  test('默认 minResults=2：仅 1 条紧密候选时凑满 2 条（保持历史行为）', () => {
    // 两条都 ≤0.7；断崖在第 2 项之前(keep=1) < 2 → 凑满 2
    expect(filterSemanticResults(rows(0.2, 0.62))).toEqual(rows(0.2, 0.62));
  });

  test('默认 maxResults=20：紧密大簇（簇后有断崖）被夹紧到 20', () => {
    // 22 条紧密候选（间隔 .001）后接一个远点形成断崖 → 断崖在第 22 项之后 → 夹紧到 20
    const tight = Array.from({ length: 22 }, (_, i) => 0.1 + i * 0.001);
    expect(filterSemanticResults(rows(...tight, 0.5))).toHaveLength(20);
  });
});

describe('filterSemanticResults — 文本检索专属阈值', () => {
  const textOpts = { maxDistance: 0.6, minResults: 1 };

  test('收紧上限：丢弃 0.6 与 0.7 之间的弱相关噪声', () => {
    // 0.62 在默认 0.7 内但超过文本 0.6 → 被丢弃
    expect(filterSemanticResults(rows(0.2, 0.62), textOpts)).toEqual(rows(0.2));
  });

  test('宁缺毋滥：只有 1 条紧密候选、其后断崖时不强行凑数', () => {
    // 模拟「饮料」：0.3 强相关，0.55 弱相关且断崖明显 → 只保留 0.3
    expect(filterSemanticResults(rows(0.3, 0.55), textOpts)).toEqual(rows(0.3));
  });

  test('全部为弱相关噪声时召回收敛而非凑满（模拟「喝水」）', () => {
    // 0.66/0.68 都超过文本上限 0.6 → 全部丢弃，返回空
    expect(filterSemanticResults(rows(0.66, 0.68), textOpts)).toEqual([]);
  });

  test('真正的紧密大簇仍完整保留（不误伤「杯子」「咖啡」）', () => {
    // 16 条紧密候选（0.25..0.325）后接一个 0.59 弱点形成断崖 → 完整保留 16 条
    const cluster = Array.from({ length: 16 }, (_, i) => 0.25 + i * 0.005);
    expect(filterSemanticResults(rows(...cluster, 0.59), textOpts)).toHaveLength(16);
  });
});
