import { describe, expect, mock, test } from 'bun:test';

await mock.module('../config/prohibited-words', () => ({
  PROHIBITED_WORDS: ['hello', 'forbiddenword', 'badword', '禁词', ''] as const,
}));

const { findProhibitedWords } = await import('./prohibited-words');

describe('findProhibitedWords', () => {
  test('returns the matched word for an exact lowercase hit', () => {
    expect(findProhibitedWords('hello world')).toEqual(['hello']);
  });

  test('is case-insensitive', () => {
    expect(findProhibitedWords('HELLO WORLD')).toEqual(['hello']);
    expect(findProhibitedWords('FoRbIdDenWoRd')).toEqual(['forbiddenword']);
  });

  test('returns empty array when no word matches', () => {
    expect(findProhibitedWords('nothing to see here')).toEqual([]);
  });

  test('matches as substring inside other text', () => {
    expect(findProhibitedWords('thisisahellohere')).toEqual(['hello']);
  });

  test('returns each matched word once even if it appears multiple times', () => {
    expect(findProhibitedWords('hello hello hello')).toEqual(['hello']);
  });

  test('returns multiple distinct hits when several words appear', () => {
    const hits = findProhibitedWords('hello and forbiddenword together');
    expect(hits).toContain('hello');
    expect(hits).toContain('forbiddenword');
    expect(hits).toHaveLength(2);
  });

  test('matches Chinese entries without case folding side effects', () => {
    expect(findProhibitedWords('用户在描述里写了禁词内容')).toEqual(['禁词']);
  });

  test('ignores empty entries in the dictionary (defends against config typos)', () => {
    expect(findProhibitedWords('hi')).toEqual([]);
  });

  test('returns empty array for empty input', () => {
    expect(findProhibitedWords('')).toEqual([]);
  });
});
