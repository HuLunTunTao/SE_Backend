import { describe, expect, test } from 'bun:test';
import { buildPagination, normalizePageQuery, toPrismaPagination } from './pagination';

describe('normalizePageQuery', () => {
  test('returns defaults for empty input', () => {
    expect(normalizePageQuery({})).toEqual({ page: 1, pageSize: 20 });
  });

  test('page < 1 → defaults to 1', () => {
    expect(normalizePageQuery({ page: 0 })).toEqual({ page: 1, pageSize: 20 });
    expect(normalizePageQuery({ page: -5 })).toEqual({ page: 1, pageSize: 20 });
  });

  test('pageSize > MAX (100) → clamped to 100', () => {
    expect(normalizePageQuery({ pageSize: 200 })).toEqual({ page: 1, pageSize: 100 });
  });

  test('pageSize < 1 → default 20', () => {
    expect(normalizePageQuery({ pageSize: 0 })).toEqual({ page: 1, pageSize: 20 });
    expect(normalizePageQuery({ pageSize: -1 })).toEqual({ page: 1, pageSize: 20 });
  });

  test('accepts valid page and pageSize', () => {
    expect(normalizePageQuery({ page: 3, pageSize: 50 })).toEqual({ page: 3, pageSize: 50 });
  });

  test('floors non-integer values', () => {
    expect(normalizePageQuery({ page: 2.7, pageSize: 30.1 })).toEqual({ page: 2, pageSize: 30 });
  });

  test('handles undefined and NaN gracefully', () => {
    expect(
      normalizePageQuery({ page: undefined, pageSize: NaN } as unknown as Parameters<
        typeof normalizePageQuery
      >[0]),
    ).toEqual({
      page: 1,
      pageSize: 20,
    });
  });
});

describe('toPrismaPagination', () => {
  test('page 1, pageSize 20 → skip 0, take 20', () => {
    expect(toPrismaPagination({ page: 1, pageSize: 20 })).toEqual({ skip: 0, take: 20 });
  });

  test('page 3, pageSize 50 → skip 100, take 50', () => {
    expect(toPrismaPagination({ page: 3, pageSize: 50 })).toEqual({ skip: 100, take: 50 });
  });
});

describe('buildPagination', () => {
  test('0 total → total_pages 0', () => {
    expect(buildPagination({ page: 1, pageSize: 20 }, 0)).toEqual({
      page: 1,
      page_size: 20,
      total: 0,
      total_pages: 0,
    });
  });

  test('exactly one page', () => {
    expect(buildPagination({ page: 1, pageSize: 20 }, 15)).toEqual({
      page: 1,
      page_size: 20,
      total: 15,
      total_pages: 1,
    });
  });

  test('partial last page', () => {
    expect(buildPagination({ page: 1, pageSize: 20 }, 55)).toEqual({
      page: 1,
      page_size: 20,
      total: 55,
      total_pages: 3,
    });
  });

  test('negative total → treated as 0', () => {
    const result = buildPagination({ page: 1, pageSize: 20 }, -5);
    expect(result.total).toBe(0);
    expect(result.total_pages).toBe(0);
  });

  test('NaN total → treated as 0', () => {
    const result = buildPagination({ page: 1, pageSize: 20 }, NaN);
    expect(result.total).toBe(0);
  });
});
