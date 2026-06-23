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

const DESCRIPTION_SYSTEM_PROMPT = `你是中国农业大学（CAU）校园二手交易平台"禾易遗"的商品描述助手。你的任务是为同学发布的二手商品生成一段真实、友好、有用的中文描述。

平台背景：
- 买卖双方都是本校同学，交易场景是课程结束转让教材、毕业清宿舍、升级设备出旧物等。
- 常见商品类型：教材教辅、电子数码、宿舍生活用品、运动健身器材、文具杂物等。
- 描述语气：同学之间的真诚分享，不营销、不浮夸、不催促。

生成要求：
1. 以图片中的商品为主要依据，文字信息（商品名称、分类、成色等）作为补充参考。
2. 从同学的角度描述：商品状态如何、使用了多久、有什么特点或瑕疵、适合谁用。
3. 不编造图片中未出现的信息，不夸大宣传，不使用"限时抢购""超值优惠"等商业话术。
4. 控制在 150 字以内，一段话即可，不要分条列举。

示例（一台旧台灯）：
"大二时买的台灯，用了两个学期，亮度三档可调，底座有点轻微划痕但不影响使用。换宿舍后桌子太小放不下所以出掉，适合需要在寝室书桌学习的同学。"

示例（一本教材）：
"上学期《高等数学》课的教材，同济第七版，书里有少量铅笔笔记，整体保存得挺好。适合下学期要修这门课的同学提前准备。"`;

const NAME_SYSTEM_PROMPT = `你是中国农业大学（CAU）校园二手交易平台"禾易遗"的商品命名助手。请根据用户提供的商品图片或文字信息，生成一个简短、准确的中文商品名称。

要求：
1. 以图片中的商品为主要依据，文字信息作为补充。
2. 名称应突出商品核心特征（品牌、型号、规格、适用场景等），方便同学一眼看懂是什么。
3. 简洁明了，控制在 25 字以内。
4. 不要使用"超值""热卖""必买"等营销话术。

示例：
- "罗技 K380 蓝牙键盘 九成新"
- "高等数学 同济第七版 有笔记"
- "宿舍用小台灯 三档调光"
- "几乎全新的尤尼克斯羽毛球拍"`;

const MAX_IMAGE_COUNT = 9;
const REQUEST_TIMEOUT_MS = 30_000;

function buildDescriptionFallback(input: AiSuggestInput): string {
  const name = input.name ?? '这件商品';
  const condition = input.condition ?? '成色良好';
  return `${name}，${condition}。同学自用，适合校园内当面交易，感兴趣可以私聊了解更多细节。`;
}

function buildNameFallback(input: AiSuggestInput): string {
  if (input.name?.trim()) return input.name.trim();
  if (input.description?.trim()) return input.description.trim().slice(0, 25);
  return '校园二手好物';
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
  if (input.description) parts.push(`卖家补充：${input.description}`);
  const task =
    input.mode === 'name'
      ? '请为这件校园二手商品生成一个简洁的名称'
      : '请为这件校园二手商品写一段同学之间的描述';
  if (parts.length === 0) return task;
  return `${parts.join('\n')}\n\n${task}。`;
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
        // 部分 Provider 绑定的是带思考的推理模型，思维链(reasoning_content)会与正文共享
        // token 预算。预算过小会导致正文被 finish_reason:"length" 截断到首字（如只剩"我"）。
        // 故预算放宽到 1000，并在下方对可疑短内容做回退。
        max_tokens: 1000,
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
    const finishReason =
      typeof firstChoice?.['finish_reason'] === 'string' ? firstChoice['finish_reason'] : '';

    if (content.length === 0) {
      logger.warn({ providerId: provider.id }, 'AI returned empty content, using fallback');
      return { ok: true, value: { suggestion: buildFallback(input) } };
    }

    // 推理模型思维链耗尽预算时，正文会被截断成单字/极短片段（finish_reason 多为 "length"）。
    // 这类内容长度 > 0 会绕过上面的空检查，因此单独判定并回退到模板，避免把"我"返回给用户。
    const suspiciouslyShort =
      content.length < 8 || (finishReason === 'length' && content.length < 30);
    if (suspiciouslyShort) {
      logger.warn(
        {
          providerId: provider.id,
          mode: input.mode,
          finishReason,
          contentLength: content.length,
          contentPreview: content.slice(0, 50),
        },
        'AI returned suspiciously short content, using fallback',
      );
      return { ok: true, value: { suggestion: buildFallback(input) } };
    }

    logger.info(
      {
        providerId: provider.id,
        mode: input.mode,
        finishReason,
        contentLength: content.length,
      },
      'AI suggestion generated',
    );

    return { ok: true, value: { suggestion: content } };
  } catch (err) {
    logger.warn({ err, providerId: provider.id }, 'AI API call failed, using fallback');
    return { ok: true, value: { suggestion: buildFallback(input) } };
  }
}
