// search_items 工具 —— 封装混合检索
import type { ToolDefinition, UiArtifact, ToolResult } from './types';
import { retrieveItems } from '../item-retrieval.service';
import type { SearchPlan } from '../query-intent.service';
import { prisma } from '../../../../database/db-client';
import { getImageUrlMap } from '../../../user/services/image.service';

interface SearchItemsArgs {
  query: string;
  category: string | undefined;
  condition: string | undefined;
  min_price: number | undefined;
  max_price: number | undefined;
  trade_locations: string[] | undefined;
  sort: string | undefined;
  limit: number | undefined;
}

interface SearchItemData {
  item_id: number;
  name: string;
  price: string;
  condition: string;
  category: string;
  trade_locations: string[];
  description: string;
  cover_image: string | null;
}

interface SearchItemsResult {
  items: SearchItemData[];
  total: number;
  semantic_search_used: boolean;
}

export const searchItemsTool: ToolDefinition<SearchItemsArgs, SearchItemsResult> = {
  name: 'search_items',
  description: '按用户需求搜索当前平台可购买商品。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 100, description: '搜索关键词或自然语言描述' },
      category: { type: 'string', maxLength: 50, description: '商品分类' },
      condition: { type: 'string', enum: ['new', 'like_new', 'good', 'fair'], description: '成色' },
      min_price: { type: 'number', minimum: 0, description: '最低价（元）' },
      max_price: { type: 'number', minimum: 0, description: '最高价（元）' },
      trade_locations: { type: 'array', items: { type: 'string' }, maxItems: 5, description: '交易地点' },
      sort: { type: 'string', enum: ['relevance', 'price_asc', 'price_desc', 'newest'], description: '排序' },
      limit: { type: 'integer', minimum: 1, maximum: 10, description: '返回数量，默认5' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 12000,

  validateArgs(raw: unknown): { ok: true; value: SearchItemsArgs } | { ok: false; error: string } {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'args must be object' };
    const a = raw as Record<string, unknown>;
    if (typeof a['query'] !== 'string' || a['query'].trim().length === 0) return { ok: false, error: 'query required' };
    const limit = typeof a['limit'] === 'number' ? a['limit'] : 5;
    if (a['min_price'] !== undefined && a['max_price'] !== undefined && (a['min_price'] as number) > (a['max_price'] as number)) return { ok: false, error: 'min_price > max_price' };
    return {
      ok: true,
      value: {
        query: (a['query'] as string).slice(0, 100),
        category: typeof a['category'] === 'string' ? a['category'] : undefined,
        condition: typeof a['condition'] === 'string' ? a['condition'] : undefined,
        min_price: typeof a['min_price'] === 'number' ? a['min_price'] : undefined,
        max_price: typeof a['max_price'] === 'number' ? a['max_price'] : undefined,
        trade_locations: Array.isArray(a['trade_locations']) ? (a['trade_locations'] as string[]).slice(0, 5) : undefined,
        sort: typeof a['sort'] === 'string' ? a['sort'] : undefined,
        limit: Math.min(Math.max(1, limit), 10),
      },
    };
  },

  async execute(args, _ctx): Promise<ToolResult<SearchItemsResult>> {
    const plan: SearchPlan = {
      queryText: args.query,
      category: null,
      condition: mapCondition(args.condition),
      minPriceCents: args.min_price !== undefined ? Math.round(args.min_price * 100) : null,
      maxPriceCents: args.max_price !== undefined ? Math.round(args.max_price * 100) : null,
      tradeLocations: (args.trade_locations as SearchPlan['tradeLocations']) ?? [],
      sort: (args.sort as SearchPlan['sort']) ?? 'relevance',
      excludedItemIds: [],
      source: 'new',
    };

    try {
      const retrieval = await retrieveItems(plan);
      const limit = args.limit ?? 5;
      const items = retrieval.items.slice(0, limit);

      const itemIds = items.map((i) => i.itemId);
      const dbItems = await prisma.item.findMany({
        where: { id: { in: itemIds } },
        select: {
          id: true, name: true, category: true, condition: true,
          price: true, tradeLocations: true, description: true, imageIds: true,
        },
      });
      const dbMap = new Map(dbItems.map((d) => [d.id, d]));
      const coverMap = await getImageUrlMap(dbItems.flatMap((d) => d.imageIds.slice(0, 1)));

      const resultItems: SearchItemData[] = items.map((it) => {
        const db = dbMap.get(it.itemId);
        return {
          item_id: it.itemId,
          name: it.name,
          price: (it.priceCents / 100).toFixed(2),
          condition: db?.condition ?? '',
          category: db?.category ?? '',
          trade_locations: db?.tradeLocations ?? [],
          description: (db?.description ?? '').slice(0, 200),
          cover_image: getCover(db?.imageIds, coverMap),
        };
      });

      return {
        ok: true,
        data: { items: resultItems, total: resultItems.length, semantic_search_used: retrieval.semanticOk },
        meta: { semantic_search_used: retrieval.semanticOk },
      };
    } catch {
      return { ok: false, error: 'search_failed', message: '搜索失败，请稍后重试。尝试缩小范围或换一个关键词。', retryable: false };
    }
  },

  buildUiArtifacts(result): UiArtifact[] {
    if (!result.ok) return [];
    return result.data.items.map((it) => ({
      type: 'item_card',
      itemId: it.item_id,
      name: it.name,
      price: it.price,
      coverImage: it.cover_image,
    }));
  },
};

function mapCondition(c?: string): SearchPlan['condition'] {
  const m: Record<string, string> = { new: 'brand_new', like_new: 'like_new', good: 'lightly_used', fair: 'visibly_used' };
  return (m[c ?? ''] as SearchPlan['condition']) ?? null;
}

function getCover(imageIds: number[] | undefined, map: Map<number, string>): string | null {
  if (!imageIds || imageIds.length === 0) return null;
  return map.get(imageIds[0]!) ?? null;
}
