import { describe, expect, test } from 'bun:test';
import { apiErrorDefinitions } from './errors';

describe('apiErrorDefinitions', () => {
  test('every definition has matching code and message', () => {
    for (const [key, def] of Object.entries(apiErrorDefinitions)) {
      expect(def.code).toBeGreaterThanOrEqual(400);
      expect(def.code).toBeLessThanOrEqual(500);
      expect(String(def.message)).toBe(key);
    }
  });

  test('invalid_params → 400', () => {
    expect(apiErrorDefinitions.invalid_params).toEqual({ code: 400, message: 'invalid_params' });
  });

  test('unauthorized → 401', () => {
    expect(apiErrorDefinitions.unauthorized).toEqual({ code: 401, message: 'unauthorized' });
  });

  test('forbidden → 403', () => {
    expect(apiErrorDefinitions.forbidden).toEqual({ code: 403, message: 'forbidden' });
  });

  test('not_found → 404', () => {
    expect(apiErrorDefinitions.not_found).toEqual({ code: 404, message: 'not_found' });
  });

  test('conflict → 409', () => {
    expect(apiErrorDefinitions.conflict).toEqual({ code: 409, message: 'conflict' });
  });

  test('internal_error → 500', () => {
    expect(apiErrorDefinitions.internal_error).toEqual({ code: 500, message: 'internal_error' });
  });
});
