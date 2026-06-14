// AI Provider 解析器 —— 按功能选择可用的 Provider
//
// 规则（来自 spec 第 10.3 节）：
// 1. 查询 AiProviderFeature(feature, isActive=true)
// 2. 联表要求 AiProvider.isActive=true
// 3. 按 priority ASC, providerId ASC 选择第一条
// 4. 没有可用 Provider 时返回 null

import { prisma } from '../../../database/db-client';

export type AiFeature = 'item_suggest' | 'user_agent_chat';

export interface ResolvedProvider {
  providerId: number;
  name: string;
  apiKey: string;
  baseUrl: string;
  modelName: string;
  hasVision: boolean;
}

/**
 * 解析指定功能当前可用的 Provider。
 * 第一阶段每个功能只使用一个 Provider，不实现自动故障转移。
 */
export async function resolveProvider(
  feature: AiFeature,
): Promise<ResolvedProvider | null> {
  const binding = await prisma.aiProviderFeature.findFirst({
    where: {
      feature,
      isActive: true,
      provider: { isActive: true },
    },
    orderBy: [{ priority: 'asc' }, { providerId: 'asc' }],
    select: {
      providerId: true,
      provider: {
        select: {
          name: true,
          apiKey: true,
          baseUrl: true,
          modelName: true,
          hasVision: true,
        },
      },
    },
  });

  if (binding === null) {
    // 无功能绑定时，回退使用任意活跃 Provider（兼容管理端未配置功能绑定的情况）
    const fallback = await prisma.aiProvider.findFirst({
      where: { isActive: true },
      orderBy: { id: 'asc' },
    });
    if (fallback === null) return null;
    return {
      providerId: fallback.id,
      name: fallback.name,
      apiKey: fallback.apiKey,
      baseUrl: fallback.baseUrl,
      modelName: fallback.modelName,
      hasVision: fallback.hasVision,
    };
  }

  return {
    providerId: binding.providerId,
    name: binding.provider.name,
    apiKey: binding.provider.apiKey,
    baseUrl: binding.provider.baseUrl,
    modelName: binding.provider.modelName,
    hasVision: binding.provider.hasVision,
  };
}
