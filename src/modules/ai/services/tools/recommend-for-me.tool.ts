// recommend_for_me 工具 —— 基于 UserInterestEmbedding 的个性化推荐
//
// 与 search_items 的区别：
// - 不需要用户提供关键词；直接以"该用户的历史兴趣向量"为查询向量
// - 用 ItemPreferenceEmbedding（含成色/地点/价格带的偏好向量），不是 ItemTextEmbedding
// - 用户没有收藏/购买记录时，工具返回 cold_start 错误，由 AI 反问类别引导

import type { ToolDefinition, UiArtifact, ToolResult } from './types';
import { prisma } from '../../../../database/db-client';
import { logger } from '../../../../utils/logger';
import { getImageUrlMap } from '../../../user/services/image.service';

// ─── 中文参数 ────────────────────────────────────────────────────────────

interface RecommendForMeChineseArgs {
  数量?: number;
  排除商品ID?: number[];
}

// ─── 输出 ────────────────────────────────────────────────────────────────

interface RecommendItemData {
  item_id: number;
  name: string;
  price: string;
  condition: string;
  condition_label: string;
  category: string;
  trade_locations: string[];
  trade_location_labels: string[];
  description: string;
  cover_image: string | null;
}

interface SignalSummary {
  favorite_count: number;
  purchase_count: number;
}

interface RecommendResult {
  items: RecommendItemData[];
  total: number;
  signal_summary: SignalSummary | null;
}

// ─── 标签映射（与 search-items 工具保持一致）────────────────────────────

const CONDITION_EN_TO_LABEL: Record<string, string> = {
  brand_new: '全新',
  like_new: '几乎全新',
  lightly_used: '轻微使用',
  visibly_used: '明显使用',
  defective: '有瑕疵',
};

const LOCATION_EN_TO_LABEL: Record<string, string> = {
  east_campus: '东校区',
  west_campus: '西校区',
  online: '线上',
  peili: '培黎校区',
  yantai: '烟台校区',
  sanya: '三亚校区',
  other: '其他',
};

// ─── 内部辅助 ────────────────────────────────────────────────────────────

interface RecommendRow {
  itemId: number;
  name: string;
  priceCents: number;
  condition: string;
  tradeLocations: string[];
  imageIds: number[];
  description: string | null;
  category: string;
  cosineDistance: number;
}

interface UserInterestRow {
  // pgvector 列经 ::text 读出，形如 "[0.1,0.2,...]"，可直接 ::vector 转回
  embedding: string;
  signalSummary: { favorite_count?: number; purchase_count?: number } | null;
}

// ─── 工具定义 ────────────────────────────────────────────────────────────

export const recommendForMeTool: ToolDefinition<RecommendForMeChineseArgs, RecommendResult> = {
  name: 'recommend_for_me',
  description:
    '基于当前用户的收藏与购买历史向量化推荐在售商品。当用户没指定具体物品（"给我推荐""逛逛""看看你们卖啥"）时调用；不要求用户提供关键词。',
  parameters: {
    type: 'object',
    properties: {
      数量: {
        type: 'integer',
        minimum: 1,
        maximum: 20,
        description: '最多返回多少个商品，默认 5，上限 20。',
      },
      排除商品ID: {
        type: 'array',
        items: { type: 'integer' },
        maxItems: 50,
        description: '不想重复返回的商品 ID，用于"换一批"。',
      },
    },
    required: [],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 12000,

  validateArgs(
    raw: unknown,
  ): { ok: true; value: RecommendForMeChineseArgs } | { ok: false; error: string } {
    if (raw === null || raw === undefined) return { ok: true, value: {} };
    if (typeof raw !== 'object') return { ok: false, error: '参数必须是对象' };
    const a = raw as Record<string, unknown>;

    const value: RecommendForMeChineseArgs = {};

    if (typeof a['数量'] === 'number' && Number.isFinite(a['数量'])) {
      const limit = Math.floor(a['数量']);
      value['数量'] = Math.min(Math.max(1, limit), 20);
    }

    if (Array.isArray(a['排除商品ID'])) {
      value['排除商品ID'] = (a['排除商品ID'] as unknown[])
        .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
        .slice(0, 50);
    }

    return { ok: true, value };
  },

  async execute(args, ctx): Promise<ToolResult<RecommendResult>> {
    const limit = args['数量'] ?? 5;
    const excluded = args['排除商品ID'] ?? [];
    const userId = ctx.userId;

    try {
      // 1. 一次性读取用户兴趣向量（embedding::text）+ signalSummary。
      //    无行 → cold_start。只读一次，避免两次读同一行的 TOCTOU 窗口。
      const interestRows = await prisma.$queryRawUnsafe<UserInterestRow[]>(
        `SELECT "embedding"::text AS "embedding", "signalSummary"
         FROM "UserInterestEmbedding" WHERE "userId" = $1 LIMIT 1`,
        userId,
      );

      if (interestRows.length === 0) {
        return {
          ok: false,
          error: 'cold_start',
          message:
            '该用户尚无收藏或购买记录，无法做个性化推荐。请反问用户具体类别（教材/数码/宿舍用品/运动户外/其他）。',
          retryable: false,
        };
      }

      const interestRow = interestRows[0]!;
      const vectorLiteral = interestRow.embedding; // 形如 "[0.1,0.2,...]"，可 ::vector

      const signalSummaryRaw = interestRow.signalSummary;
      const signalSummary: SignalSummary | null =
        signalSummaryRaw !== null && signalSummaryRaw !== undefined
          ? {
              favorite_count: signalSummaryRaw.favorite_count ?? 0,
              purchase_count: signalSummaryRaw.purchase_count ?? 0,
            }
          : null;

      // 2. 在 ItemPreferenceEmbedding 上做 cosine 最近邻。
      //    排除子句条件化拼接：excluded 为空时干脆不加，避免依赖"空数组绑成 '{}'"
      //    这种驱动行为假设（与 item-retrieval.service.ts 一致）。
      const params: unknown[] = [vectorLiteral, userId];
      let nextParam = 3;
      let excludedClause = '';
      if (excluded.length > 0) {
        excludedClause = `AND i."id" != ALL($${nextParam}::int[])`;
        params.push(excluded);
        nextParam += 1;
      }
      const limitParam = `$${nextParam}`;
      params.push(limit);

      const rows = await prisma.$queryRawUnsafe<RecommendRow[]>(
        `SELECT
           i."id" AS "itemId",
           i."name",
           i."price" AS "priceCents",
           i."condition"::text AS "condition",
           i."tradeLocations",
           i."imageIds",
           i."description",
           i."category",
           pe."embedding" <=> $1::vector AS "cosineDistance"
         FROM "ItemPreferenceEmbedding" pe
         JOIN "Item" i ON pe."itemId" = i."id"
         WHERE i."status" = 'on_sale'
           AND i."sellerId" != $2
           ${excludedClause}
         ORDER BY pe."embedding" <=> $1::vector ASC
         LIMIT ${limitParam}`,
        ...params,
      );

      // 3. 拼图片 URL（每个商品取 1 张封面）
      const allImageIds = rows.flatMap((r) => r.imageIds.slice(0, 1));
      const coverMap = await getImageUrlMap(allImageIds);

      const items: RecommendItemData[] = rows.map((r) => ({
        item_id: r.itemId,
        name: r.name,
        price: (r.priceCents / 100).toFixed(2),
        condition: r.condition,
        condition_label: CONDITION_EN_TO_LABEL[r.condition] ?? r.condition,
        category: r.category,
        trade_locations: r.tradeLocations,
        trade_location_labels: r.tradeLocations.map((l) => LOCATION_EN_TO_LABEL[l] ?? l),
        description: (r.description ?? '').slice(0, 200),
        cover_image: r.imageIds[0] !== undefined ? (coverMap.get(r.imageIds[0]) ?? null) : null,
      }));

      return {
        ok: true,
        data: {
          items,
          total: items.length,
          signal_summary: signalSummary,
        },
        meta: {
          signal_summary: signalSummary,
        },
      };
    } catch (err) {
      logger.warn({ err, userId }, 'recommend_for_me failed');
      return {
        ok: false,
        error: 'recommend_failed',
        message: '推荐失败，请稍后重试。',
        retryable: false,
      };
    }
  },

  buildUiArtifacts(_result): UiArtifact[] {
    return []; // 卡片展示统一由 display_items 工具负责
  },
};
