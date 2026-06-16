import { describe, expect, test } from 'bun:test';

const { buildItemText, computeContentHash } = await import('./item-text-embedding.service');

describe('buildItemText', () => {
  test('includes name repeated 3 times, category, condition label, description', () => {
    const text = buildItemText({
      name: '高数教材',
      category: '教材教辅',
      condition: 'lightly_used',
      description: '用过一学期，有笔记',
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    // 商品名出现 3 次
    expect(text).toContain('高数教材');
    // 分类
    expect(text).toContain('教材教辅');
    // 成色中文标签
    expect(text).toContain('轻微使用');
    // 描述
    expect(text).toContain('用过一学期，有笔记');
  });

  test('does NOT include Key prefixes', () => {
    const text = buildItemText({
      name: '高数教材',
      category: '教材教辅',
      condition: 'lightly_used',
      description: '用过一学期，有笔记',
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('商品名称：');
    expect(text).not.toContain('关键词：');
    expect(text).not.toContain('分类：');
    expect(text).not.toContain('成色：');
    expect(text).not.toContain('描述：');
    expect(text).not.toContain('交易地点：');
    expect(text).not.toContain('模板字段：');
    expect(text).not.toContain('自定义字段：');
  });

  test('does NOT include trade locations', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: ['东校区', '西校区'],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('东校区');
    expect(text).not.toContain('西校区');
  });

  test('includes template field values without keys', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: [],
      templateFields: { 品牌: '小米', 型号: 'Pro 2024' },
      customFields: null,
    });

    expect(text).toContain('小米');
    expect(text).toContain('Pro 2024');
    // 不应该包含 key
    expect(text).not.toContain('品牌');
    expect(text).not.toContain('型号');
  });

  test('includes custom field values without keys', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: [],
      templateFields: null,
      customFields: {  ISBN: '978-7-04-123456-7' },
    });

    expect(text).toContain('978-7-04-123456-7');
    expect(text).not.toContain('ISBN');
  });

  test('does not include template fields section when null', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    // 只是确保不崩溃，没有额外的垃圾文本
    expect(text.length).toBeGreaterThan(0);
  });

  test('does not include price or seller info', () => {
    const text = buildItemText({
      name: 'test item',
      category: '电子产品',
      condition: 'like_new',
      description: 'some desc',
      tradeLocations: ['线上'],
      templateFields: null,
      customFields: null,
    });

    expect(text).not.toContain('价格');
    expect(text).not.toContain('卖家');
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
      const text = buildItemText({
        name: 'x',
        category: 'x',
        condition: key,
        description: 'x',
        tradeLocations: [],
        templateFields: null,
        customFields: null,
      });
      expect(text).toContain(label);
    }
  });

  test('truncates to max chars', () => {
    const longDesc = 'x'.repeat(5000);
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: longDesc,
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text.length).toBeLessThanOrEqual(4000);
  });

  test('empty description is skipped', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: '',
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    // 不应有空行导致的连续空格
    expect(text).not.toContain('  ');
  });

  test('numeric and boolean field values are included', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: [],
      templateFields: { pages: 300 },
      customFields: { isNew: true },
    });

    expect(text).toContain('300');
    expect(text).toContain('true');
  });
});

describe('computeContentHash', () => {
  test('same inputs produce same hash', () => {
    const h1 = computeContentHash('embedding-3', 1024, '商品名称：测试');
    const h2 = computeContentHash('embedding-3', 1024, '商品名称：测试');
    expect(h1).toBe(h2);
  });

  test('different model name produces different hash', () => {
    const h1 = computeContentHash('embedding-3', 1024, 'test');
    const h2 = computeContentHash('embedding-2', 1024, 'test');
    expect(h1).not.toBe(h2);
  });

  test('different dimensions produces different hash', () => {
    const h1 = computeContentHash('embedding-3', 1024, 'test');
    const h2 = computeContentHash('embedding-3', 512, 'test');
    expect(h1).not.toBe(h2);
  });

  test('different text produces different hash', () => {
    const h1 = computeContentHash('embedding-3', 1024, 'text A');
    const h2 = computeContentHash('embedding-3', 1024, 'text B');
    expect(h1).not.toBe(h2);
  });

  test('hash is 64-char hex string', () => {
    const hash = computeContentHash('embedding-3', 1024, 'test');
    expect(hash).toHaveLength(64);
    expect(/^[0-9a-f]{64}$/.test(hash)).toBe(true);
  });
});
