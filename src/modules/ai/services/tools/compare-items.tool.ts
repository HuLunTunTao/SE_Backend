// compare_items 工具 —— 确定性比较 2-5 个商品
import type { ToolDefinition, UiArtifact, ToolResult } from './types';
import { prisma } from '../../../../database/db-client';
import { getImageUrlMap } from '../../../user/services/image.service';

interface CompareArgs {
  item_ids: number[];
  dimensions: string[];
}
interface CompareItem {
  item_id: number;
  name: string;
  price_cents: number;
  price: string;
  condition: string;
  location: string;
  category: string;
  description: string;
  cover_image: string | null;
}
interface CompareResult {
  items: CompareItem[];
  lowest_price_item_id: number;
  highest_price_item_id: number;
  dimension_summary: Record<string, string>;
}

export const compareItemsTool: ToolDefinition<CompareArgs, CompareResult> = {
  name: 'compare_items',
  description: '对 2-5 个商品进行确定性比较。',
  parameters: {
    type: 'object',
    properties: {
      item_ids: {
        type: 'array',
        items: { type: 'integer', minimum: 1 },
        minItems: 2,
        maxItems: 5,
        uniqueItems: true,
      },
      dimensions: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['price', 'condition', 'location', 'category', 'description'],
        },
        minItems: 1,
        maxItems: 5,
        uniqueItems: true,
      },
    },
    required: ['item_ids', 'dimensions'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 8000,
  validateArgs(raw) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'args must be object' };
    const a = raw as Record<string, unknown>;
    const ids = a['item_ids'];
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 5)
      return { ok: false, error: 'item_ids must be 2-5 integers' };
    const dims = a['dimensions'];
    if (!Array.isArray(dims) || dims.length < 1) return { ok: false, error: 'dimensions required' };
    const uniqueIds = new Set(ids.map(Number));
    if (uniqueIds.size !== ids.length) return { ok: false, error: 'duplicate item_ids' };
    return { ok: true, value: { item_ids: ids.map(Number), dimensions: dims as string[] } };
  },
  async execute(args, _ctx): Promise<ToolResult<CompareResult>> {
    const items = await prisma.item.findMany({
      where: { id: { in: args.item_ids }, status: 'on_sale' },
      select: {
        id: true,
        name: true,
        price: true,
        condition: true,
        tradeLocations: true,
        category: true,
        description: true,
        imageIds: true,
      },
    });
    if (items.length < 2)
      return {
        ok: false,
        error: 'COMPARE_NEEDS_MORE_ITEMS',
        message: '可供比较的在售商品不足。',
        retryable: false,
      };

    const coverMap = await getImageUrlMap(items.flatMap((i) => i.imageIds.slice(0, 1)));
    const result: CompareItem[] = items.map((i) => ({
      item_id: i.id,
      name: i.name,
      price_cents: i.price,
      price: (i.price / 100).toFixed(2),
      condition: i.condition,
      location: i.tradeLocations.join('、'),
      category: i.category,
      description: (i.description ?? '').slice(0, 150),
      cover_image: i.imageIds[0] !== undefined ? (coverMap.get(i.imageIds[0]) ?? null) : null,
    }));

    const sorted = [...result].sort((a, b) => a.price_cents - b.price_cents);
    return {
      ok: true,
      data: {
        items: result,
        lowest_price_item_id: sorted[0]!.item_id,
        highest_price_item_id: sorted[sorted.length - 1]!.item_id,
        dimension_summary: {},
      },
      meta: {},
    };
  },
  buildUiArtifacts(_result): UiArtifact[] {
    return []; // 卡片展示统一由 display_items 工具负责
  },
};
