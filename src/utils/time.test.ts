import { describe, expect, test } from 'bun:test';
import { fromUnixSeconds, nowUnixSeconds, toUnixSeconds, unixSecondsFromNow } from './time';

describe('toUnixSeconds', () => {
  test('converts Date to Unix seconds', () => {
    const date = new Date('2026-01-01T00:00:00Z');
    const expected = Math.floor(date.getTime() / 1000);
    expect(toUnixSeconds(date)).toBe(expected);
  });

  test('handles dates before epoch', () => {
    const date = new Date('1960-01-01T00:00:00Z');
    const result = toUnixSeconds(date);
    expect(result).toBeLessThan(0);
  });

  test('floors fractional seconds', () => {
    const date = new Date('2026-01-01T00:00:00.999Z');
    const result = toUnixSeconds(date);
    expect(result).toBe(Math.floor(date.getTime() / 1000));
  });
});

describe('fromUnixSeconds', () => {
  test('converts Unix seconds to Date', () => {
    const date = fromUnixSeconds(1_700_000_000);
    expect(date).toBeInstanceOf(Date);
    expect(date.getTime()).toBe(1_700_000_000_000);
  });

  test('0 → epoch', () => {
    expect(fromUnixSeconds(0).getTime()).toBe(0);
  });
});

describe('nowUnixSeconds', () => {
  test('returns a positive integer close to current time', () => {
    const now = nowUnixSeconds();
    const jsNow = Math.floor(Date.now() / 1000);
    expect(now).toBeGreaterThan(1_700_000_000);
    expect(Math.abs(now - jsNow)).toBeLessThanOrEqual(1);
  });
});

describe('unixSecondsFromNow', () => {
  test('0 days → close to current time', () => {
    const result = unixSecondsFromNow(0);
    const jsNow = Math.floor(Date.now() / 1000);
    expect(Math.abs(result - jsNow)).toBeLessThanOrEqual(1);
  });

  test('30 days → 30 * 86400 seconds in future', () => {
    const result = unixSecondsFromNow(30);
    const jsNow = Math.floor(Date.now() / 1000);
    expect(result - jsNow).toBeGreaterThanOrEqual(30 * 86400 - 1);
    expect(result - jsNow).toBeLessThanOrEqual(30 * 86400 + 1);
  });

  test('negative days → past', () => {
    const result = unixSecondsFromNow(-7);
    const jsNow = Math.floor(Date.now() / 1000);
    expect(result).toBeLessThan(jsNow);
  });
});
