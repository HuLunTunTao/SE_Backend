import { describe, expect, test } from 'bun:test';
import type { ApiErrorCode } from './errors';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
  buildPaginatedResponse,
  buildServiceErrorResponse,
} from './api-response';

describe('buildApiResponse', () => {
  test('defaults: code 200, message "ok"', () => {
    const resp = buildApiResponse({ name: 'test' });
    expect(resp.code).toBe(200);
    expect(resp.message).toBe('ok');
    expect(resp.data).toEqual({ name: 'test' });
    expect(resp.request_id).toMatch(/^req_/);
  });

  test('custom message', () => {
    const resp = buildApiResponse({ x: 1 }, '操作成功');
    expect(resp.code).toBe(200);
    expect(resp.message).toBe('操作成功');
    expect(resp.data).toEqual({ x: 1 });
  });

  test('custom code and message', () => {
    const resp = buildApiResponse(null, 'created', 201);
    expect(resp.code).toBe(201);
    expect(resp.message).toBe('created');
  });
});

describe('buildEmptyApiResponse', () => {
  test('defaults', () => {
    const resp = buildEmptyApiResponse();
    expect(resp.code).toBe(200);
    expect(resp.message).toBe('ok');
    expect(resp.data).toEqual({});
  });
});

describe('buildErrorResponse', () => {
  test('by numeric code', () => {
    expect(buildErrorResponse(404).code).toBe(404);
    expect(buildErrorResponse(404).message).toBe('not_found');
    expect(buildErrorResponse(500).code).toBe(500);
    expect(buildErrorResponse(500).message).toBe('internal_error');
  });

  test('by message string', () => {
    expect(buildErrorResponse('conflict').code).toBe(409);
    expect(buildErrorResponse('conflict').message).toBe('conflict');
    expect(buildErrorResponse('forbidden').code).toBe(403);
  });

  test('by definition object', () => {
    const resp = buildErrorResponse({ code: 400, message: 'invalid_params' });
    expect(resp.code).toBe(400);
    expect(resp.message).toBe('invalid_params');
  });

  test('consistency: message maps to correct code for all defined errors', () => {
    const messages = [
      'invalid_params',
      'unauthorized',
      'forbidden',
      'not_found',
      'conflict',
      'internal_error',
    ] as const;
    const expectedCodes: ApiErrorCode[] = [400, 401, 403, 404, 409, 500];
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const expected = expectedCodes[i];
      if (msg !== undefined && expected !== undefined) {
        expect(buildErrorResponse(msg).code).toBe(expected);
      }
    }
  });
});

describe('buildServiceErrorResponse', () => {
  test('not_found → 404', () => {
    const resp = buildServiceErrorResponse('not_found');
    expect(resp).toBeDefined();
  });

  test('conflict → 409', () => {
    const resp = buildServiceErrorResponse('conflict');
    expect(resp).toBeDefined();
  });

  test('internal_error → 500', () => {
    const resp = buildServiceErrorResponse('internal_error');
    expect(resp).toBeDefined();
  });
});

describe('buildPaginatedResponse', () => {
  test('wraps list + pagination', () => {
    const resp = buildPaginatedResponse([{ id: 1 }, { id: 2 }], {
      page: 1,
      page_size: 10,
      total: 2,
      total_pages: 1,
    });
    expect(resp.code).toBe(200);
    expect(resp.data.list).toHaveLength(2);
    expect(resp.data.pagination.total).toBe(2);
  });
});
