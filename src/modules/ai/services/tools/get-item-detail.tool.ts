// get_item_detail 工具
import type { ToolDefinition, UiArtifact, ToolResult } from './types';
import { prisma } from '../../../../database/db-client';
import { getImageUrlMap } from '../../../user/services/image.service';

interface DetailArgs {
  item_id: number;
}
interface DetailResult {
  item_id: number;
  name: string;
  price: string;
  condition: string;
  category: string;
  trade_locations: string[];
  description: string;
  cover_image: string | null;
  status: string;
}

export const getItemDetailTool: ToolDefinition<DetailArgs, DetailResult> = {
  name: 'get_item_detail',
  description: '读取商品公开详情。',
  parameters: {
    type: 'object',
    properties: { item_id: { type: 'integer', minimum: 1 } },
    required: ['item_id'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 5000,
  validateArgs(raw) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'args must be object' };
    const a = raw as Record<string, unknown>;
    const rawId = a['item_id'];
    const id =
      typeof rawId === 'number'
        ? rawId
        : parseInt(typeof rawId === 'string' ? rawId : '', 10);
    if (!Number.isInteger(id) || id < 1) return { ok: false, error: 'invalid item_id' };
    return { ok: true, value: { item_id: id } };
  },
  async execute(args, _ctx): Promise<ToolResult<DetailResult>> {
    const item = await prisma.item.findUnique({
      where: { id: args.item_id },
      select: {
        id: true,
        name: true,
        category: true,
        condition: true,
        price: true,
        tradeLocations: true,
        description: true,
        imageIds: true,
        status: true,
      },
    });
    if (item?.status !== 'on_sale') {
      return {
        ok: false,
        error: 'ITEM_NOT_AVAILABLE',
        message: '商品不存在或已下架。',
        retryable: false,
      };
    }
    const coverMap = await getImageUrlMap(item.imageIds.slice(0, 1));
    return {
      ok: true,
      data: {
        item_id: item.id,
        name: item.name,
        price: (item.price / 100).toFixed(2),
        condition: item.condition,
        category: item.category,
        trade_locations: item.tradeLocations,
        description: (item.description ?? '').slice(0, 200),
        cover_image:
          item.imageIds[0] !== undefined ? (coverMap.get(item.imageIds[0]) ?? null) : null,
        status: item.status,
      },
      meta: {},
    };
  },
  buildUiArtifacts(_result): UiArtifact[] {
    return []; // 卡片展示统一由 display_items 工具负责
  },
};
