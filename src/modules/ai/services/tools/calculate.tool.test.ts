import { describe, expect, test } from 'bun:test';

const { calculateTool } = await import('./calculate.tool');

describe('calculateTool', () => {
  // ── 参数校验 ──────────────────────────────────────────────────────
  test('rejects null input', () => {
    const r = calculateTool.validateArgs(null);
    expect(r.ok).toBe(false);
  });

  test('rejects non-string expression', () => {
    const r = calculateTool.validateArgs({ expression: 123 });
    expect(r.ok).toBe(false);
  });

  test('accepts valid expression', () => {
    const r = calculateTool.validateArgs({ expression: '1+2' });
    expect(r.ok).toBe(true);
  });

  // ── 基本运算 ──────────────────────────────────────────────────────
  test('addition', async () => {
    const r = await calculateTool.execute({ expression: '2 + 3' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(5);
  });

  test('subtraction', async () => {
    const r = await calculateTool.execute({ expression: '10 - 3' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(7);
  });

  test('multiplication', async () => {
    const r = await calculateTool.execute({ expression: '4 * 5' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(20);
  });

  test('division', async () => {
    const r = await calculateTool.execute({ expression: '15 / 3' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(5);
  });

  test('modulo', async () => {
    const r = await calculateTool.execute({ expression: '10 % 3' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(1);
  });

  // ── 运算优先级 ────────────────────────────────────────────────────
  test('operator precedence: multiplication before addition', async () => {
    const r = await calculateTool.execute({ expression: '2 + 3 * 4' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(14);
  });

  test('parentheses override precedence', async () => {
    const r = await calculateTool.execute({ expression: '(2 + 3) * 4' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(20);
  });

  // ── 括号 ──────────────────────────────────────────────────────────
  test('nested parentheses', async () => {
    const r = await calculateTool.execute({ expression: '((2 + 3) * 4) / 2' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(10);
  });

  test('unbalanced parens → error', async () => {
    const r = await calculateTool.execute({ expression: '(1 + 2' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('CALCULATION_FAILED');
  });

  test('too many parens → error', async () => {
    const deep = '('.repeat(11) + '1' + ')'.repeat(11);
    const r = await calculateTool.execute({ expression: deep });
    expect(r.ok).toBe(false);
  });

  // ── 除零 ──────────────────────────────────────────────────────────
  test('division by zero → error', async () => {
    const r = await calculateTool.execute({ expression: '1 / 0' });
    expect(r.ok).toBe(false);
  });

  test('modulo by zero → error', async () => {
    const r = await calculateTool.execute({ expression: '1 % 0' });
    expect(r.ok).toBe(false);
  });

  // ── 负数 ──────────────────────────────────────────────────────────
  test('unary minus', async () => {
    const r = await calculateTool.execute({ expression: '-5 + 3' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(-2);
  });

  test('negative result', async () => {
    const r = await calculateTool.execute({ expression: '3 - 10' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(-7);
  });

  // ── 小数 ──────────────────────────────────────────────────────────
  test('decimal arithmetic', async () => {
    const r = await calculateTool.execute({ expression: '0.1 + 0.2' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(Math.abs(r.data.result - 0.3)).toBeLessThan(0.0001);
  });

  test('decimal multiplication', async () => {
    const r = await calculateTool.execute({ expression: '2.5 * 4' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(10);
  });

  // ── 安全：非法字符拒绝 ───────────────────────────────────────────
  test('rejects letters', async () => {
    const r = await calculateTool.execute({ expression: 'abc' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('INVALID_EXPRESSION');
  });

  test('rejects require() injection attempt', async () => {
    const r = await calculateTool.execute({ expression: "require('child_process')" });
    expect(r.ok).toBe(false);
  });

  test('rejects process.env', async () => {
    const r = await calculateTool.execute({ expression: 'process' });
    expect(r.ok).toBe(false);
  });

  test('rejects semicolons', async () => {
    const r = await calculateTool.execute({ expression: '1; 2' });
    expect(r.ok).toBe(false);
  });

  test('rejects backticks', async () => {
    const r = await calculateTool.execute({ expression: '`1`' });
    expect(r.ok).toBe(false);
  });

  // ── 复杂表达式 ────────────────────────────────────────────────────
  test('discount calculation: 480 * 0.85', async () => {
    const r = await calculateTool.execute({ expression: '480 * 0.85' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(408);
  });

  test('complex: (100 + 50) * 2 / 3', async () => {
    const r = await calculateTool.execute({ expression: '(100 + 50) * 2 / 3' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(Math.abs(r.data.result - 100)).toBeLessThan(1);
  });

  test('budget: 500 - 120 - 80', async () => {
    const r = await calculateTool.execute({ expression: '500 - 120 - 80' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.result).toBe(300);
  });

  // ── 超长表达式拒绝 ───────────────────────────────────────────────
  test('rejects too many tokens', async () => {
    const long = '1+' + '1+'.repeat(50) + '1';
    const r = await calculateTool.execute({ expression: long });
    expect(r.ok).toBe(false);
  });
});
