// AI 辅助描述 service —— 根据已填信息生成建议描述或商品名称。
// 通过 resolveProvider('item_suggest') 获取管理员按功能分配的 Provider；失败时降级到模板。
import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import { resolveProvider } from '../../ai/services/ai-provider-resolver.service';
import type { Result } from '../../../utils/result';
import type { AuthenticatedUser } from '../../../middleware/auth-user';

export interface AiSuggestInput {
  mode: 'description' | 'name';
  category?: string;
  name?: string;
  condition?: string;
  description?: string;
  image_ids?: number[];
}

const DESCRIPTION_SYSTEM_PROMPT =
  '你是校园二手交易平台的商品描述助手。请仔细分析用户提供的商品图片，根据图片中商品的实际情况生成一段简洁、真实、友好的中文商品描述。图片中的商品是主要信息来源，文字信息（商品名称、分类、成色等）仅作参考。不要夸大宣传，不要编造商品图片中未出现的信息，控制在 150 字以内。';

const NAME_SYSTEM_PROMPT =
  '你是校园二手交易平台的商品命名助手。根据用户提供的商品图片或文字描述，生成一个简短、准确的中文商品名称。如果提供了图片，请以图片中的商品为主要依据；如果没有图片，则根据文字描述生成。名称应简洁明了，突出商品核心特征，控制在 30 字以内。不要编造信息。';

const MAX_IMAGE_COUNT = 9;
const REQUEST_TIMEOUT_MS = 30_000;

function buildDescriptionFallback(input: AiSuggestInput): string {
  const name = input.name ?? '这件商品';
  const condition = input.condition ?? '成色良好';
  return `${name}，${condition}。适合校园内同学自用，支持当面交易，欢迎咨询细节。`;
}

function buildNameFallback(input: AiSuggestInput): string {
  if (input.name?.trim()) return input.name.trim();
  if (input.description?.trim()) return input.description.trim().slice(0, 20);
  return '二手商品';
}

function buildFallback(input: AiSuggestInput): string {
  if (input.mode === 'name') return buildNameFallback(input);
  return buildDescriptionFallback(input);
}

function buildTextContent(input: AiSuggestInput): string {
  const parts: string[] = [];
  if (input.name) parts.push(`商品名：${input.name}`);
  if (input.category) parts.push(`分类：${input.category}`);
  if (input.condition) parts.push(`成色：${input.condition}`);
  if (input.description) parts.push(`补充信息：${input.description}`);
  const task = input.mode === 'name' ? '生成名称' : '生成描述';
  if (parts.length === 0) return `请为一件校园二手商品${task}。`;
  return `请为以下商品${task}。\n${parts.join('\n')}`;
}

export interface AiSuggestResult {
  suggestion: string;
}

export async function generateAiSuggestion(
  actor: AuthenticatedUser,
  input: AiSuggestInput,
): Promise<Result<AiSuggestResult, 'invalid_params'>> {
  // ── 后端校验（防御性） ──
  if (input.mode === 'description') {
    if (!input.image_ids || input.image_ids.length === 0) {
      logger.warn('AI suggest: description mode requires at least one image');
      return { ok: false, error: 'invalid_params' };
    }
  }

  if (input.mode === 'name') {
    const hasImages = input.image_ids !== undefined && input.image_ids.length > 0;
    const hasDescription =
      typeof input.description === 'string' && input.description.trim().length > 0;
    if (!hasImages && !hasDescription) {
      logger.warn('AI suggest: name mode requires at least one image or a non-empty description');
      return { ok: false, error: 'invalid_params' };
    }
  }

  const imageIds = input.image_ids ?? [];
  const uniqueImageIds = [...new Set(imageIds)];
  if (imageIds.length > MAX_IMAGE_COUNT || uniqueImageIds.length !== imageIds.length) {
    return { ok: false, error: 'invalid_params' };
  }

  let imageUrlMap = new Map<number, string>();
  if (uniqueImageIds.length > 0) {
    try {
      const images = await prisma.image.findMany({
        where: {
          id: { in: uniqueImageIds },
          uploaderId: actor.userId,
          deletedAt: null,
        },
        select: { id: true, url: true },
      });
      if (images.length !== uniqueImageIds.length) {
        return { ok: false, error: 'invalid_params' };
      }
      imageUrlMap = new Map(images.map((image) => [image.id, image.url]));
    } catch (err) {
      logger.warn({ err, userId: actor.userId }, 'Failed to load AI suggestion images');
      return { ok: true, value: { suggestion: buildFallback(input) } };
    }
  }

  // 1. 查找 active provider
  let provider: {
    id: number;
    apiKey: string;
    baseUrl: string;
    modelName: string;
    hasVision: boolean;
  } | null = null;
  try {
    const resolved = await resolveProvider('item_suggest');
    if (resolved !== null) {
      provider = {
        id: resolved.providerId,
        apiKey: resolved.apiKey,
        baseUrl: resolved.baseUrl,
        modelName: resolved.modelName,
        hasVision: resolved.hasVision,
      };
    }
  } catch (err) {
    logger.warn({ err }, 'Failed to resolve item_suggest provider, using fallback');
  }

  if (provider === null) {
    return { ok: true, value: { suggestion: buildFallback(input) } };
  }

  // 2. 构建 messages
  const systemPrompt = input.mode === 'name' ? NAME_SYSTEM_PROMPT : DESCRIPTION_SYSTEM_PROMPT;
  const messages: Record<string, unknown>[] = [{ role: 'system', content: systemPrompt }];

  const hasImages =
    provider.hasVision && input.image_ids !== undefined && input.image_ids.length > 0;

  if (hasImages) {
    const content: Record<string, unknown>[] = [{ type: 'text', text: buildTextContent(input) }];

    for (const imageId of input.image_ids!) {
      const imageUrl = imageUrlMap.get(imageId);
      if (imageUrl === undefined) continue;
      content.push({
        type: 'image_url',
        image_url: { url: imageUrl },
      });
    }

    messages.push({ role: 'user', content });
  } else {
    messages.push({ role: 'user', content: buildTextContent(input) });
  }

  // 3. 调用 AI API
  try {
    const baseUrl = provider.baseUrl.replace(/\/+$/, '');
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: provider.modelName,
        messages,
        max_tokens: 300,
        temperature: 0.7,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      logger.warn(
        { providerId: provider.id, status: response.status },
        'AI API returned error status, using fallback',
      );
      return { ok: true, value: { suggestion: buildFallback(input) } };
    }

    const body = (await response.json()) as Record<string, unknown>;
    const choices = body['choices'];
    const firstChoice = Array.isArray(choices)
      ? (choices[0] as Record<string, unknown> | undefined)
      : undefined;
    const message = firstChoice?.['message'] as Record<string, unknown> | undefined;
    const content = typeof message?.['content'] === 'string' ? message['content'].trim() : '';

    if (content.length === 0) {
      logger.warn({ providerId: provider.id }, 'AI returned empty content, using fallback');
      return { ok: true, value: { suggestion: buildFallback(input) } };
    }

    return { ok: true, value: { suggestion: content } };
  } catch (err) {
    logger.warn({ err, providerId: provider.id }, 'AI API call failed, using fallback');
    return { ok: true, value: { suggestion: buildFallback(input) } };
  }
}
