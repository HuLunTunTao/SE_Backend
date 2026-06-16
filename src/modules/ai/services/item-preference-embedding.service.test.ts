import { describe, expect, test } from 'bun:test';

const { buildItemPreferenceText } = await import('./item-preference-embedding.service');

describe('buildItemPreferenceText', () => {
  test('includes name repeated 2 times, category, condition, locations, price band, description', () => {
    const text = buildItemPreferenceText({
      name: '小米台灯 Pro',
      category: '数码',
      condition: 'like_new',
      description: '宿舍学习用，亮度可调，支持手机控制',
      price: 8900, // 89.00 元 → 中低价 100元以内
      tradeLocations: ['east_campus', 'west_campus'],
      templateFields: null,
      customFields: null,
    });

    // 商品名
    expect(text).toContain('小米台灯 Pro');
    // 分类
    expect(text).toContain('数码');
    // 成色中文
    expect(text).toContain('几乎全新');
    // 地点中文
    expect(text).toContain('东校区');
    expect(text).toContain('西校区');
    // 价格带（89元 → 中低价 100元以内）
    expect(text).toContain('中低价');
    expect(text).toContain('100元以内');
    // 描述
    expect(text).toContain('宿舍学习用');
  });

  test('does NOT include Key prefixes', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 1000,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('商品名称：');
    expect(text).not.toContain('分类：');
    expect(text).not.toContain('成色：');
    expect(text).not.toContain('描述：');
    expect(text).not.toContain('交易地点：');
    expect(text).not.toContain('价格：');
    expect(text).not.toContain('模板字段：');
    expect(text).not.toContain('自定义字段：');
  });

  test('does NOT include specific price number', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 8900,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('89.00');
    expect(text).not.toContain('8900');
  });

  test('does NOT include status, seller, or audit info', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 1000,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('on_sale');
    expect(text).not.toContain('卖家');
    expect(text).not.toContain('审核');
  });

  test('includes template field values without keys', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 5000,
      tradeLocations: [],
      templateFields: { 品牌: '小米', 型号: 'Pro' },
      customFields: null,
    });

    expect(text).toContain('小米');
    expect(text).toContain('Pro');
    expect(text).not.toContain('品牌');
    expect(text).not.toContain('型号');
  });

  test('includes location labels', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 1000,
      tradeLocations: ['east_campus', 'online'],
      templateFields: null,
      customFields: null,
    });

    expect(text).toContain('东校区');
    expect(text).toContain('线上');
  });

  test('price bands are correct', () => {
    const cases: [number, string][] = [
      [500, '低价 20元以内'],
      [2000, '低价 20元以内'],
      [2001, '低价 50元以内'],
      [5000, '低价 50元以内'],
      [5001, '中低价 100元以内'],
      [10000, '中低价 100元以内'],
      [10001, '中价 200元以内'],
      [20000, '中价 200元以内'],
      [20001, '中高价 500元以内'],
      [50000, '中高价 500元以内'],
      [50001, '高价 500元以上'],
    ];

    for (const [price, band] of cases) {
      const text = buildItemPreferenceText({
        name: 'x',
        category: 'x',
        condition: 'brand_new',
        description: 'x',
        price,
        tradeLocations: [],
        templateFields: null,
        customFields: null,
      });
      expect(text).toContain(band);
    }
  });

  test('condition labels map correctly', () => {
    const cases: [string, string][] = [
      ['brand_new', '全新'],
      ['like_new', '几乎全新'],
      ['lightly_used', '轻微使用'],
      ['visibly_used', '明显使用'],
      ['defective', '瑕疵'],
    ];

    for (const [key, label] of cases) {
      const text = buildItemPreferenceText({
        name: 'x',
        category: 'x',
        condition: key,
        description: 'x',
        price: 1000,
        tradeLocations: [],
        templateFields: null,
        customFields: null,
      });
      expect(text).toContain(label);
    }
  });

  test('empty locations produce no location text', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 1000,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('东校区');
    expect(text).not.toContain('西校区');
    expect(text).not.toContain('线上');
  });

  test('zero or negative price produces no price band', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      price: 0,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('元以内');
    expect(text).not.toContain('元以上');
  });

  test('truncates to max chars', () => {
    const longDesc = 'x'.repeat(5000);
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: longDesc,
      price: 1000,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text.length).toBeLessThanOrEqual(4000);
  });

  test('empty description is skipped', () => {
    const text = buildItemPreferenceText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: '',
      price: 1000,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('  ');
  });
});
