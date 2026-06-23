import { describe, expect, test } from 'bun:test';

import type { ConversationId, UserId } from '../../../../utils/ids';

const { canonicalizePair, getParticipantSide, getPeerId, asConversationId, MAX_TEXT_LENGTH } =
  await import('./chat-validation');

describe('canonicalizePair', () => {
  test('a < b → a stays first', () => {
    const result = canonicalizePair(3 as UserId, 7 as UserId);
    expect(result).toEqual({ userAId: 3 as UserId, userBId: 7 as UserId });
  });

  test('a > b → swap so smaller is first', () => {
    const result = canonicalizePair(9 as UserId, 2 as UserId);
    expect(result).toEqual({ userAId: 2 as UserId, userBId: 9 as UserId });
  });

  test('a === b → returns equal pair (caller must guard against self-chat)', () => {
    const result = canonicalizePair(5 as UserId, 5 as UserId);
    expect(result).toEqual({ userAId: 5 as UserId, userBId: 5 as UserId });
  });
});

describe('getParticipantSide', () => {
  test('actor is side A', () => {
    expect(getParticipantSide({ userAId: 7, userBId: 9 }, 7 as UserId)).toBe('A');
  });

  test('actor is side B', () => {
    expect(getParticipantSide({ userAId: 7, userBId: 9 }, 9 as UserId)).toBe('B');
  });

  test('actor not in conversation → null', () => {
    expect(getParticipantSide({ userAId: 7, userBId: 9 }, 3 as UserId)).toBeNull();
  });
});

describe('getPeerId', () => {
  test('actor is A → returns B', () => {
    expect(getPeerId({ userAId: 7, userBId: 9 }, 7 as UserId)).toBe(9 as UserId);
  });

  test('actor is B → returns A', () => {
    expect(getPeerId({ userAId: 7, userBId: 9 }, 9 as UserId)).toBe(7 as UserId);
  });
});

describe('asConversationId', () => {
  test('brands a number as ConversationId', () => {
    const id = asConversationId(42);
    expect(id).toBe(42 as ConversationId);
  });
});

describe('MAX_TEXT_LENGTH', () => {
  test('is 2000', () => {
    expect(MAX_TEXT_LENGTH).toBe(2000);
  });
});
