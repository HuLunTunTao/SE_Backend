// 首页推荐多样性纯函数单测（不依赖 DB / 不 mock 任何模块）
//
// 覆盖：
// - interleaveByCategory   类别均匀交错（有画像，避免主类长串霸屏）
// - categoryRoundRobin     类别均衡轮流（冷启动）
// - selectExplorationItems 探索名额组装（缺席 / 稀少类别优先）

import { describe, expect, test } from 'bun:test';

import {
  categoryRoundRobin,
  interleaveByCategory,
  selectExplorationItems,
} from './item-browse.service';

interface Row {
  id: number;
  category: string;
}

function row(id: number, category: string): Row {
  return { id, category };
}

function maxRun(items: Row[]): number {
  let best = 0;
  let cur = 0;
  let last: string | null = null;
  for (const it of items) {
    if (it.category === last) cur += 1;
    else {
      last = it.category;
      cur = 1;
    }
    if (cur > best) best = cur;
  }
  return best;
}

function idsOf(items: Row[], category: string): number[] {
  return items.filter((r) => r.category === category).map((r) => r.id);
}

describe('interleaveByCategory', () => {
  test('spreads a dominant category so it never forms a long run', () => {
    // 分数降序输入：大量 a + 少量其它
    const input = [row(1, 'a'), row(2, 'a'), row(3, 'a'), row(4, 'a'), row(5, 'b'), row(6, 'c')];
    const out = interleaveByCategory(input);
    expect(out.length).toBe(input.length);
    expect(maxRun(out)).toBeLessThanOrEqual(2);
    expect(out.map((r) => r.id).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test('preserves within-category score order', () => {
    const input = [row(1, 'a'), row(2, 'a'), row(3, 'a'), row(4, 'b'), row(5, 'a'), row(6, 'b')];
    const out = interleaveByCategory(input);
    expect(idsOf(out, 'a')).toEqual([1, 2, 3, 5]); // a 组分数序不变
    expect(idsOf(out, 'b')).toEqual([4, 6]);
  });

  test('large dominance still bounds run length near the optimum', () => {
    // 8 a : 2 b → 理论最小最大连续 ≈ ceil(8/3)=3，实际 4 以内
    const input = [
      ...Array.from({ length: 8 }, (_, i) => row(i + 1, 'a')),
      row(100, 'b'),
      row(101, 'b'),
    ];
    const out = interleaveByCategory(input);
    expect(out.length).toBe(10);
    expect(maxRun(out)).toBeLessThanOrEqual(5);
    expect(out.filter((r) => r.category === 'b').length).toBe(2);
  });

  test('is deterministic', () => {
    const input = [row(1, 'a'), row(2, 'a'), row(3, 'b'), row(4, 'a'), row(5, 'c')];
    const a = interleaveByCategory(input).map((r) => r.id);
    const b = interleaveByCategory(input).map((r) => r.id);
    expect(a).toEqual(b);
  });

  test('single category keeps order; tiny / empty inputs are returned as-is', () => {
    expect(interleaveByCategory([row(1, 'a'), row(2, 'a'), row(3, 'a')]).map((r) => r.id)).toEqual([
      1, 2, 3,
    ]);
    expect(interleaveByCategory([] as Row[]).map((r) => r.id)).toEqual([]);
    expect(interleaveByCategory([row(1, 'a'), row(2, 'b')]).map((r) => r.id)).toEqual([1, 2]);
  });
});

describe('categoryRoundRobin', () => {
  test('interleaves categories in first-appearance order, newest within group', () => {
    // 输入已按 createdAt desc：a 组最新在前
    const input = [row(1, 'a'), row(2, 'a'), row(3, 'a'), row(4, 'b'), row(5, 'b'), row(6, 'c')];
    const out = categoryRoundRobin(input, 6);
    // round 0: a(1), b(4), c(6); round 1: a(2), b(5); round 2: a(3)
    expect(out.map((r) => r.id)).toEqual([1, 4, 6, 2, 5, 3]);
  });

  test('no single category dominates the front', () => {
    // 模拟 100 教材最新 + 少量旧日用
    const books = Array.from({ length: 100 }, (_, i) => row(i + 1, 'book'));
    const daily = Array.from({ length: 10 }, (_, i) => row(1000 + i, 'daily'));
    const out = categoryRoundRobin([...books, ...daily], 20);
    const bookCount = out.filter((r) => r.category === 'book').length;
    // book 不再霸屏：前 20 条里 book 与 daily 交替（约各占一半）
    expect(bookCount).toBeLessThanOrEqual(11);
    expect(out.filter((r) => r.category === 'daily').length).toBeGreaterThan(0);
  });

  test('stops at limit', () => {
    const input = [row(1, 'a'), row(2, 'b'), row(3, 'c'), row(4, 'a')];
    expect(categoryRoundRobin(input, 2).map((r) => r.id)).toEqual([1, 2]);
  });

  test('limit 0 or empty returns empty', () => {
    expect(categoryRoundRobin([row(1, 'a')], 0)).toEqual([]);
    expect(categoryRoundRobin([], 10)).toEqual([]);
  });
});

describe('selectExplorationItems', () => {
  test('brings in categories absent from main, highest score first', () => {
    const main = [row(1, 'daily'), row(2, 'daily'), row(3, 'daily')];
    // rest 已按分数降序
    const rest = [row(4, 'daily'), row(5, 'book'), row(6, 'digital'), row(7, 'book')];
    const out = selectExplorationItems(main, rest, 2);
    const cats = out.map((r) => r.category);
    // 缺席类别（book/digital）优先，而不是再补 daily
    expect(cats).not.toContain('daily');
    expect(new Set(cats)).toEqual(new Set(['book', 'digital']));
  });

  test('picks highest-score item within the rarest category', () => {
    const main = [row(1, 'daily')];
    const rest = [row(5, 'book'), row(7, 'book')]; // 5 分数更高
    const out = selectExplorationItems(main, rest, 1);
    expect(out.map((r) => r.id)).toEqual([5]);
  });

  test('slots 0 or empty rest returns empty', () => {
    expect(selectExplorationItems([row(1, 'a')], [row(2, 'b')], 0)).toEqual([]);
    expect(selectExplorationItems([row(1, 'a')], [], 3)).toEqual([]);
  });

  test('is deterministic', () => {
    const main = [row(1, 'daily'), row(2, 'daily')];
    const rest = [row(3, 'book'), row(4, 'digital'), row(5, 'book'), row(6, 'sport')];
    const a = selectExplorationItems(main, rest, 3).map((r) => r.id);
    const b = selectExplorationItems(main, rest, 3).map((r) => r.id);
    expect(a).toEqual(b);
  });
});
