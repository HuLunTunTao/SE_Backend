// search_items 工具 —— 封装混合检索
// 中文参数 → 内部 SearchPlan，模型不需要了解英文枚举。
import type { ToolDefinition, UiArtifact, ToolResult } from './types';
import { retrieveItems } from '../item-retrieval.service';
import type {
  SearchPlan,
  ItemCondition,
  ItemTradeLocation,
  SearchSort,
} from '../query-intent.service';
import { getImageUrlMap } from '../../../user/services/image.service';

// ─── 中文参数类型 ────────────────────────────────────────────────────────

interface SearchItemsChineseArgs {
  想找什么: string;
  分类?: string;
  成色?: string;
  交易地点?: string[];
  最低价?: number;
  最高价?: number;
  排序?: string;
  数量?: number;
  排除商品ID?: number[];
}

// ─── 内部参数（规范化后）─────────────────────────────────────────────────

interface NormalizedArgs {
  queryText: string;
  category: string | null;
  condition: ItemCondition | null;
  conditionLabel: string | null;
  tradeLocations: ItemTradeLocation[];
  tradeLocationLabels: string[];
  minPriceCents: number | null;
  maxPriceCents: number | null;
  sort: SearchSort;
  limit: number;
  excludedItemIds: number[];
  warnings: string[];
}

// ─── 输出类型 ────────────────────────────────────────────────────────────

interface SearchItemData {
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

interface NormalizedQuery {
  query_text: string;
  category: string | null;
  condition: string | null;
  condition_label: string | null;
  min_price: number | null;
  max_price: number | null;
  trade_locations: string[];
  trade_location_labels: string[];
  sort: string;
}

interface SearchItemsResult {
  items: SearchItemData[];
  total: number;
  normalized_query: NormalizedQuery;
  warnings: string[];
  semantic_search_used: boolean;
}

// ─── 标签映射表 ──────────────────────────────────────────────────────────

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

const SORT_LABELS: Record<string, string> = {
  relevance: '相关优先',
  newest: '最新发布',
  price_asc: '价格从低到高',
  price_desc: '价格从高到低',
};

// ─── 中文成色 → 后端枚举 ────────────────────────────────────────────────

const CONDITION_CN_MAP: { pattern: RegExp | string; value: ItemCondition }[] = [
  { pattern: /几乎全新|九九新|九五新|九成新|很新|成色很好|成色不错|近乎全新/, value: 'like_new' },
  { pattern: /未拆封|没用过|未使用|原装未拆/, value: 'brand_new' },
  { pattern: /全新|新的/, value: 'brand_new' },
  { pattern: /轻微使用|用过几次|轻微磨损|正常使用痕迹|轻度使用|轻度磨损/, value: 'lightly_used' },
  { pattern: /明显使用|比较旧|磨损明显|旧一点|七成新|六成新|五成新|很旧/, value: 'visibly_used' },
  { pattern: /瑕疵|有瑕疵|坏的|不能正常用|功能损坏|报废|坏掉/, value: 'defective' },
];

export function normalizeCondition(raw?: string): {
  condition: ItemCondition | null;
  conditionLabel: string | null;
  warning?: string;
} {
  if (!raw || raw.trim().length === 0) return { condition: null, conditionLabel: null };

  const trimmed = raw.trim();

  // 反向查中文标签表
  for (const [en, cn] of Object.entries(CONDITION_EN_TO_LABEL)) {
    if (trimmed === cn || trimmed === en) {
      return { condition: en as ItemCondition, conditionLabel: cn };
    }
  }

  // 正则匹配（长词优先）
  for (const entry of CONDITION_CN_MAP) {
    if (typeof entry.pattern === 'string') {
      if (trimmed === entry.pattern) {
        return {
          condition: entry.value,
          conditionLabel: CONDITION_EN_TO_LABEL[entry.value] ?? trimmed,
        };
      }
    } else {
      if (entry.pattern.test(trimmed)) {
        return {
          condition: entry.value,
          conditionLabel: CONDITION_EN_TO_LABEL[entry.value] ?? trimmed,
        };
      }
    }
  }

  return {
    condition: null,
    conditionLabel: null,
    warning: `无法识别成色"${trimmed}"，将不限制成色`,
  };
}

// ─── 中文交易地点 → 后端枚举 ────────────────────────────────────────────

const LOCATION_CN_EXPAND: { patterns: RegExp[]; value: ItemTradeLocation }[] = [
  { patterns: [/东校区/, /东区/, /^东$/], value: 'east_campus' },
  { patterns: [/西校区/, /西区/, /^西$/], value: 'west_campus' },
  { patterns: [/线上/, /在线/, /网盘/, /远程/, /网络/], value: 'online' },
  { patterns: [/培黎/, /peili/i], value: 'peili' },
  { patterns: [/烟台/], value: 'yantai' },
  { patterns: [/三亚/], value: 'sanya' },
  { patterns: [/其他/], value: 'other' },
];

const UNLIMITED_PATTERNS = [/不限地点/, /哪里都行/, /都可以/, /无所谓/, /不限/, /任意/];

function isUnlimited(raw: string): boolean {
  return UNLIMITED_PATTERNS.some((p) => p.test(raw));
}

export function normalizeLocations(raw?: string[]): {
  locations: ItemTradeLocation[];
  labels: string[];
  warnings: string[];
} {
  if (!raw || raw.length === 0) return { locations: [], labels: [], warnings: [] };

  const locations: ItemTradeLocation[] = [];
  const labels: string[] = [];
  const warnings: string[] = [];

  for (const item of raw) {
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;

    // “不限”类词 → 不限制地点
    if (isUnlimited(trimmed)) {
      return { locations: [], labels: [], warnings: [] };
    }

    // 先查反向 label 表
    const labelEntry = Object.entries(LOCATION_EN_TO_LABEL).find(
      ([en, cn]) => trimmed === cn || trimmed === en,
    );
    if (labelEntry) {
      const en = labelEntry[0] as ItemTradeLocation;
      if (!locations.includes(en)) {
        locations.push(en);
        labels.push(labelEntry[1]);
      }
      continue;
    }

    // 正则匹配
    let matched = false;
    for (const entry of LOCATION_CN_EXPAND) {
      if (entry.patterns.some((p) => p.test(trimmed))) {
        if (!locations.includes(entry.value)) {
          locations.push(entry.value);
          labels.push(LOCATION_EN_TO_LABEL[entry.value] ?? trimmed);
        }
        matched = true;
        break;
      }
    }

    if (!matched) {
      warnings.push(`无法识别交易地点"${trimmed}"，已忽略`);
    }
  }

  return { locations, labels, warnings };
}

// ─── 中文排序 → 后端枚举 ────────────────────────────────────────────────

const SORT_CN_MAP: { patterns: RegExp[]; value: SearchSort }[] = [
  { patterns: [/相关优先/, /最相关/, /默认/], value: 'relevance' },
  { patterns: [/最新/, /最新发布/, /刚发布/, /最近发布/, /最近/], value: 'newest' },
  { patterns: [/便宜优先/, /价格从低到高/, /低价优先/, /便宜/, /价格低/], value: 'price_asc' },
  { patterns: [/贵的优先/, /价格从高到低/, /高价优先/, /贵的/, /价格高/], value: 'price_desc' },
];

export function normalizeSort(raw?: string): { sort: SearchSort; label: string } {
  if (!raw || raw.trim().length === 0) return { sort: 'relevance', label: '相关优先' };

  const trimmed = raw.trim();

  // 反向查 label
  for (const [en, cn] of Object.entries(SORT_LABELS)) {
    if (trimmed === cn || trimmed === en) {
      return { sort: en as SearchSort, label: cn };
    }
  }

  for (const entry of SORT_CN_MAP) {
    if (entry.patterns.some((p) => p.test(trimmed))) {
      return { sort: entry.value, label: SORT_LABELS[entry.value] ?? trimmed };
    }
  }

  return { sort: 'relevance', label: '相关优先' };
}

// ─── 中文分类 → 标准化分类名 ────────────────────────────────────────────

const CATEGORY_ALIASES: { patterns: RegExp[]; target: string }[] = [
  { patterns: [/教材/, /书/, /课本/, /资料/, /教辅/], target: '教材' },
  { patterns: [/数码/, /电子产品/, /电子/], target: '数码' },
  { patterns: [/宿舍/, /日用/, /生活用品/, /日用品/], target: '日用' },
  { patterns: [/办公/, /文具/], target: '办公' },
  { patterns: [/运动/, /户外/], target: '运动' },
];

export function normalizeCategory(raw?: string): {
  category: string | null;
  warning?: string;
} {
  if (!raw || raw.trim().length === 0) return { category: null };

  const trimmed = raw.trim();

  for (const entry of CATEGORY_ALIASES) {
    if (entry.patterns.some((p) => p.test(trimmed))) {
      return { category: entry.target };
    }
  }

  return { category: null, warning: `无法识别分类"${trimmed}"，将不限制分类` };
}

// ─── 泛词识别 ────────────────────────────────────────────────────────────
//
// 用户意图为"探索/推荐"时，AI 容易把 想找什么 填成"商品/东西/物品"等占位词。
// 这种关键词进入混合检索后会让关键词分支几乎无命中、语义分支区分度趋零，
// 最终退化为按 sort 排序的前 N 条 —— 与"推荐"语义完全脱节。
// 工具签名层直接拒绝这类请求，把 LLM 推向反问澄清或调 recommend_for_me。

const VAGUE_QUERY_TERMS: ReadonlySet<string> = new Set([
  '商品',
  '物品',
  '东西',
  '玩意',
  '玩意儿',
  '好东西',
  '好货',
  '随便',
  '随便看看',
  '看看',
  '逛逛',
  '推荐',
  '推荐一下',
  '任意',
  '任意商品',
  '所有',
  '所有商品',
  '都可以',
  '都行',
  '啥',
  '啥都行',
  '啥的',
  '什么',
  '什么的',
  '什么都行',
  '便宜的',
  '便宜货',
  '贵的',
]);

export const VAGUE_QUERY_ERROR =
  '“想找什么”过于宽泛或缺少具体物品。请向用户反问类别（教材 / 数码 / 宿舍用品 / 运动户外 / 其他），或在用户没有具体目标时改用 recommend_for_me 工具进行个性化推荐。';

/**
 * 判断 query 是否为占位/泛词。仅对去除标点/空白后的整词做精确匹配，
 * 不影响"热水壶""办公用品""iPhone 13"等正常物品名（即使包含"用品"等子串也安全）。
 */
export function isVagueQuery(raw: string): boolean {
  // 去掉中英文标点和空白后再判断
  const stripped = raw
    .trim()
    .replace(/[\s，。？！?!,.~～、…]+/g, '')
    .toLowerCase();
  if (stripped.length === 0) return true;
  return VAGUE_QUERY_TERMS.has(stripped);
}

// ─── 主规范化函数 ────────────────────────────────────────────────────────

export function normalizeArgs(
  raw: SearchItemsChineseArgs,
): { ok: true; value: NormalizedArgs } | { ok: false; error: string } {
  const warnings: string[] = [];

  const queryText = (raw['想找什么'] ?? '').trim();
  if (queryText.length === 0) return { ok: false, error: '想找什么 不能为空' };
  if (isVagueQuery(queryText)) return { ok: false, error: VAGUE_QUERY_ERROR };

  // 数量
  let limit = raw['数量'] ?? 5;
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 1) limit = 5;
  if (limit > 20) limit = 20;

  // 价格验证
  const minPrice = raw['最低价'];
  const maxPrice = raw['最高价'];
  if (
    minPrice !== undefined &&
    maxPrice !== undefined &&
    typeof minPrice === 'number' &&
    typeof maxPrice === 'number' &&
    Number.isFinite(minPrice) &&
    Number.isFinite(maxPrice) &&
    minPrice > maxPrice
  ) {
    return { ok: false, error: '最低价不能大于最高价' };
  }

  const minPriceCents =
    minPrice !== undefined &&
    typeof minPrice === 'number' &&
    Number.isFinite(minPrice) &&
    minPrice > 0
      ? Math.round(minPrice * 100)
      : null;
  const maxPriceCents =
    maxPrice !== undefined &&
    typeof maxPrice === 'number' &&
    Number.isFinite(maxPrice) &&
    maxPrice > 0
      ? Math.round(maxPrice * 100)
      : null;

  // 成色
  const condResult = normalizeCondition(raw['成色']);
  if (condResult.warning) warnings.push(condResult.warning);

  // 地点
  const locResult = normalizeLocations(raw['交易地点']);
  warnings.push(...locResult.warnings);

  // 排序
  const sortResult = normalizeSort(raw['排序']);

  // 分类
  const catResult = normalizeCategory(raw['分类']);
  if (catResult.warning) warnings.push(catResult.warning);

  // 排除ID
  const excludedItemIds = Array.isArray(raw['排除商品ID'])
    ? raw['排除商品ID']
        .filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)
        .slice(0, 50)
    : [];

  return {
    ok: true,
    value: {
      queryText,
      category: catResult.category,
      condition: condResult.condition,
      conditionLabel: condResult.conditionLabel,
      tradeLocations: locResult.locations,
      tradeLocationLabels: locResult.labels,
      minPriceCents,
      maxPriceCents,
      sort: sortResult.sort,
      limit,
      excludedItemIds,
      warnings,
    },
  };
}

// ─── 工具定义 ────────────────────────────────────────────────────────────

export const searchItemsTool: ToolDefinition<SearchItemsChineseArgs, SearchItemsResult> = {
  name: 'search_items',
  description:
    '在校园二手平台搜索在售商品。根据用户想找的物品关键词、成色要求、交易地点、价格范围等条件，返回匹配的商品列表。',
  parameters: {
    type: 'object',
    properties: {
      想找什么: {
        type: 'string',
        minLength: 1,
        maxLength: 120,
        description:
          '用户想找的核心商品名称或需求，使用中文，例如：水杯、台灯、高数教材、iPhone 13。不要把价格、地点、成色写进这里。',
      },
      分类: {
        type: 'string',
        maxLength: 50,
        description:
          '用户提到的商品分类中文原话，例如：教材、数码、宿舍用品、办公用品、运动户外。没有明确分类就不填。',
      },
      成色: {
        type: 'string',
        maxLength: 30,
        description:
          '用户要求的商品成色中文原话或近义词，例如：全新、未拆封、几乎全新、九五新、轻微使用、明显使用、有瑕疵、坏的。',
      },
      交易地点: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 6,
        description:
          '用户要求的交易地点中文词数组，例如：["东校区"]、["东区", "西区"]、["线上"]。没有明确地点就不填。',
      },
      最低价: {
        type: 'number',
        minimum: 0,
        description: '最低价格，单位为元。',
      },
      最高价: {
        type: 'number',
        minimum: 0,
        description: '最高价格，单位为元。',
      },
      排序: {
        type: 'string',
        maxLength: 30,
        description:
          '排序方式中文原话，例如：相关优先、最新发布、价格从低到高、价格从高到低、便宜优先、贵的优先。默认相关优先。',
      },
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
        description: '不想重复返回的商品 ID，用于换一批或更多结果。',
      },
    },
    required: ['想找什么'],
    additionalProperties: false,
  },
  risk: 'read_only',
  timeoutMs: 12000,

  validateArgs(
    raw: unknown,
  ): { ok: true; value: SearchItemsChineseArgs } | { ok: false; error: string } {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: '参数必须是对象' };
    const a = raw as Record<string, unknown>;

    const query = a['想找什么'];
    if (typeof query !== 'string' || query.trim().length === 0) {
      return { ok: false, error: '想找什么 不能为空' };
    }
    if (isVagueQuery(query)) {
      return { ok: false, error: VAGUE_QUERY_ERROR };
    }

    const limit = typeof a['数量'] === 'number' ? Math.floor(a['数量']) : 5;

    const value: SearchItemsChineseArgs = {
      想找什么: query.trim().slice(0, 120),
      数量: Math.min(Math.max(1, limit), 20),
    };
    if (typeof a['分类'] === 'string') value['分类'] = a['分类'];
    if (typeof a['成色'] === 'string') value['成色'] = a['成色'];
    if (Array.isArray(a['交易地点'])) {
      value['交易地点'] = (a['交易地点'] as string[])
        .filter((s) => typeof s === 'string')
        .slice(0, 6);
    }
    if (typeof a['最低价'] === 'number') value['最低价'] = a['最低价'];
    if (typeof a['最高价'] === 'number') value['最高价'] = a['最高价'];
    if (typeof a['排序'] === 'string') value['排序'] = a['排序'];
    if (Array.isArray(a['排除商品ID'])) {
      value['排除商品ID'] = (a['排除商品ID'] as number[])
        .filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)
        .slice(0, 50);
    }

    return { ok: true, value };
  },

  async execute(args, _ctx): Promise<ToolResult<SearchItemsResult>> {
    // 规范化中文参数
    const normalized = normalizeArgs(args);
    if (!normalized.ok) {
      return { ok: false, error: 'invalid_args', message: normalized.error, retryable: false };
    }
    const n = normalized.value;

    const plan: SearchPlan = {
      queryText: n.queryText,
      category: n.category,
      condition: n.condition,
      minPriceCents: n.minPriceCents,
      maxPriceCents: n.maxPriceCents,
      tradeLocations: n.tradeLocations,
      sort: n.sort,
      excludedItemIds: n.excludedItemIds,
      source: 'new',
    };

    try {
      const retrieval = await retrieveItems(plan);
      const items = retrieval.items.slice(0, n.limit);

      const allImageIds = items.flatMap((it) => it.detail?.imageIds?.slice(0, 1) ?? []);
      const coverMap = await getImageUrlMap(allImageIds);

      const resultItems: SearchItemData[] = items.map((it) => {
        const d = it.detail;
        const condEn = d?.condition ?? '';
        const locsEn = d?.tradeLocations ?? [];
        return {
          item_id: it.itemId,
          name: it.name,
          price: (it.priceCents / 100).toFixed(2),
          condition: condEn,
          condition_label: CONDITION_EN_TO_LABEL[condEn] ?? condEn,
          category: d?.category ?? '',
          trade_locations: locsEn,
          trade_location_labels: locsEn.map((l: string) => LOCATION_EN_TO_LABEL[l] ?? l),
          description: (d?.description ?? '').slice(0, 200),
          cover_image: getCover(d?.imageIds, coverMap),
        };
      });

      const normalizedQuery: NormalizedQuery = {
        query_text: n.queryText,
        category: n.category,
        condition: n.condition,
        condition_label: n.conditionLabel,
        min_price: n.minPriceCents !== null ? n.minPriceCents / 100 : null,
        max_price: n.maxPriceCents !== null ? n.maxPriceCents / 100 : null,
        trade_locations: n.tradeLocations,
        trade_location_labels: n.tradeLocationLabels,
        sort: SORT_LABELS[n.sort] ?? n.sort,
      };

      return {
        ok: true,
        data: {
          items: resultItems,
          total: resultItems.length,
          normalized_query: normalizedQuery,
          warnings: n.warnings,
          semantic_search_used: retrieval.semanticOk,
        },
        meta: { semantic_search_used: retrieval.semanticOk },
      };
    } catch {
      return {
        ok: false,
        error: 'search_failed',
        message: '搜索失败，请稍后重试。尝试缩小范围或换一个关键词。',
        retryable: false,
      };
    }
  },

  buildUiArtifacts(_result): UiArtifact[] {
    return []; // 卡片展示统一由 display_items 工具负责
  },
};

function getCover(imageIds: number[] | undefined, map: Map<number, string>): string | null {
  if (!imageIds || imageIds.length === 0) return null;
  return map.get(imageIds[0]!) ?? null;
}
