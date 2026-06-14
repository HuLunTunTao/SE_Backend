// GLM (智谱 AI) Embedding API 客户端
//
// 文档: https://open.bigmodel.cn/dev/api/normal-model/embedding
// 端点: POST /embeddings

import { GLM_EMBEDDING_CONFIG } from '../config/env';
import { logger } from './logger';
import type { Result } from './result';

export type GlmEmbeddingError = 'embedding_api_failed';

export type EmbeddingDimensions = 256 | 512 | 1024 | 2048;

export type EmbeddingInput = string | string[];

// embedding-3 的 API 限制
const MAX_ARRAY_LENGTH = 64;
const MAX_STRING_CHARS = 12000;

export interface EmbeddingResult {
  embeddings: number[][];
  usage: {
    promptTokens: number;
    totalTokens: number;
  };
}

interface GlmApiResponse {
  model: string;
  object: string;
  data: {
    index: number;
    object: string;
    embedding: number[];
  }[];
  usage: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface EmbeddingServiceConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  defaultDimensions: EmbeddingDimensions;
  timeoutMs: number;
  mockEnabled: boolean;
}

interface EmbeddingLogger {
  info: (object: Record<string, unknown>, message: string) => void;
  warn: (object: Record<string, unknown>, message: string) => void;
}

interface HttpSuccess<TBody> {
  httpStatus: number;
  body: TBody;
}

interface HttpFailure {
  category: 'http_error' | 'invalid_json' | 'network_error' | 'timeout';
  httpStatus?: number;
}

// ─── Public API ──────────────────────────────────────────────────────────

export async function generateEmbedding(
  input: EmbeddingInput,
  dimensions?: EmbeddingDimensions,
): Promise<Result<EmbeddingResult, GlmEmbeddingError>> {
  return generateEmbeddingWithConfig(
    input,
    dimensions,
    GLM_EMBEDDING_CONFIG,
    fetch,
    logger,
  );
}

export async function generateEmbeddingWithConfig(
  input: EmbeddingInput,
  dimensions: EmbeddingDimensions | undefined,
  config: EmbeddingServiceConfig,
  fetcher: Fetcher,
  log: EmbeddingLogger,
): Promise<Result<EmbeddingResult, GlmEmbeddingError>> {
  // ── 配置校验 ──────────────────────────────────────────────────────────
  if (!config.enabled) {
    log.warn({}, 'GLM Embedding is disabled; returning error');
    return { ok: false, error: 'embedding_api_failed' };
  }

  // ── 输入校验 ──────────────────────────────────────────────────────────
  const inputError = validateInput(input);
  if (inputError !== null) {
    log.warn({ reason: inputError }, 'GLM Embedding input rejected');
    return { ok: false, error: 'embedding_api_failed' };
  }

  const resolvedDimensions = dimensions ?? config.defaultDimensions;

  // ── Mock 模式 ─────────────────────────────────────────────────────────
  if (config.mockEnabled) {
    const inputCount = typeof input === 'string' ? 1 : input.length;
    log.info(
      {
        input_length: inputCount,
        dimensions: resolvedDimensions,
        model: config.defaultModel,
        mock: true,
      },
      'GLM Embedding mock mode; returning zero embedding',
    );
    return {
      ok: true,
      value: {
        embeddings: Array.from({ length: inputCount }, () =>
          Array.from<number>({ length: resolvedDimensions }).fill(0),
        ),
        usage: { promptTokens: 0, totalTokens: 0 },
      },
    };
  }

  // ── API Key 非空校验 ─────────────────────────────────────────────────
  if (config.apiKey.trim().length === 0) {
    log.warn({}, 'GLM Embedding apiKey is empty; refusing real API call');
    return { ok: false, error: 'embedding_api_failed' };
  }

  const url = `${config.baseUrl.replace(/\/+$/u, '')}/embeddings`;

  const body: Record<string, unknown> = {
    model: config.defaultModel,
    input,
  };
  if (resolvedDimensions !== 1024) {
    body['dimensions'] = resolvedDimensions;
  }

  const result = await postJson<GlmApiResponse>(
    fetcher,
    url,
    body,
    { Authorization: `Bearer ${config.apiKey}` },
    config.timeoutMs,
  );

  if (!result.ok) {
    log.warn(
      {
        category: result.error.category,
        input_length: typeof input === 'string' ? 1 : input.length,
      },
      'GLM Embedding API request failed',
    );
    return { ok: false, error: 'embedding_api_failed' };
  }

  if (!isValidGlmResponse(result.value.body)) {
    log.warn(
      { http_status: result.value.httpStatus },
      'GLM Embedding API returned malformed response',
    );
    return { ok: false, error: 'embedding_api_failed' };
  }

  const apiBody = result.value.body;
  const inputCount = typeof input === 'string' ? 1 : input.length;

  // ── 响应内容校验 ──────────────────────────────────────────────────────
  const contentError = validateResponseContent(apiBody, inputCount, resolvedDimensions);
  if (contentError !== null) {
    log.warn(
      { reason: contentError, http_status: result.value.httpStatus },
      'GLM Embedding response content validation failed',
    );
    return { ok: false, error: 'embedding_api_failed' };
  }

  // ── 按 index 排序，不盲信返回数组顺序 ────────────────────────────────
  const sortedData = [...apiBody.data].sort((a, b) => a.index - b.index);

  return {
    ok: true,
    value: {
      embeddings: sortedData.map((entry) => entry.embedding),
      usage: {
        promptTokens: apiBody.usage.prompt_tokens,
        totalTokens: apiBody.usage.total_tokens,
      },
    },
  };
}

// ─── Input validation ────────────────────────────────────────────────────

function validateInput(input: EmbeddingInput): string | null {
  if (typeof input === 'string') {
    if (input.trim().length === 0) {
      return 'empty_string';
    }
    if (input.length > MAX_STRING_CHARS) {
      return `string_too_long: max ${MAX_STRING_CHARS} chars, got ${input.length}`;
    }
    return null;
  }

  if (input.length === 0) {
    return 'empty_array';
  }
  if (input.length > MAX_ARRAY_LENGTH) {
    return `array_too_long: max ${MAX_ARRAY_LENGTH} items, got ${input.length}`;
  }
  for (let i = 0; i < input.length; i++) {
    const item = input[i]!;
    if (item.trim().length === 0) {
      return `empty_string_at_index_${i}`;
    }
  }
  return null;
}

// ─── Response content validation ─────────────────────────────────────────

function validateResponseContent(
  response: GlmApiResponse,
  expectedCount: number,
  expectedDimensions: number,
): string | null {
  // 数量一致
  if (response.data.length !== expectedCount) {
    return `count_mismatch: expected ${expectedCount}, got ${response.data.length}`;
  }

  for (const entry of response.data) {
    // 维度一致
    if (entry.embedding.length !== expectedDimensions) {
      return `dimension_mismatch_at_index_${entry.index}: expected ${expectedDimensions}, got ${entry.embedding.length}`;
    }
    // 每个元素为有限数字
    for (let i = 0; i < entry.embedding.length; i++) {
      if (!Number.isFinite(entry.embedding[i]!)) {
        return `non_finite_value_at_index_${entry.index}_element_${i}`;
      }
    }
  }

  return null;
}

// ─── HTTP helper ────────────────────────────────────────────────────────

async function postJson<TBody>(
  fetcher: Fetcher,
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Result<HttpSuccess<TBody>, HttpFailure>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, error: { category: 'http_error', httpStatus: response.status } };
    }

    try {
      return {
        ok: true,
        value: { httpStatus: response.status, body: (await response.json()) as TBody },
      };
    } catch {
      return { ok: false, error: { category: 'invalid_json', httpStatus: response.status } };
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, error: { category: 'timeout' } };
    }
    return { ok: false, error: { category: 'network_error' } };
  } finally {
    clearTimeout(timeout);
  }
}

// ─── Response shape validation ──────────────────────────────────────────

function isValidGlmResponse(value: unknown): value is GlmApiResponse {
  if (!isRecord(value)) return false;
  if (typeof value['model'] !== 'string') return false;
  if (value['object'] !== 'list') return false;
  if (!Array.isArray(value['data'])) return false;

  for (const entry of value['data']) {
    if (!isRecord(entry)) return false;
    if (typeof entry['index'] !== 'number') return false;
    if (entry['object'] !== 'embedding') return false;
    if (!Array.isArray(entry['embedding'])) return false;
  }

  const usage = value['usage'];
  if (!isRecord(usage)) return false;
  if (typeof usage['prompt_tokens'] !== 'number') return false;
  if (typeof usage['total_tokens'] !== 'number') return false;

  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ─── Test seam ──────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/naming-convention -- test seam */
export const __generateEmbeddingWithConfig = generateEmbeddingWithConfig;
/* eslint-enable @typescript-eslint/naming-convention */
