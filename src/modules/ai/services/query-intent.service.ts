// 查询意图识别 —— 规则路由，不调用 LLM
//
// spec 第 2.5.1 节固定意图优先级，第 8 节规则判定

export type AgentIntent =
  | 'general_chat'
  | 'item_search_new'
  | 'item_search_refine'
  | 'item_search_more'
  | 'item_reference_detail'
  | 'unsupported_action';

export type ItemCondition =
  | 'brand_new'
  | 'like_new'
  | 'lightly_used'
  | 'visibly_used'
  | 'defective';

export type ItemTradeLocation =
  | 'east_campus'
  | 'west_campus'
  | 'online'
  | 'peili'
  | 'yantai'
  | 'sanya'
  | 'other';

export type SearchSort = 'relevance' | 'newest' | 'price_asc' | 'price_desc';

export interface SearchPlan {
  queryText: string;
  category: string | null;
  condition: ItemCondition | null;
  minPriceCents: number | null;
  maxPriceCents: number | null;
  tradeLocations: ItemTradeLocation[];
  sort: SearchSort;
  excludedItemIds: number[];
  source: 'new' | 'refine' | 'more';
}

export interface GroundedItem {
  itemId: number;
  name: string;
  priceCents: number;
  detail?: {
    category: string;
    condition: string;
    description: string;
    tradeLocations: string[];
    imageIds: number[];
  };
}

export interface IntentContext {
  rawInput: string;
  previousSearchPlan: SearchPlan | null;
  previousGroundedItems: GroundedItem[];
}

export interface IntentResult {
  intent: AgentIntent;
  searchPlan: SearchPlan | null;
  referencedItemId: number | null;
}

// ─── 关键词 ──────────────────────────────────────────────────────────────

const UNSUPPORTED_KEYWORDS = [
  '下单',
  '购买',
  '付款',
  '支付',
  '帮我买',
  '我要买',
  '帮我下单',
  '联系卖家',
  '打电话',
  '发私信',
  '加微信',
  '修改商品',
  '改价格',
  '改描述',
  '下架',
  '删除商品',
  '投诉',
  '举报',
];

const SEARCH_MORE_KEYWORDS = [
  '还有吗',
  '换一批',
  '再来几个',
  '更多',
  '别的',
  '其他的',
  '另外的',
  '重新找',
];

const SEARCH_REFINE_PREFIXES = [
  '便宜',
  '贵',
  '低价',
  '高价',
  '东区',
  '西区',
  '线上',
  '烟台',
  '全新',
  '几乎全新',
  '轻微使用',
  '明显使用',
  '瑕疵',
  '不要',
  '只要',
  '只要东区',
  '只要西区',
  '只要线上',
];

const ITEM_REFERENCE_KEYWORDS = [
  '第一个',
  '第二个',
  '第三个',
  '第四个',
  '第五个',
  '上一个',
  '最后一个',
  '这个商品',
  '那个',
  '这款',
  '那款',
];

const LOCATION_MAP: Record<string, ItemTradeLocation> = {
  东区: 'east_campus',
  东校区: 'east_campus',
  西区: 'west_campus',
  西校区: 'west_campus',
  线上: 'online',
  网络: 'online',
  烟台: 'yantai',
  烟台校区: 'yantai',
};

const CONDITION_MAP: Record<string, ItemCondition> = {
  几乎全新: 'like_new',
  九五新: 'like_new',
  九九新: 'like_new',
  全新: 'brand_new',
  轻微使用: 'lightly_used',
  轻微: 'lightly_used',
  明显使用: 'visibly_used',
  明显: 'visibly_used',
  瑕疵: 'defective',
  有瑕疵: 'defective',
};

const SORT_KEYWORDS: Record<string, SearchSort> = {
  便宜: 'price_asc',
  低价: 'price_asc',
  最便宜: 'price_asc',
  贵: 'price_desc',
  高价: 'price_desc',
  最贵: 'price_desc',
  最新: 'newest',
  刚发布: 'newest',
  最近: 'newest',
};

// ─── 意图判定 ────────────────────────────────────────────────────────────

export function classifyIntent(ctx: IntentContext): IntentResult {
  const input = ctx.rawInput.trim();

  // 1. unsupported_action
  for (const kw of UNSUPPORTED_KEYWORDS) {
    if (input.includes(kw)) {
      return { intent: 'unsupported_action', searchPlan: null, referencedItemId: null };
    }
  }

  // 2. item_reference_detail
  if (ctx.previousGroundedItems.length > 0) {
    for (const kw of ITEM_REFERENCE_KEYWORDS) {
      if (input.includes(kw)) {
        const idx = resolveReferenceIndex(kw, ctx.previousGroundedItems.length);
        if (idx !== null) {
          const item = ctx.previousGroundedItems[idx];
          if (item !== undefined) {
            return {
              intent: 'item_reference_detail',
              searchPlan: null,
              referencedItemId: item.itemId,
            };
          }
        }
      }
    }
  }

  // 3. item_search_more
  if (ctx.previousSearchPlan !== null) {
    for (const kw of SEARCH_MORE_KEYWORDS) {
      if (input.includes(kw)) {
        const excluded = [
          ...ctx.previousSearchPlan.excludedItemIds,
          ...ctx.previousGroundedItems.map((g) => g.itemId),
        ].slice(-30);
        return {
          intent: 'item_search_more',
          searchPlan: {
            ...ctx.previousSearchPlan,
            excludedItemIds: excluded,
            source: 'more',
          },
          referencedItemId: null,
        };
      }
    }
  }

  // 4. item_search_refine
  if (ctx.previousSearchPlan !== null) {
    const hasRefine = SEARCH_REFINE_PREFIXES.some((kw) => input.includes(kw));
    if (hasRefine) {
      const merged = mergeRefine(ctx.previousSearchPlan, input, ctx.previousGroundedItems);
      return { intent: 'item_search_refine', searchPlan: merged, referencedItemId: null };
    }
  }

  // 5. item_search_new
  const newPlan = extractNewSearchPlan(input);
  if (newPlan !== null) {
    return { intent: 'item_search_new', searchPlan: newPlan, referencedItemId: null };
  }

  // 6. general_chat
  return { intent: 'general_chat', searchPlan: null, referencedItemId: null };
}

// ─── 序号解析 ────────────────────────────────────────────────────────────

function resolveReferenceIndex(keyword: string, totalItems: number): number | null {
  if (keyword === '上一个' || keyword === '最后一个') return totalItems - 1;
  const ordinals: Record<string, number> = {
    第一个: 0,
    第二个: 1,
    第三个: 2,
    第四个: 3,
    第五个: 4,
    这个商品: 0,
    那个: 0,
    这款: 0,
    那款: 0,
  };
  const idx = ordinals[keyword];
  if (idx !== undefined && idx < totalItems) return idx;
  return null;
}

// ─── 筛选提取（spec 第 8.2 节）───────────────────────────────────────────

function extractNewSearchPlan(input: string): SearchPlan | null {
  const queryText = extractQueryText(input);
  if (queryText.length === 0) return null;

  // 只有明确的搜索信号才触发商品搜索
  const hasSearchSignal = isSearchSignal(input);
  if (!hasSearchSignal) return null;

  return {
    queryText,
    category: extractCategory(input),
    condition: extractCondition(input),
    minPriceCents: extractMinPrice(input),
    maxPriceCents: extractMaxPrice(input),
    tradeLocations: extractLocations(input),
    sort: extractSort(input),
    excludedItemIds: [],
    source: 'new',
  };
}

function isSearchSignal(input: string): boolean {
  const signals = [
    '找',
    '搜',
    '推荐',
    '想买',
    '有没有',
    '商品',
    '二手',
    '教材',
    '电子',
    '生活',
    '运动',
    '书籍',
    '课本',
    '手机',
    '电脑',
    '多少钱',
    '价格',
    '便宜',
    '贵',
    '东区',
    '西区',
    '东校区',
    '西校区',
    '线上',
    '烟台',
    '全新',
    '几乎全新',
    '轻微使用',
    '明显使用',
    '瑕疵',
    '适合',
    '想要',
  ];
  return signals.some((s) => input.includes(s));
}

function extractQueryText(input: string): string {
  // 移除价格表达
  let text = input.replace(/\d+元/g, '');
  text = text.replace(/\d+块/g, '');
  text = text.replace(/(不超过|以内|低于|小于|最多|至少|高于|大于)\d+/g, '');
  // 移除地点
  for (const loc of Object.keys(LOCATION_MAP)) {
    text = text.replace(new RegExp(loc, 'g'), '');
  }
  // 移除去杂词
  text = text.replace(/帮我|找一个|来一个|搜一下|推荐一下/g, '');
  // 移除残留的筛选关键词（价格关键词可能因数字先被剥离而残留）
  text = text.replace(/不超过|以内|低于|小于|最多|至少|高于|大于/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

function extractCategory(_input: string): string | null {
  // 第一阶段仅使用已有数据库分类名称的精确匹配
  // 完整分类词典查找在后续迭代中实现
  return null;
}

function extractMaxPrice(input: string): number | null {
  const m = /(不超过|以内|低于|小于|最多)\s*(\d+)/.exec(input);
  if (m !== null) return parseInt(m[2]!, 10) * 100;
  const m2 = /(\d+)\s*元以内/.exec(input);
  if (m2 !== null) return parseInt(m2[1]!, 10) * 100;
  const m3 = /(\d+)以内/.exec(input);
  if (m3 !== null) return parseInt(m3[1]!, 10) * 100;
  return null;
}

function extractMinPrice(input: string): number | null {
  const m = /(至少|高于|大于)\s*(\d+)/.exec(input);
  if (m !== null) return parseInt(m[2]!, 10) * 100;
  return null;
}

function extractCondition(input: string): ItemCondition | null {
  for (const [key, value] of Object.entries(CONDITION_MAP)) {
    if (input.includes(key)) return value;
  }
  return null;
}

function extractLocations(input: string): ItemTradeLocation[] {
  const locations: ItemTradeLocation[] = [];
  for (const [key, value] of Object.entries(LOCATION_MAP)) {
    // 排除 "不要东区" 类否定表达
    if (input.includes(`不要${key}`)) continue;
    if (input.includes(key) && !locations.includes(value)) {
      locations.push(value);
    }
  }
  return locations;
}

function extractSort(input: string): SearchSort {
  for (const [key, value] of Object.entries(SORT_KEYWORDS)) {
    if (input.includes(key)) return value;
  }
  return 'relevance';
}

// ─── 细化合并 ────────────────────────────────────────────────────────────

function mergeRefine(prev: SearchPlan, input: string, groundedItems: GroundedItem[]): SearchPlan {
  const merged: SearchPlan = {
    ...prev,
    source: 'refine',
  };

  // 价格细化
  if (input.includes('便宜') || input.includes('低价')) {
    if (groundedItems.length > 0) {
      const minPrice = Math.min(...groundedItems.map((g) => g.priceCents));
      merged.maxPriceCents = Math.max(0, minPrice - 1);
      merged.sort = 'price_asc';
    } else {
      merged.sort = 'price_asc';
    }
  }
  if (input.includes('贵') || input.includes('高价')) {
    if (groundedItems.length > 0) {
      const maxPrice = Math.max(...groundedItems.map((g) => g.priceCents));
      merged.minPriceCents = maxPrice + 1;
      merged.sort = 'price_desc';
    } else {
      merged.sort = 'price_desc';
    }
  }

  // 覆盖式筛选（仅在明确指定时替换）
  const locs = extractLocations(input);
  if (locs.length > 0) merged.tradeLocations = locs;
  // 排除地点
  const excludeLocs = extractExcludedLocations(input);
  if (excludeLocs.length > 0) {
    merged.tradeLocations = merged.tradeLocations.filter((l) => !excludeLocs.includes(l));
  }
  const cond = extractCondition(input);
  if (cond !== null) merged.condition = cond;
  const maxPrice = extractMaxPrice(input);
  if (maxPrice !== null) merged.maxPriceCents = maxPrice;
  const minPrice = extractMinPrice(input);
  if (minPrice !== null) merged.minPriceCents = minPrice;
  const sort = extractSort(input);
  if (sort !== 'relevance') merged.sort = sort;

  return merged;
}

function extractExcludedLocations(input: string): ItemTradeLocation[] {
  const locations: ItemTradeLocation[] = [];
  for (const [key, value] of Object.entries(LOCATION_MAP)) {
    if (input.includes(`不要${key}`)) {
      locations.push(value);
    }
  }
  return locations;
}
