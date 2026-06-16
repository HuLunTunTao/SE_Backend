// display_items 工具 —— 展示商品卡片给用户
//
// Agent 先通过 search_items/get_item_detail/compare_items 查找商品，
// 再调用本工具将挑选后的商品以卡片形式展示。
// 本工具是唯一产生 item_card UI artifact 的工具。
import type { ToolDefinition, UiArtifact, ToolResult } from './types';
import { prisma } from '../../../../database/db-client';
import { getImageUrlMap } from '../../../user/services/image.service';
import { logger } from '../../../../utils/logger';

interface DisplayItemsArgs {
  item_ids: number[];
}

interface DisplayItemData {
  item_id: number;
  name: string;
  price: string;
  cover_image: string | null;
}

interface DisplayItemsResult {
  items: DisplayItemData[];
}

export const displayItemsTool: ToolDefinition<DisplayItemsArgs, DisplayItemsResult> = {
  name: 'display_items',
  description:
    '将挑选后的商品以可视卡片展示给用户。必须先通过 search_items 或 get_item_detail 获取商品信息，再调用本工具展示。item_ids 填入要展示的商品 ID 列表，建议 1-5 个。',
  parameters: {
    type: 'object',
    properties: {
      item_ids: {
        type: 'array',
        items: { type: 'integer' },
        minItems: 1,
        maxItems: 5,
        description: '要展示的商品 ID 列表，建议 1-5 个最相关的商品',
      },
    },
    required: ['item_ids'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 5000,

  validateArgs(raw: unknown): { ok: true; value: DisplayItemsArgs } | { ok: false; error: string } {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'args must be object' };
    const a = raw as Record<string, unknown>;
    if (!Array.isArray(a['item_ids']) || a['item_ids'].length === 0) {
      return { ok: false, error: 'item_ids required (non-empty array)' };
    }
    const ids = (a['item_ids'] as unknown[]).filter(
      (v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0,
    );
    if (ids.length === 0)
      return { ok: false, error: 'item_ids must contain valid positive integers' };
    return {
      ok: true,
      value: { item_ids: ids.slice(0, 5) },
    };
  },

  async execute(args, _ctx): Promise<ToolResult<DisplayItemsResult>> {
    try {
      const dbItems = await prisma.item.findMany({
        where: { id: { in: args.item_ids }, status: 'on_sale' },
        select: {
          id: true,
          name: true,
          price: true,
          imageIds: true,
        },
      });

      const dbMap = new Map(dbItems.map((d) => [d.id, d]));
      const coverMap = await getImageUrlMap(dbItems.flatMap((d) => d.imageIds.slice(0, 1)));

      // 保持传入顺序
      const resultItems: DisplayItemData[] = args.item_ids
        .map((id) => {
          const db = dbMap.get(id);
          if (!db) return null;
          return {
            item_id: db.id,
            name: db.name,
            price: (db.price / 100).toFixed(2),
            cover_image: db.imageIds.length > 0 ? (coverMap.get(db.imageIds[0]!) ?? null) : null,
          };
        })
        .filter((it): it is DisplayItemData => it !== null);

      return {
        ok: true,
        data: { items: resultItems },
        meta: { displayed_count: resultItems.length },
      };
    } catch (err) {
      logger.warn({ err }, 'displayItemsTool failed');
      return {
        ok: false,
        error: 'display_failed',
        message: '商品展示失败，请稍后重试。',
        retryable: false,
      };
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
