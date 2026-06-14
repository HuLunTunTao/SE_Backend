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
      category: null, condition: null, minPriceCents: null, maxPriceCents: null,
      tradeLocations: [] as never[], sort: 'relevance' as const, excludedItemIds: [],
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
      category: null, condition: null, minPriceCents: null, maxPriceCents: 3000,
      tradeLocations: [] as never[], sort: 'relevance' as const, excludedItemIds: [],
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
});
