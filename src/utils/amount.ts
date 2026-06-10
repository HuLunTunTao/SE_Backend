// 金额工具：分（整数）↔ 元（固定两位小数字符串）转换与校验。
// API 层统一使用固定两位小数字符串（如 "18.50"）；数据库层使用整数分（如 1850）。
// 禁止在业务代码中使用 Number() / parseFloat() / toFixed() 直接处理金额，
// 一律通过本文件的函数完成。
//
// 参考模式：time.ts（Unix 秒转换）、result.ts（类型标记 Result）。

import type { Result } from './result';

/** 金额校验与解析结果。 */
export type ParseAmountError = 'invalid_params';

/** 金额范围：0.01–99999.00 元（1–9,999,900 分）。 */
const MIN_CENTS = 1; // 0.01 元
const MAX_CENTS = 9_999_900; // 99999.00 元

/** 匹配固定两位小数字符串：整数部分 1-5 位，小数点后必须恰好 2 位。 */
const AMOUNT_RE = /^\d{1,5}\.\d{2}$/;

/**
 * 元字符串 → 整数分。
 * 只接受 "0.01"–"99999.00" 格式（必须恰好两位小数，不含前导符号）。
 * 非法格式返回 'invalid_params'。
 */
export function parseAmount(yuan: string): Result<number, ParseAmountError> {
  if (typeof yuan !== 'string' || !AMOUNT_RE.test(yuan)) {
    return { ok: false, error: 'invalid_params' };
  }

  // 手动解析避免浮点误差：
  const [integerPart, fractionalPart] = yuan.split('.') as [string, string];
  const cents = Number(integerPart) * 100 + Number(fractionalPart);

  if (!Number.isSafeInteger(cents) || cents < MIN_CENTS || cents > MAX_CENTS) {
    return { ok: false, error: 'invalid_params' };
  }

  return { ok: true, value: cents };
}

/**
 * 整数分 → 元字符串。
 * 总是返回固定两位小数的字符串，如 serializeAmount(1850) → "18.50"。
 * serializeAmount(0) → "0.00"。
 */
export function serializeAmount(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    return '0.00';
  }

  if (cents < 0) {
    const positive = Math.abs(cents);
    const integerPart = Math.floor(positive / 100);
    const fractionalPart = positive % 100;
    return `-${String(integerPart)}.${String(fractionalPart).padStart(2, '0')}`;
  }

  const integerPart = Math.floor(cents / 100);
  const fractionalPart = cents % 100;
  return `${String(integerPart)}.${String(fractionalPart).padStart(2, '0')}`;
}

/**
 * 整数分 → 带 ¥ 前缀的展示字符串（前端/日志等用）。
 * 等价于 `¥${serializeAmount(cents)}`。
 */
export function formatAmountCents(cents: number): string {
  return `¥${serializeAmount(cents)}`;
}
