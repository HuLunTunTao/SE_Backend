import { describe, expect, test } from 'bun:test';

const { classifyIntent } = await import('./query-intent.service');

describe('classifyIntent', () => {
  const emptyCtx = { previousSearchPlan: null, previousGroundedItems: [] };

  test('general chat for greeting', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '你好' });
    expect(result.intent).toBe('general_chat');
  });

  test('item_search_new for search signal', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我找高数教材' });
    expect(result.intent).toBe('item_search_new');
  });

  test('extracts max price', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我找不超过30元的教材' });
    expect(result.intent).toBe('item_search_new');
    expect(result.searchPlan!.maxPriceCents).toBe(3000);
  });

  test('extracts min price', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我找至少20元的教材' });
    expect(result.intent).toBe('item_search_new');
    expect(result.searchPlan!.minPriceCents).toBe(2000);
  });

  test('extracts locations', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我找东区的教材' });
    expect(result.searchPlan!.tradeLocations).toContain('east_campus');
  });

  test('extracts condition', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我找全新的手机' });
    expect(result.searchPlan!.condition).toBe('brand_new');
  });

  test('extracts sort', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我找最便宜的教材' });
    expect(result.searchPlan!.sort).toBe('price_asc');
  });

  test('unsupported action', () => {
    const result = classifyIntent({ ...emptyCtx, rawInput: '帮我下单买这个' });
    expect(result.intent).toBe('unsupported_action');
  });

  test('item_search_more with previous plan', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: null,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: [],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '还有吗',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [{ itemId: 1, name: '教材', priceCents: 2000 }],
    };
    const result = classifyIntent(ctx);
    expect(result.intent).toBe('item_search_more');
    expect(result.searchPlan!.excludedItemIds).toContain(1);
  });

  test('item_search_refine with previous plan', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: 3000,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: [],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '便宜一点',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [{ itemId: 1, name: '教材', priceCents: 2000 }],
    };
    const result = classifyIntent(ctx);
    expect(result.intent).toBe('item_search_refine');
    expect(result.searchPlan!.sort).toBe('price_asc');
  });

  test('item_reference_detail', () => {
    const ctx = {
      rawInput: '第一个怎么样',
      previousSearchPlan: null,
      previousGroundedItems: [
        { itemId: 42, name: '高数教材', priceCents: 2500 },
        { itemId: 43, name: '线代教材', priceCents: 2000 },
      ],
    };
    const result = classifyIntent(ctx);
    expect(result.intent).toBe('item_reference_detail');
    expect(result.referencedItemId).toBe(42);
  });

  // ── 刁钻情况 ──────────────────────────────────────────────────────

  test('greeting "你是谁" is general_chat', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '你是谁' });
    expect(r.intent).toBe('general_chat');
  });

  test('"我需要帮助" is general_chat (not search)', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '我需要帮助' });
    expect(r.intent).toBe('general_chat');
  });

  test('"今天天气怎么样" is general_chat', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '今天天气怎么样' });
    expect(r.intent).toBe('general_chat');
  });

  test('empty input triggers search (has signal "找")', () => {
    // 空输入不会有 search signal，走 general_chat
    const r = classifyIntent({ ...emptyCtx, rawInput: '' });
    expect(r.intent).toBe('general_chat');
  });

  test('whitespace-only input → general_chat', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '   ' });
    expect(r.intent).toBe('general_chat');
  });

  test('extracts "30元以内" as max price', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找30元以内的教材' });
    expect(r.searchPlan!.maxPriceCents).toBe(3000);
  });

  test('extracts "20以内" (without 元) as max price', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找20以内的教材' });
    expect(r.searchPlan!.maxPriceCents).toBe(2000);
  });

  test('extracts "不超过50" as max price', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找不超过50的教材' });
    expect(r.searchPlan!.maxPriceCents).toBe(5000);
  });

  test('multiple price expressions: only first max price used', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找不超过30不超过50的教材' });
    // 第一个不超过匹配到 30
    expect(r.searchPlan!.maxPriceCents).toBe(3000);
  });

  test('extracts "西校区" location', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找西校区的教材' });
    expect(r.searchPlan!.tradeLocations).toContain('west_campus');
  });

  test('extracts "线上" location', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找线上的教材' });
    expect(r.searchPlan!.tradeLocations).toContain('online');
  });

  test('extracts "几乎全新" condition', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找几乎全新的手机' });
    expect(r.searchPlan!.condition).toBe('like_new');
  });

  test('extracts "有瑕疵" condition', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找有瑕疵的便宜货' });
    expect(r.searchPlan!.condition).toBe('defective');
  });

  test('"下单" triggers unsupported', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我下单这个商品' });
    expect(r.intent).toBe('unsupported_action');
  });

  test('"付款" triggers unsupported', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '我要付款' });
    expect(r.intent).toBe('unsupported_action');
  });

  test('"联系卖家" triggers unsupported', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我联系卖家' });
    expect(r.intent).toBe('unsupported_action');
  });

  test('unsupported_action takes priority over search', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我下单一个不超过30元的教材' });
    expect(r.intent).toBe('unsupported_action');
  });

  test('item_search_more adds previous items to excluded', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: null,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: [5, 6],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '还有吗',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [
        { itemId: 1, name: 'a', priceCents: 1 },
        { itemId: 2, name: 'b', priceCents: 2 },
      ],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).toBe('item_search_more');
    expect(r.searchPlan!.excludedItemIds).toContain(5);
    expect(r.searchPlan!.excludedItemIds).toContain(6);
    expect(r.searchPlan!.excludedItemIds).toContain(1);
    expect(r.searchPlan!.excludedItemIds).toContain(2);
  });

  test('excludedItemIds capped at 30', () => {
    const prevPlan = {
      queryText: 'x',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: null,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: Array.from({ length: 29 }, (_, i) => i + 1),
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '还有吗',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [
        { itemId: 100, name: 'x', priceCents: 1 },
        { itemId: 101, name: 'y', priceCents: 2 },
      ],
    };
    const r = classifyIntent(ctx);
    expect(r.searchPlan!.excludedItemIds.length).toBeLessThanOrEqual(30);
  });

  test('"便宜一点" with no grounded items sets sort only', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: 3000,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: [],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '便宜一点',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).toBe('item_search_refine');
    expect(r.searchPlan!.sort).toBe('price_asc');
  });

  test('"便宜一点" with free item sets maxPriceCents to 0', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: 3000,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: [],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '便宜一点',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [{ itemId: 1, name: 'x', priceCents: 0 }],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).toBe('item_search_refine');
    // minPrice is 0, maxPriceCents = max(0, 0-1) = 0
    expect(r.searchPlan!.maxPriceCents).toBe(0);
  });

  test('"贵一点" with grounded items', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: 3000,
      tradeLocations: [] as never[],
      sort: 'relevance' as const,
      excludedItemIds: [],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '贵一点的',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [{ itemId: 1, name: 'x', priceCents: 2500 }],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).toBe('item_search_refine');
    expect(r.searchPlan!.minPriceCents).toBe(2501);
    expect(r.searchPlan!.sort).toBe('price_desc');
  });

  test('"不要东区" excluded in refine', () => {
    const prevPlan = {
      queryText: '教材',
      category: null,
      condition: null,
      minPriceCents: null,
      maxPriceCents: null,
      tradeLocations: ['east_campus' as const, 'west_campus' as const],
      sort: 'relevance' as const,
      excludedItemIds: [],
      source: 'new' as const,
    };
    const ctx = {
      rawInput: '不要东区',
      previousSearchPlan: prevPlan,
      previousGroundedItems: [],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).toBe('item_search_refine');
    expect(r.searchPlan!.tradeLocations).not.toContain('east_campus');
    expect(r.searchPlan!.tradeLocations).toContain('west_campus');
  });

  test('reference "上一个" maps to last item', () => {
    const ctx = {
      rawInput: '上一个怎么样',
      previousSearchPlan: null,
      previousGroundedItems: [
        { itemId: 1, name: 'a', priceCents: 1 },
        { itemId: 2, name: 'b', priceCents: 2 },
        { itemId: 3, name: 'c', priceCents: 3 },
      ],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).toBe('item_reference_detail');
    expect(r.referencedItemId).toBe(3);
  });

  test('reference "第五个" out of range → no match', () => {
    const ctx = {
      rawInput: '第五个怎么样',
      previousSearchPlan: null,
      previousGroundedItems: [
        { itemId: 1, name: 'a', priceCents: 1 },
        { itemId: 2, name: 'b', priceCents: 2 },
      ],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).not.toBe('item_reference_detail');
  });

  test('reference keyword without previous items → no match', () => {
    const ctx = {
      rawInput: '第一个怎么样',
      previousSearchPlan: null,
      previousGroundedItems: [],
    };
    const r = classifyIntent(ctx);
    expect(r.intent).not.toBe('item_reference_detail');
  });

  test('"换一批" without previous plan → not search_more', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '换一批' });
    expect(r.intent).not.toBe('item_search_more');
  });

  test('queryText strips price expressions', () => {
    const r = classifyIntent({ ...emptyCtx, rawInput: '帮我找不超过30元的东区的高数教材' });
    expect(r.searchPlan!.queryText).not.toContain('30');
    expect(r.searchPlan!.queryText).not.toContain('不超过');
    expect(r.searchPlan!.queryText).toContain('高数教材');
  });
});
