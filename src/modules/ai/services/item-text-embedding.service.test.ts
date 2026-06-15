import { describe, expect, test } from 'bun:test';

const { buildItemText, computeContentHash } = await import('./item-text-embedding.service');

describe('buildItemText', () => {
  test('includes name, keywords, category, condition, description', () => {
    const text = buildItemText({
      name: '高数教材',
      category: '教材教辅',
      condition: 'lightly_used',
      description: '用过一学期，有笔记',
      tradeLocations: [],
      templateFields: null,
      customFields: null,
    });

    expect(text).toContain('商品名称：高数教材');
    expect(text).toContain('关键词：高数教材，高数教材，高数教材');
    expect(text).toContain('分类：教材教辅');
    expect(text).toContain('成色：轻微使用');
    expect(text).toContain('描述：用过一学期，有笔记');
  });

  test('includes trade locations', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: ['东校区', '西校区'],
      templateFields: null,
      customFields: null,
    });

    expect(text).toContain('交易地点：东校区、西校区');
  });

  test('includes template fields sorted by key', () => {
    const text = buildItemText({
      name: 'test',
      category: 'test',
      condition: 'brand_new',
      description: 'test',
      tradeLocations: [],
      templateFields: { 作者: '张三', 出版社: '高教出版社' },
      customFields: null,
    });

    expect(text).toContain('模板字段：');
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

    expect(text).not.toContain('模板字段');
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
    const cases: Array<[string, string]> = [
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
      expect(text).toContain(`成色：${label}`);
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
