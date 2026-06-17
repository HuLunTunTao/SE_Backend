// AI Provider 解析器 —— 按功能选择可用的 Provider
//
// 规则（来自 spec 第 10.3 节）：
// 1. 查询 AiProviderFeature(feature, isActive=true)
// 2. 联表要求 AiProvider.isActive=true
// 3. 按 priority ASC, providerId ASC 选择第一条
// 4. 没有可用 Provider 时返回 null
//
// 内存 TTL 缓存：Provider/Feature 配置只能通过管理后台改写，频率极低，
// 但 streamText 启动前的 pre-stream 时延对 TTFT 体感影响明显，因此用一个
// 短 TTL 的 in-process 缓存避开 DB 往返。所有可能影响绑定的写操作必须
// 调用 invalidateProviderCache() 立即清空缓存。

import { prisma } from '../../../database/db-client';

export type AiFeature = 'item_suggest' | 'user_agent_chat';

export interface ResolvedProvider {
  providerId: number;
  name: string;
  apiKey: string;
  baseUrl: string;
  modelName: string;
  hasVision: boolean;
  supportsTools: boolean;
}

interface CacheEntry {
  value: ResolvedProvider | null;
  expiresAt: number;
}

/** 缓存有效期。Provider 改动频率低，少量 stale 可接受；写路径会主动失效。 */
const PROVIDER_CACHE_TTL_MS = 5 * 60 * 1000;

// feature 空间目前只有 2 个，无需 LRU 容量上限；用 Map 即可（命名沿用 LRU 习惯）。
const providerCache = new Map<AiFeature, CacheEntry>();

/**
 * 解析指定功能当前可用的 Provider。
 * 命中 TTL 缓存时跳过 DB 查询。
 * 第一阶段每个功能只使用一个 Provider，不实现自动故障转移。
 */
export async function resolveProvider(feature: AiFeature): Promise<ResolvedProvider | null> {
  const now = Date.now();
  const cached = providerCache.get(feature);
  if (cached !== undefined && cached.expiresAt > now) {
    return cached.value;
  }

  const fresh = await fetchProviderFromDb(feature);
  providerCache.set(feature, { value: fresh, expiresAt: now + PROVIDER_CACHE_TTL_MS });
  return fresh;
}

/**
 * 主动清空 Provider 解析缓存。
 * 任何修改 AiProvider/AiProviderFeature 的管理后台写路径都必须调用本函数。
 * 不传参时清空全部 feature 的缓存；传 feature 时仅清空该 feature。
 */
export function invalidateProviderCache(feature?: AiFeature): void {
  if (feature === undefined) {
    providerCache.clear();
    return;
  }
  providerCache.delete(feature);
}

async function fetchProviderFromDb(feature: AiFeature): Promise<ResolvedProvider | null> {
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
          supportsTools: true,
        },
      },
    },
  });

  if (binding === null) return null;

  return {
    providerId: binding.providerId,
    name: binding.provider.name,
    apiKey: binding.provider.apiKey,
    baseUrl: binding.provider.baseUrl,
    modelName: binding.provider.modelName,
    hasVision: binding.provider.hasVision,
    supportsTools: binding.provider.supportsTools,
  };
}
