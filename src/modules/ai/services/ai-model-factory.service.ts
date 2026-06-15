// AI SDK 动态模型工厂
//
// 从数据库动态创建 OpenAI-compatible LanguageModel，不把模型写死在环境变量。
// AI SDK Core 的 streamText/generateText 需要本模块返回的模型实例。

import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { resolveProvider, type ResolvedProvider } from './ai-provider-resolver.service';
import { logger } from '../../../utils/logger';

// ─── 工厂输出 ──────────────────────────────────────────────────────────────

export interface AiModelInstance {
  /** AI SDK LanguageModel，可直接传入 streamText/generateText */
  model: LanguageModelV3;
  /** 数据库 Provider 元数据 */
  provider: ResolvedProvider;
}

export type ModelFactoryError =
  | 'ai_provider_unavailable'
  | 'ai_model_creation_failed';

// ─── 公开接口 ──────────────────────────────────────────────────────────────

/**
 * 为 user_agent_chat 功能创建 AI SDK 模型实例。
 * 成功时返回模型 + Provider 元数据；没有可用 Provider 或创建失败时返回 null + 错误码。
 *
 * API Key 禁止出现在日志和错误消息中。
 */
export async function createUserAgentModel(): Promise<
  { ok: true; value: AiModelInstance } | { ok: false; error: ModelFactoryError }
> {
  const provider = await resolveProvider('user_agent_chat');
  if (provider === null) {
    logger.warn('No provider available for user_agent_chat');
    return { ok: false, error: 'ai_provider_unavailable' };
  }

  try {
    const p = createOpenAICompatible({
      name: provider.name,
      baseURL: provider.baseUrl,
      apiKey: provider.apiKey,
    });

    const model = p.languageModel(provider.modelName) as LanguageModelV3;

    logger.info(
      {
        providerId: provider.providerId,
        modelName: provider.modelName,
        supportsTools: provider.supportsTools,
      },
      'AI SDK model created for user_agent_chat',
    );

    return { ok: true, value: { model, provider } };
  } catch (err) {
    // 不记录 apiKey
    logger.error(
      {
        providerId: provider.providerId,
        modelName: provider.modelName,
        err: String(err),
      },
      'Failed to create AI SDK model',
    );
    return { ok: false, error: 'ai_model_creation_failed' };
  }
}

/**
 * 根据功能标识创建 AI SDK 模型（泛化版本，后续扩展时使用）。
 * 当前仅支持 user_agent_chat。
 */
export async function createModelForFeature(
  feature: 'user_agent_chat',
): Promise<
  { ok: true; value: AiModelInstance } | { ok: false; error: ModelFactoryError }
> {
  if (feature === 'user_agent_chat') {
    return createUserAgentModel();
  }
  // 后续扩展其他功能时在此添加分支
  return { ok: false, error: 'ai_provider_unavailable' };
}
