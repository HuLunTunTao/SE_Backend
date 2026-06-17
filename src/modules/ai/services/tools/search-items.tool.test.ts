import { describe, expect, test } from 'bun:test';

const {
  normalizeCondition,
  normalizeLocations,
  normalizeSort,
  normalizeCategory,
  normalizeArgs,
  isVagueQuery,
  VAGUE_QUERY_ERROR,
  searchItemsTool,
} = await import('./search-items.tool');

// ─── normalizeCondition ──────────────────────────────────────────────────

describe('normalizeCondition', () => {
  test('全新 → brand_new', () => {
    const r = normalizeCondition('全新');
    expect(r.condition).toBe('brand_new');
    expect(r.conditionLabel).toBe('全新');
  });

  test('未拆封 → brand_new', () => {
    const r = normalizeCondition('未拆封');
    expect(r.condition).toBe('brand_new');
  });

  test('没用过 → brand_new', () => {
    const r = normalizeCondition('没用过');
    expect(r.condition).toBe('brand_new');
  });

  test('九五新 → like_new', () => {
    const r = normalizeCondition('九五新');
    expect(r.condition).toBe('like_new');
    expect(r.conditionLabel).toBe('几乎全新');
  });

  test('几乎全新 → like_new', () => {
    const r = normalizeCondition('几乎全新');
    expect(r.condition).toBe('like_new');
  });

  test('很新 → like_new', () => {
    const r = normalizeCondition('很新');
    expect(r.condition).toBe('like_new');
  });

  test('轻微使用 → lightly_used', () => {
    const r = normalizeCondition('轻微使用');
    expect(r.condition).toBe('lightly_used');
    expect(r.conditionLabel).toBe('轻微使用');
  });

  test('正常使用痕迹 → lightly_used', () => {
    const r = normalizeCondition('正常使用痕迹');
    expect(r.condition).toBe('lightly_used');
  });

  test('明显使用 → visibly_used', () => {
    const r = normalizeCondition('明显使用');
    expect(r.condition).toBe('visibly_used');
  });

  test('有瑕疵 → defective', () => {
    const r = normalizeCondition('有瑕疵');
    expect(r.condition).toBe('defective');
    expect(r.conditionLabel).toBe('有瑕疵');
  });

  test('坏的 → defective', () => {
    const r = normalizeCondition('坏的');
    expect(r.condition).toBe('defective');
  });

  test('无法识别 → null + warning', () => {
    const r = normalizeCondition('火星成色');
    expect(r.condition).toBeNull();
    expect(r.conditionLabel).toBeNull();
    expect(r.warning).toBeDefined();
  });

  test('空字符串 → null', () => {
    const r = normalizeCondition('');
    expect(r.condition).toBeNull();
  });

  test('undefined → null', () => {
    const r = normalizeCondition(undefined);
    expect(r.condition).toBeNull();
  });
});

// ─── normalizeLocations ──────────────────────────────────────────────────

describe('normalizeLocations', () => {
  test('东校区 → east_campus', () => {
    const r = normalizeLocations(['东校区']);
    expect(r.locations).toEqual(['east_campus']);
    expect(r.labels).toEqual(['东校区']);
  });

  test('东区 → east_campus', () => {
    const r = normalizeLocations(['东区']);
    expect(r.locations).toEqual(['east_campus']);
  });

  test('西校区 → west_campus', () => {
    const r = normalizeLocations(['西校区']);
    expect(r.locations).toEqual(['west_campus']);
  });

  test('线上 → online', () => {
    const r = normalizeLocations(['线上']);
    expect(r.locations).toEqual(['online']);
  });

  test('不限地点 → 不限制', () => {
    const r = normalizeLocations(['不限地点']);
    expect(r.locations).toEqual([]);
  });

  test('哪里都行 → 不限制', () => {
    const r = normalizeLocations(['哪里都行']);
    expect(r.locations).toEqual([]);
  });

  test('多地点 OR', () => {
    const r = normalizeLocations(['东校区', '西校区']);
    expect(r.locations).toEqual(['east_campus', 'west_campus']);
    expect(r.labels).toEqual(['东校区', '西校区']);
  });

  test('无法识别的地点 → warning', () => {
    const r = normalizeLocations(['火星校区']);
    expect(r.locations).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test('部分识别 + 部分 warning', () => {
    const r = normalizeLocations(['东校区', '火星校区']);
    expect(r.locations).toEqual(['east_campus']);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test('空数组 → 空', () => {
    const r = normalizeLocations([]);
    expect(r.locations).toEqual([]);
  });

  test('undefined → 空', () => {
    const r = normalizeLocations(undefined);
    expect(r.locations).toEqual([]);
  });
});

// ─── normalizeSort ───────────────────────────────────────────────────────

describe('normalizeSort', () => {
  test('相关优先 → relevance', () => {
    const r = normalizeSort('相关优先');
    expect(r.sort).toBe('relevance');
  });

  test('最新发布 → newest', () => {
    const r = normalizeSort('最新发布');
    expect(r.sort).toBe('newest');
  });

  test('便宜优先 → price_asc', () => {
    const r = normalizeSort('便宜优先');
    expect(r.sort).toBe('price_asc');
  });

  test('价格从低到高 → price_asc', () => {
    const r = normalizeSort('价格从低到高');
    expect(r.sort).toBe('price_asc');
  });

  test('价格从高到低 → price_desc', () => {
    const r = normalizeSort('价格从高到低');
    expect(r.sort).toBe('price_desc');
  });

  test('空 → 默认 relevance', () => {
    const r = normalizeSort('');
    expect(r.sort).toBe('relevance');
  });

  test('undefined → 默认 relevance', () => {
    const r = normalizeSort(undefined);
    expect(r.sort).toBe('relevance');
  });
});

// ─── normalizeCategory ───────────────────────────────────────────────────

describe('normalizeCategory', () => {
  test('教材 → 教材', () => {
    const r = normalizeCategory('教材');
    expect(r.category).toBe('教材');
  });

  test('书 → 教材', () => {
    const r = normalizeCategory('书');
    expect(r.category).toBe('教材');
  });

  test('数码 → 数码', () => {
    const r = normalizeCategory('数码');
    expect(r.category).toBe('数码');
  });

  test('电子产品 → 数码', () => {
    const r = normalizeCategory('电子产品');
    expect(r.category).toBe('数码');
  });

  test('无法识别 → null', () => {
    const r = normalizeCategory('外星商品');
    expect(r.category).toBeNull();
    expect(r.warning).toBeDefined();
  });
});

// ─── normalizeArgs ───────────────────────────────────────────────────────

describe('normalizeArgs', () => {
  test('全新的水杯 → condition=brand_new, queryText=水杯', () => {
    const r = normalizeArgs({ 想找什么: '水杯', 成色: '全新' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.queryText).toBe('水杯');
      expect(r.value.condition).toBe('brand_new');
      expect(r.value.conditionLabel).toBe('全新');
    }
  });

  test('东区 50 元以内台灯 → location + maxPrice', () => {
    const r = normalizeArgs({
      想找什么: '台灯',
      交易地点: ['东区'],
      最高价: 50,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.queryText).toBe('台灯');
      expect(r.value.tradeLocations).toEqual(['east_campus']);
      expect(r.value.maxPriceCents).toBe(5000);
    }
  });

  test('九五新的手机 → condition=like_new', () => {
    const r = normalizeArgs({ 想找什么: '手机', 成色: '九五新' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.condition).toBe('like_new');
    }
  });

  test('有瑕疵的自行车 → condition=defective', () => {
    const r = normalizeArgs({ 想找什么: '自行车', 成色: '有瑕疵' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.condition).toBe('defective');
    }
  });

  test('便宜的高数教材 → sort=price_asc', () => {
    const r = normalizeArgs({ 想找什么: '高数教材', 排序: '便宜优先' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.sort).toBe('price_asc');
    }
  });

  test('分类=教材 能透传', () => {
    const r = normalizeArgs({ 想找什么: '高数', 分类: '教材' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.category).toBe('教材');
    }
  });

  test('最低价 > 最高价 → 错误', () => {
    const r = normalizeArgs({ 想找什么: '台灯', 最低价: 100, 最高价: 50 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('最低价');
    }
  });

  test('想找什么为空 → 错误', () => {
    const r = normalizeArgs({ 想找什么: '' });
    expect(r.ok).toBe(false);
  });

  test('想找什么只有空格 → 错误', () => {
    const r = normalizeArgs({ 想找什么: '   ' });
    expect(r.ok).toBe(false);
  });

  test('未识别地点只产生 warning', () => {
    const r = normalizeArgs({ 想找什么: '台灯', 交易地点: ['火星校区'] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.tradeLocations).toEqual([]);
      expect(r.value.warnings.length).toBeGreaterThan(0);
    }
  });

  test('数量截断 >20', () => {
    const r = normalizeArgs({ 想找什么: '台灯', 数量: 100 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.limit).toBe(20);
    }
  });

  test('数量默认 5', () => {
    const r = normalizeArgs({ 想找什么: '台灯' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.limit).toBe(5);
    }
  });

  test('排除商品ID 正常传递', () => {
    const r = normalizeArgs({ 想找什么: '水杯', 排除商品ID: [1, 2, 3] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.excludedItemIds).toEqual([1, 2, 3]);
    }
  });

  test('strictFilters 参数被忽略（已删除）', () => {
    // 旧版本曾有 严格筛选 字段但从未生效，现已彻底移除。
    // 工具不应再为这个字段保留任何状态字段。
    const r = normalizeArgs({ 想找什么: '水杯' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect((r.value as unknown as Record<string, unknown>)['strictFilters']).toBeUndefined();
    }
  });

  test('价格 0 不转分（0 不是有效价格）', () => {
    const r = normalizeArgs({ 想找什么: '台灯', 最低价: 0, 最高价: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.minPriceCents).toBeNull();
      expect(r.value.maxPriceCents).toBeNull();
    }
  });

  test('最低价/最高价转分为整数', () => {
    const r = normalizeArgs({ 想找什么: '台灯', 最低价: 10.5, 最高价: 99.99 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.minPriceCents).toBe(1050);
      expect(r.value.maxPriceCents).toBe(9999); // Math.round(99.99 * 100) → 9999 due to floating point
    }
  });
});

// ─── validateArgs (工具入口校验) ──────────────────────────────────────────

describe('searchItemsTool.validateArgs', () => {
  test('null → 错误', () => {
    const r = searchItemsTool.validateArgs(null);
    expect(r.ok).toBe(false);
  });

  test('非对象 → 错误', () => {
    const r = searchItemsTool.validateArgs('string');
    expect(r.ok).toBe(false);
  });

  test('想找什么缺失 → 错误', () => {
    const r = searchItemsTool.validateArgs({});
    expect(r.ok).toBe(false);
  });

  test('想找什么为空字符串 → 错误', () => {
    const r = searchItemsTool.validateArgs({ 想找什么: '' });
    expect(r.ok).toBe(false);
  });

  test('最小有效参数 → ok', () => {
    const r = searchItemsTool.validateArgs({ 想找什么: '水杯' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value['想找什么']).toBe('水杯');
      expect(r.value['数量']).toBe(5);
    }
  });

  test('完整中文参数 → ok', () => {
    const r = searchItemsTool.validateArgs({
      想找什么: '台灯',
      分类: '数码',
      成色: '全新',
      交易地点: ['东校区'],
      最低价: 10,
      最高价: 100,
      排序: '便宜优先',
      数量: 10,
      排除商品ID: [1, 2, 3],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value['想找什么']).toBe('台灯');
      expect(r.value['成色']).toBe('全新');
      expect(r.value['排序']).toBe('便宜优先');
      expect(r.value['数量']).toBe(10);
    }
  });
});

// ─── isVagueQuery + 泛词拒绝 ─────────────────────────────────────────────

describe('isVagueQuery', () => {
  test.each([
    '商品',
    '物品',
    '东西',
    '玩意',
    '玩意儿',
    '好东西',
    '随便',
    '随便看看',
    '看看',
    '逛逛',
    '推荐',
    '推荐一下',
    '任意',
    '所有商品',
    '都行',
    '什么',
    '什么的',
    '便宜的',
    '贵的',
  ])('"%s" 视为泛词', (term) => {
    expect(isVagueQuery(term)).toBe(true);
  });

  test('泛词去除标点后仍可识别', () => {
    expect(isVagueQuery('商品？')).toBe(true);
    expect(isVagueQuery(' 推荐 ')).toBe(true);
    expect(isVagueQuery('什么的。')).toBe(true);
  });

  test.each([
    '台灯',
    '热水壶',
    '高数教材',
    'iPhone 13',
    '便宜的台灯',
    '全新水杯',
    '宿舍用品',
    '办公文具',
  ])('"%s" 不是泛词', (term) => {
    expect(isVagueQuery(term)).toBe(false);
  });
});

describe('泛词拒绝集成', () => {
  test('normalizeArgs 拒绝"商品"', () => {
    const r = normalizeArgs({ 想找什么: '商品' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe(VAGUE_QUERY_ERROR);
    }
  });

  test('normalizeArgs 拒绝"东西？"', () => {
    const r = normalizeArgs({ 想找什么: '东西？' });
    expect(r.ok).toBe(false);
  });

  test('validateArgs 在 LLM 工具入口拒绝"推荐"', () => {
    const r = searchItemsTool.validateArgs({ 想找什么: '推荐' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe(VAGUE_QUERY_ERROR);
    }
  });

  test('validateArgs 放行"高数教材"', () => {
    const r = searchItemsTool.validateArgs({ 想找什么: '高数教材' });
    expect(r.ok).toBe(true);
  });
});
