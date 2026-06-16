import { describe, expect, test } from 'bun:test';

const { validateResponse } = await import('./response-grounding.service');

const sampleItems = [
  { itemId: 1, name: '高数教材', priceCents: 2500 },
  { itemId: 2, name: '线性代数', priceCents: 2000 },
];

describe('validateResponse', () => {
  // ── HTML 清洗 ──────────────────────────────────────────────────────
  test('strips HTML tags', () => {
    const r = validateResponse('你好<p>世界</p>', [], false);
    expect(r.contentMarkdown).toBe('你好世界');
  });

  test('strips HTML comments', () => {
    const r = validateResponse('你好<!-- comment -->世界', [], false);
    expect(r.contentMarkdown).toBe('你好世界');
  });

  test('strips nested HTML', () => {
    const r = validateResponse('<div>外层<span>内层</span></div>', [], false);
    expect(r.contentMarkdown).toBe('外层内层');
  });

  // ── Markdown 图片 ─────────────────────────────────────────────────
  test('strips markdown images', () => {
    const r = validateResponse('看这个 ![图片](https://example.com/img.png)', [], false);
    expect(r.contentMarkdown).toBe('看这个');
    expect(r.contentMarkdown).not.toContain('![');
  });

  // ── 非 https 链接 ─────────────────────────────────────────────────
  test('converts non-https links to plain text', () => {
    const r = validateResponse('[点击](http://evil.com)', [], false);
    expect(r.contentMarkdown).toBe('点击');
    expect(r.contentMarkdown).not.toContain('http://');
  });

  test('preserves https links', () => {
    const r = validateResponse('[安全](https://safe.com)', [], false);
    expect(r.contentMarkdown).toContain('[安全](https://safe.com)');
  });

  // ── 标题层级 ──────────────────────────────────────────────────────
  test('strips headings beyond level 3', () => {
    const r = validateResponse('#### 四级标题\n### 三级标题\n# 一级标题', [], false);
    expect(r.contentMarkdown).not.toContain('####');
    expect(r.contentMarkdown).toContain('###');
    expect(r.contentMarkdown).toContain('# 一级');
  });

  // ── 截断 ──────────────────────────────────────────────────────────
  test('truncates to 4000 chars', () => {
    const long = 'x'.repeat(5000);
    const r = validateResponse(long, [], false);
    expect(r.contentMarkdown.length).toBeLessThanOrEqual(4000);
  });

  // ── 空内容降级 ────────────────────────────────────────────────────
  test('empty content in search with results → fallback', () => {
    const r = validateResponse('', sampleItems, true);
    expect(r.usedFallback).toBe(true);
    expect(r.contentMarkdown).toContain('在售商品');
  });

  test('empty content in search without results → empty template', () => {
    const r = validateResponse('', [], true);
    expect(r.usedFallback).toBe(true);
    expect(r.contentMarkdown).toContain('暂未找到');
  });

  test('empty content in chat → unavailable template', () => {
    const r = validateResponse('', [], false);
    expect(r.usedFallback).toBe(true);
    expect(r.contentMarkdown).toContain('暂时无法回复');
  });

  test('whitespace-only content → fallback', () => {
    const r = validateResponse('   \n  \t  ', sampleItems, true);
    expect(r.usedFallback).toBe(true);
  });

  // ── 虚构金额检测 ──────────────────────────────────────────────────
  test('detects fabricated price', () => {
    // 模型编造了一个不存在的 30 元商品
    const r = validateResponse('有一本高数教材 30 元', sampleItems, true);
    expect(r.usedFallback).toBe(true);
  });

  test('allows valid prices from grounded items', () => {
    // 25 元 = 2500 分，20 元 = 2000 分，都在列表中
    const r = validateResponse('高数教材 25 元，线代 20 元', sampleItems, true);
    expect(r.usedFallback).toBe(false);
    expect(r.contentMarkdown).toContain('25 元');
  });

  test('detects fabricated price with decimals', () => {
    const r = validateResponse('价格 15.50 元', sampleItems, true);
    expect(r.usedFallback).toBe(true);
  });

  test('price check only active in search mode', () => {
    // 聊天模式下不检查金额
    const r = validateResponse('随便说说 100 元的东西', [], false);
    expect(r.usedFallback).toBe(false);
  });

  // ── 虚构商品 ID 检测 ──────────────────────────────────────────────
  test('detects fabricated item_id', () => {
    const r = validateResponse('推荐 item_id=999 的商品', sampleItems, true);
    expect(r.usedFallback).toBe(true);
  });

  test('allows valid item_ids', () => {
    const r = validateResponse('推荐 item_id=1 和 item id 2', sampleItems, true);
    expect(r.usedFallback).toBe(false);
  });

  test('detects item_id with colon format', () => {
    const r = validateResponse('商品 item_id: 888', sampleItems, true);
    expect(r.usedFallback).toBe(true);
  });

  // ── 组合场景 ──────────────────────────────────────────────────────
  test('HTML inside markdown link text is stripped', () => {
    const r = validateResponse('[<b>点击</b>](https://safe.com)', [], false);
    expect(r.contentMarkdown).toContain('[点击](https://safe.com)');
  });

  test('markdown images always stripped regardless of protocol', () => {
    // Markdown 图片在链接协议检查之前先被整体清除
    const r = validateResponse(
      '图 ![x](http://x.com/1.png) 和图 ![y](https://y.com/2.png)',
      [],
      false,
    );
    expect(r.contentMarkdown).toMatch(/^图\s+和图$/);
    expect(r.contentMarkdown).not.toContain('![');
    expect(r.contentMarkdown).not.toContain('http');
  });

  test('script tag injection stripped', () => {
    const r = validateResponse('<script>alert(1)</script>hello', [], false);
    expect(r.contentMarkdown).toBe('alert(1)hello');
    expect(r.contentMarkdown).not.toContain('<script>');
  });
});
