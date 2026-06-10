import { describe, expect, test } from 'bun:test';
import { parseAmount, serializeAmount, formatAmountCents } from './amount';

describe('parseAmount', () => {
  test('接受标准两位小数字符串', () => {
    expect(parseAmount('0.01')).toEqual({ ok: true, value: 1 });
    expect(parseAmount('18.50')).toEqual({ ok: true, value: 1850 });
    expect(parseAmount('100.00')).toEqual({ ok: true, value: 10000 });
    expect(parseAmount('99999.00')).toEqual({ ok: true, value: 9_999_900 });
    expect(parseAmount('1.00')).toEqual({ ok: true, value: 100 });
  });

  test('拒绝非法格式', () => {
    // 三位小数
    expect(parseAmount('0.001')).toEqual({ ok: false, error: 'invalid_params' });
    // 一位小数
    expect(parseAmount('18.5')).toEqual({ ok: false, error: 'invalid_params' });
    // 无小数
    expect(parseAmount('18')).toEqual({ ok: false, error: 'invalid_params' });
    // 科学计数法
    expect(parseAmount('1e2')).toEqual({ ok: false, error: 'invalid_params' });
    // 负数
    expect(parseAmount('-1.00')).toEqual({ ok: false, error: 'invalid_params' });
    // 空字符串
    expect(parseAmount('')).toEqual({ ok: false, error: 'invalid_params' });
    // 非字符串
    expect(parseAmount(1850 as unknown as string)).toEqual({
      ok: false,
      error: 'invalid_params',
    });
  });

  test('拒绝越界值', () => {
    expect(parseAmount('0.00')).toEqual({ ok: false, error: 'invalid_params' });
    expect(parseAmount('99999.01')).toEqual({ ok: false, error: 'invalid_params' });
    expect(parseAmount('100000.00')).toEqual({ ok: false, error: 'invalid_params' });
  });
});

describe('serializeAmount', () => {
  test('正常值', () => {
    expect(serializeAmount(0)).toBe('0.00');
    expect(serializeAmount(1)).toBe('0.01');
    expect(serializeAmount(1850)).toBe('18.50');
    expect(serializeAmount(10000)).toBe('100.00');
    expect(serializeAmount(9_999_900)).toBe('99999.00');
  });

  test('小数补齐', () => {
    expect(serializeAmount(5)).toBe('0.05');
    expect(serializeAmount(10)).toBe('0.10');
    expect(serializeAmount(100)).toBe('1.00');
  });

  test('非安全整数回退', () => {
    expect(serializeAmount(0.5)).toBe('0.00');
    expect(serializeAmount(NaN)).toBe('0.00');
  });
});

describe('formatAmountCents', () => {
  test('带 ¥ 前缀', () => {
    expect(formatAmountCents(1850)).toBe('¥18.50');
    expect(formatAmountCents(0)).toBe('¥0.00');
  });
});
