// 管理员 AI 提供商配置 service —— CRUD + 测试连通性
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { Pagination } from '../../../utils/api-response';
import { prisma } from '../../../database/db-client';
import { writeLog } from './operation-log.service';
import { logger } from '../../../utils/logger';
import { normalizePageQuery, toPrismaPagination, buildPagination } from '../../../utils/pagination';
import { invalidateProviderCache } from '../../ai/services/ai-provider-resolver.service';

export interface AiProviderDto {
  id: number;
  name: string;
  base_url: string;
  model_name: string;
  has_vision: boolean;
  is_active: boolean;
  supports_tools: boolean;
  created_at: number;
  updated_at: number;
}

export interface AiProviderTestResultDto {
  model: string;
  latency_ms: number;
  response: string;
}

export interface AiProviderListResult {
  list: AiProviderDto[];
  pagination: Pagination;
}

function toDto(provider: {
  id: number;
  name: string;
  baseUrl: string;
  modelName: string;
  hasVision: boolean;
  isActive: boolean;
  supportsTools: boolean;
  createdAt: Date;
  updatedAt: Date;
}): AiProviderDto {
  return {
    id: provider.id,
    name: provider.name,
    base_url: provider.baseUrl,
    model_name: provider.modelName,
    has_vision: provider.hasVision,
    is_active: provider.isActive,
    supports_tools: provider.supportsTools,
    created_at: Math.floor(provider.createdAt.getTime() / 1000),
    updated_at: Math.floor(provider.updatedAt.getTime() / 1000),
  };
}

export async function listAiProviders(
  page: number,
  pageSize: number,
): Promise<Result<AiProviderListResult, 'internal_error'>> {
  try {
    const query = normalizePageQuery({ page, pageSize });
    const { skip, take } = toPrismaPagination(query);

    const [providers, total] = await Promise.all([
      prisma.aiProvider.findMany({
        orderBy: { id: 'asc' },
        skip,
        take,
      }),
      prisma.aiProvider.count(),
    ]);

    return {
      ok: true,
      value: {
        list: providers.map(toDto),
        pagination: buildPagination(query, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export interface CreateAiProviderInput {
  name: string;
  api_key: string;
  base_url: string;
  model_name: string;
  has_vision?: boolean;
  is_active?: boolean;
  supports_tools?: boolean;
}

export async function createAiProvider(
  actor: AuthenticatedAdmin,
  input: CreateAiProviderInput,
): Promise<Result<AiProviderDto, 'conflict' | 'internal_error'>> {
  try {
    const existing = await prisma.aiProvider.findUnique({
      where: { name: input.name },
      select: { id: true },
    });
    if (existing !== null) return { ok: false, error: 'conflict' };

    const created = await prisma.aiProvider.create({
      data: {
        name: input.name,
        apiKey: input.api_key,
        baseUrl: input.base_url,
        modelName: input.model_name,
        hasVision: input.has_vision ?? false,
        isActive: input.is_active ?? true,
        supportsTools: input.supports_tools ?? false,
      },
    });

    void writeLog({
      adminId: actor.adminId,
      action: 'ai_provider_create',
      targetType: 'ai_provider',
      targetId: created.id,
      meta: { name: input.name, model_name: input.model_name },
    });

    // 新增 Provider 可能立即被绑定到某 feature；保守起见直接清空整张缓存。
    invalidateProviderCache();

    return { ok: true, value: toDto(created) };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export interface UpdateAiProviderInput {
  name?: string;
  api_key?: string | null;
  base_url?: string;
  model_name?: string;
  has_vision?: boolean;
  is_active?: boolean;
  supports_tools?: boolean;
}

export async function updateAiProvider(
  actor: AuthenticatedAdmin,
  providerId: number,
  input: UpdateAiProviderInput,
): Promise<Result<AiProviderDto, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const provider = await prisma.aiProvider.findUnique({
      where: { id: providerId },
      select: { id: true, name: true },
    });
    if (provider === null) return { ok: false, error: 'not_found' };

    if (input.name !== undefined) {
      const dup = await prisma.aiProvider.findUnique({
        where: { name: input.name },
        select: { id: true },
      });
      if (dup !== null && dup.id !== providerId) {
        return { ok: false, error: 'conflict' };
      }
    }

    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data['name'] = input.name;
    if (input.api_key !== undefined && input.api_key !== null) data['apiKey'] = input.api_key;
    if (input.base_url !== undefined) data['baseUrl'] = input.base_url;
    if (input.model_name !== undefined) data['modelName'] = input.model_name;
    if (input.has_vision !== undefined) data['hasVision'] = input.has_vision;
    if (input.is_active !== undefined) data['isActive'] = input.is_active;
    if (input.supports_tools !== undefined) data['supportsTools'] = input.supports_tools;

    const updated = await prisma.aiProvider.update({
      where: { id: providerId },
      data,
    });

    void writeLog({
      adminId: actor.adminId,
      action: 'ai_provider_update',
      targetType: 'ai_provider',
      targetId: providerId,
      meta: { changes: { ...input, api_key: input.api_key ? '(updated)' : undefined } },
    });

    // apiKey/baseUrl/modelName/isActive 中任一变化都会让 cached ResolvedProvider 失真。
    invalidateProviderCache();

    return { ok: true, value: toDto(updated) };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function deleteAiProvider(
  actor: AuthenticatedAdmin,
  providerId: number,
): Promise<Result<void, 'not_found' | 'internal_error'>> {
  try {
    const provider = await prisma.aiProvider.findUnique({
      where: { id: providerId },
      select: { id: true, name: true },
    });
    if (provider === null) return { ok: false, error: 'not_found' };

    await prisma.aiProvider.delete({ where: { id: providerId } });

    void writeLog({
      adminId: actor.adminId,
      action: 'ai_provider_delete',
      targetType: 'ai_provider',
      targetId: providerId,
      meta: { name: provider.name },
    });

    // 被删 Provider 可能仍在缓存中；同时 cascade 影响 aiProviderFeature 绑定。
    invalidateProviderCache();

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function testAiProvider(
  providerId: number,
): Promise<Result<AiProviderTestResultDto, 'not_found' | 'ai_test_failed' | 'internal_error'>> {
  let provider: {
    id: number;
    name: string;
    apiKey: string;
    baseUrl: string;
    modelName: string;
  } | null = null;

  try {
    provider = await prisma.aiProvider.findUnique({
      where: { id: providerId },
      select: { id: true, name: true, apiKey: true, baseUrl: true, modelName: true },
    });
  } catch {
    return { ok: false, error: 'internal_error' };
  }

  if (provider === null) return { ok: false, error: 'not_found' };

  const baseUrl = provider.baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;

  const startedAt = Date.now();

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: provider.modelName,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        max_tokens: 256,
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    logger.warn({ err, providerId, url }, 'AI provider test request failed');
    return { ok: false, error: 'ai_test_failed' };
  }

  const latencyMs = Date.now() - startedAt;

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    logger.warn(
      { providerId, status: response.status },
      'AI provider test response is not valid JSON',
    );
    return { ok: false, error: 'ai_test_failed' };
  }

  if (!response.ok) {
    logger.warn(
      { providerId, status: response.status, body },
      'AI provider test returned error status',
    );
    return { ok: false, error: 'ai_test_failed' };
  }

  const rawBody = body as Record<string, unknown>;
  const choices = rawBody['choices'];
  const firstChoice = Array.isArray(choices)
    ? (choices[0] as Record<string, unknown> | undefined)
    : undefined;
  const message = firstChoice?.['message'] as Record<string, unknown> | undefined;
  const content = typeof message?.['content'] === 'string' ? message['content'].trim() : '';

  const finishReason =
    typeof firstChoice?.['finish_reason'] === 'string' ? firstChoice['finish_reason'] : undefined;

  if (content.length === 0) {
    // 推理模型可能把所有 token 花在 reasoning 上，正文为空但连通性正常
    if (finishReason === 'length' || finishReason === 'stop') {
      return {
        ok: true,
        value: {
          model: provider.modelName,
          latency_ms: latencyMs,
          response:
            finishReason === 'length'
              ? '(模型无正文输出，可能被推理token消耗，连通性正常)'
              : '(模型返回空内容，但连通性正常)',
        },
      };
    }
    logger.warn({ providerId, finishReason }, 'AI provider test response has no text content');
    return { ok: false, error: 'ai_test_failed' };
  }

  return {
    ok: true,
    value: {
      model: provider.modelName,
      latency_ms: latencyMs,
      response: content,
    },
  };
}
