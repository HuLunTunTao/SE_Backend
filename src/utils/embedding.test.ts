/* eslint-disable @typescript-eslint/require-await -- mock functions must match Fetcher: Promise<Response> */
import { describe, expect, mock, test } from 'bun:test';

// 直接 import 可测试版本，不依赖 YAML 配置
const { __generateEmbeddingWithConfig: generateEmbeddingWithConfig } = await import('./embedding');

import type { EmbeddingDimensions, EmbeddingResult } from './embedding';

// ─── Helpers ─────────────────────────────────────────────────────────────

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface TestConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  defaultDimensions: EmbeddingDimensions;
  timeoutMs: number;
  mockEnabled: boolean;
}

function mockConfig(overrides: Partial<TestConfig> = {}): TestConfig {
  return {
    enabled: true,
    apiKey: 'test-api-key',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'embedding-3',
    defaultDimensions: 1024,
    timeoutMs: 5000,
    mockEnabled: false,
    ...overrides,
  };
}

function mockLogger(): {
  info: (object: Record<string, unknown>, message: string) => void;
  warn: (object: Record<string, unknown>, message: string) => void;
} {
  return {
    /* eslint-disable @typescript-eslint/no-empty-function -- mock */
    info: mock(() => {}),
    warn: mock(() => {}),
    /* eslint-enable @typescript-eslint/no-empty-function */
  };
}

function mockFetcher(fn: Fetcher): Fetcher {
  return mock(fn) as unknown as Fetcher;
}

function makeGlmResponse(
  embeddings: number[][],
  overrides: { model?: string; promptTokens?: number; totalTokens?: number } = {},
): Response {
  const body = {
    model: overrides.model ?? 'embedding-3',
    object: 'list',
    data: embeddings.map((embedding, index) => ({
      index,
      object: 'embedding',
      embedding,
    })),
    usage: {
      prompt_tokens: overrides.promptTokens ?? 10,
      total_tokens: overrides.totalTokens ?? 10,
    },
  };
  return new Response(JSON.stringify(body), { status: 200 });
}

function makeErrorResponse(status: number): Response {
  return new Response(JSON.stringify({ error: { code: 'error', message: 'fail' } }), { status });
}

// ─── Tests ───────────────────────────────────────────────────────────────

describe('generateEmbeddingWithConfig', () => {
  // ── Mock mode ──────────────────────────────────────────────────────

  test('mock mode returns zero vectors without calling fetch', async () => {
    const fetcher = mockFetcher(async () => {
      throw new Error('fetch should not be called in mock mode');
    });
    const log = mockLogger();
    const config = mockConfig({ mockEnabled: true });

    const result = await generateEmbeddingWithConfig('hello', undefined, config, fetcher, log);

    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: EmbeddingResult }).value;
    expect(value.embeddings).toHaveLength(1);
    expect(value.embeddings[0]).toHaveLength(1024);
    expect(value.embeddings[0]!.every((n) => n === 0)).toBe(true);
    expect(value.usage.promptTokens).toBe(0);
    expect(value.usage.totalTokens).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('mock mode with string array returns correct count', async () => {
    const fetcher = mockFetcher(async () => new Response());
    const config = mockConfig({ mockEnabled: true });

    const result = await generateEmbeddingWithConfig(
      ['a', 'b', 'c'],
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: EmbeddingResult }).value;
    expect(value.embeddings).toHaveLength(3);
    expect(value.embeddings[0]).toHaveLength(1024);
  });

  test('mock mode with custom dimensions returns correct vector length', async () => {
    const fetcher = mockFetcher(async () => new Response());
    const config = mockConfig({ mockEnabled: true, defaultDimensions: 256 });

    const result = await generateEmbeddingWithConfig('test', 512, config, fetcher, mockLogger());

    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: EmbeddingResult }).value;
    expect(value.embeddings[0]).toHaveLength(512);
  });

  // ── Single string input ────────────────────────────────────────────

  test('single string input returns one embedding', async () => {
    const embedding = [0.1, 0.2, 0.3];
    const fetcher = mockFetcher(async () => makeGlmResponse([embedding]));
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: EmbeddingResult }).value;
    expect(value.embeddings).toHaveLength(1);
    expect(value.embeddings[0]).toEqual(embedding);
  });

  // ── Array input ────────────────────────────────────────────────────

  test('array input returns multiple embeddings with correct order', async () => {
    const e0 = [0.1, 0.2];
    const e1 = [0.3, 0.4];
    const e2 = [0.5, 0.6];
    const fetcher = mockFetcher(async () => makeGlmResponse([e0, e1, e2]));
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      ['a', 'b', 'c'],
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: EmbeddingResult }).value;
    expect(value.embeddings).toHaveLength(3);
    expect(value.embeddings[0]).toEqual(e0);
    expect(value.embeddings[1]).toEqual(e1);
    expect(value.embeddings[2]).toEqual(e2);
  });

  // ── Custom dimensions ──────────────────────────────────────────────

  test('custom dimensions included in request body', async () => {
    let capturedBody: Record<string, unknown> = {};
    const fetcher = mockFetcher(async (_url, init?) => {
      capturedBody = JSON.parse(init!.body as string) as Record<string, unknown>;
      return makeGlmResponse([[0.1, 0.2]]);
    });
    const config = mockConfig({ defaultDimensions: 1024 });

    await generateEmbeddingWithConfig('test', 256, config, fetcher, mockLogger());

    expect(capturedBody['dimensions']).toBe(256);
  });

  test('default dimensions not sent in body when 1024 (API default)', async () => {
    let capturedBody: Record<string, unknown> = {};
    const fetcher = mockFetcher(async (_url, init?) => {
      capturedBody = JSON.parse(init!.body as string) as Record<string, unknown>;
      return makeGlmResponse([[0.1, 0.2]]);
    });
    const config = mockConfig({ defaultDimensions: 1024 });

    await generateEmbeddingWithConfig('test', undefined, config, fetcher, mockLogger());

    expect(capturedBody['dimensions']).toBeUndefined();
  });

  // ── Error handling ─────────────────────────────────────────────────

  test('HTTP error response → embedding_api_failed', async () => {
    const fetcher = mockFetcher(async () => makeErrorResponse(401));
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('embedding_api_failed');
    }
  });

  test('malformed JSON body → embedding_api_failed', async () => {
    const fetcher = mockFetcher(async () => new Response('not json', { status: 200 }));
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('embedding_api_failed');
    }
  });

  test('malformed response shape → embedding_api_failed', async () => {
    const fetcher = mockFetcher(
      async () => new Response(JSON.stringify({ not: 'valid' }), { status: 200 }),
    );
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('embedding_api_failed');
    }
  });

  test('network error → embedding_api_failed', async () => {
    const fetcher = mockFetcher(async () => {
      throw new Error('network down');
    });
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('embedding_api_failed');
    }
  });

  test('disabled config → embedding_api_failed', async () => {
    const fetcher = mockFetcher(async () => new Response());
    const config = mockConfig({ enabled: false });

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe('embedding_api_failed');
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  // ── Usage tracking ─────────────────────────────────────────────────

  test('usage tokens are passed through correctly', async () => {
    const fetcher = mockFetcher(async () =>
      makeGlmResponse([[0.1]], { promptTokens: 42, totalTokens: 42 }),
    );
    const config = mockConfig();

    const result = await generateEmbeddingWithConfig(
      'hello',
      undefined,
      config,
      fetcher,
      mockLogger(),
    );

    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: EmbeddingResult }).value;
    expect(value.usage.promptTokens).toBe(42);
    expect(value.usage.totalTokens).toBe(42);
  });

  // ── Model name passed ──────────────────────────────────────────────

  test('model name from config is sent in request body', async () => {
    let capturedBody: Record<string, unknown> = {};
    const fetcher = mockFetcher(async (_url, init?) => {
      capturedBody = JSON.parse(init!.body as string) as Record<string, unknown>;
      return makeGlmResponse([[0.1]]);
    });
    const config = mockConfig({ defaultModel: 'embedding-3' });

    await generateEmbeddingWithConfig('test', undefined, config, fetcher, mockLogger());

    expect(capturedBody['model']).toBe('embedding-3');
  });

  // ── Auth header ────────────────────────────────────────────────────

  test('Authorization header is sent with Bearer token', async () => {
    let capturedHeaders: Record<string, string> = {};
    const fetcher = mockFetcher(async (_url, init?) => {
      capturedHeaders = (init!.headers as Record<string, string>) ?? {};
      return makeGlmResponse([[0.1]]);
    });
    const config = mockConfig({ apiKey: 'my-secret-key' });

    await generateEmbeddingWithConfig('test', undefined, config, fetcher, mockLogger());

    expect(capturedHeaders['Authorization']).toBe('Bearer my-secret-key');
  });
});
