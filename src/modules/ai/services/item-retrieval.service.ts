// 混合商品检索 —— 关键词 + 语义并行 → RRF 融合
//
// spec 第 9 节：
// - 关键词搜索复用 item-browse 公共查询逻辑
// - 语义搜索使用 pgvector cosine distance
// - RRF: K=60, keywordWeight=1.0, semanticWeight=1.0
// - 任一分支失败，另一分支仍返回结果

import { prisma } from '../../../database/db-client';
import { generateEmbedding } from '../../../utils/embedding';
import { logger } from '../../../utils/logger';
import type { SearchPlan, GroundedItem } from './query-intent.service';
import { Prisma } from '../../../database/schema/client';
import { filterSemanticResults } from './semantic-filter';

const K = 60;
// 关键词与语义同权：关键词分支只做整串子串匹配（contains），命中本就偏字面，
// 此前 1.2 的偏置会让弱字面匹配恒压过强语义匹配，降低关键词统治力。
const KEYWORD_WEIGHT = 1.0;
const SEMANTIC_WEIGHT = 1.0;
const KEYWORD_TAKE = 100;
const SEMANTIC_TAKE = 100;
const MAX_CARDS = 5;

// 文本检索专属语义阈值（不影响图片搜索沿用的默认值）。
// 经线上 swe_dev 真实距离标定（2026-06-25，5 个查询）：
// - 查询↔商品文本的余弦距离系统性偏高，真正相关项落在 0.43~0.52，噪声从 ~0.53 起；
//   0.55 落在二者天然间隙：使「饮料」（最近 0.563）整体被滤为空、去掉收纳柜假阳性，
//   同时不伤「杯子/咖啡/计算机」（其相关项远在 0.52 内）。
const TEXT_MAX_DISTANCE = 0.55;
// 保留至少 2 条（实测平坡分布下 minResults=1 会在无断崖时塌成单条最差项）。
// 真正的噪声过滤由 TEXT_MAX_DISTANCE 承担。
const TEXT_MIN_RESULTS = 2;

export interface RetrievalCandidate {
  itemId: number;
  name: string;
  priceCents: number;
  condition: string;
  tradeLocations: string[];
  imageIds: number[];
  description: string | null;
  sellerId: number;
  sellerNickname: string | null;
  category: string;
  createdAt: Date;
  rank: number;
  source: 'keyword' | 'semantic';
  score: number;
  cosineDistance?: number;
}

export interface RetrievalResult {
  items: GroundedItem[];
  keywordOk: boolean;
  semanticOk: boolean;
}

export interface HybridSearchResult {
  candidates: RetrievalCandidate[];
  keywordOk: boolean;
  semanticOk: boolean;
}

// ─── 公开 API ────────────────────────────────────────────────────────────

/**
 * 核心混合检索：关键词 (name + description) + 语义，RRF 融合。
 * 返回全部候选（不截断），供 AI 工具搜索和用户浏览搜索共同使用。
 */
export async function hybridSearch(plan: SearchPlan): Promise<HybridSearchResult> {
  const [keywordResult, semanticResult] = await Promise.allSettled([
    retrieveByKeyword(plan),
    retrieveBySemantic(plan),
  ]);

  const keywordCandidates: RetrievalCandidate[] =
    keywordResult.status === 'fulfilled' ? keywordResult.value : [];
  const semanticCandidates: RetrievalCandidate[] =
    semanticResult.status === 'fulfilled' ? semanticResult.value : [];

  if (keywordResult.status === 'rejected') {
    logger.warn({ err: keywordResult.reason }, 'Keyword retrieval failed');
  }
  if (semanticResult.status === 'rejected') {
    logger.warn({ err: semanticResult.reason }, 'Semantic retrieval failed');
  }

  const merged = rrfMerge(keywordCandidates, semanticCandidates);

  return {
    candidates: merged,
    keywordOk: keywordResult.status === 'fulfilled',
    semanticOk: semanticResult.status === 'fulfilled',
  };
}

export async function retrieveItems(plan: SearchPlan): Promise<RetrievalResult> {
  const result = await hybridSearch(plan);

  return {
    items: result.candidates.slice(0, MAX_CARDS).map((c) => ({
      itemId: c.itemId,
      name: c.name,
      priceCents: c.priceCents,
      detail: {
        category: c.category,
        condition: c.condition,
        description: c.description ?? '',
        tradeLocations: c.tradeLocations,
        imageIds: c.imageIds,
      },
    })),
    keywordOk: result.keywordOk,
    semanticOk: result.semanticOk,
  };
}

// ─── 关键词检索 ──────────────────────────────────────────────────────────

async function retrieveByKeyword(plan: SearchPlan): Promise<RetrievalCandidate[]> {
  const where: Prisma.ItemWhereInput = { status: 'on_sale' };

  if (plan.queryText.length > 0) {
    where.OR = [
      { name: { contains: plan.queryText, mode: 'insensitive' as const } },
      { description: { contains: plan.queryText, mode: 'insensitive' as const } },
    ];
  }
  if (plan.category !== null) {
    where.category = plan.category;
  }
  if (plan.condition !== null) {
    where.condition = plan.condition;
  }
  if (plan.minPriceCents !== null || plan.maxPriceCents !== null) {
    const priceFilter: Prisma.IntFilter = {};
    if (plan.minPriceCents !== null) priceFilter.gte = plan.minPriceCents;
    if (plan.maxPriceCents !== null) priceFilter.lte = plan.maxPriceCents;
    where.price = priceFilter;
  }
  if (plan.tradeLocations.length > 0) {
    where.tradeLocations = { hasSome: plan.tradeLocations };
  }
  if (plan.excludedItemIds.length > 0) {
    where.id = { notIn: plan.excludedItemIds };
  }

  const orderBy: Prisma.ItemOrderByWithRelationInput =
    plan.sort === 'newest'
      ? { createdAt: 'desc' }
      : plan.sort === 'price_asc'
        ? { price: 'asc' }
        : plan.sort === 'price_desc'
          ? { price: 'desc' }
          : { createdAt: 'desc' };

  const items = await prisma.item.findMany({
    where,
    orderBy,
    take: KEYWORD_TAKE,
    select: {
      id: true,
      name: true,
      price: true,
      condition: true,
      tradeLocations: true,
      imageIds: true,
      description: true,
      sellerId: true,
      category: true,
      createdAt: true,
      seller: { select: { nickname: true } },
    },
  });

  return items.map((item, rank) => ({
    itemId: item.id,
    name: item.name,
    priceCents: item.price,
    condition: item.condition,
    tradeLocations: item.tradeLocations,
    imageIds: item.imageIds,
    description: item.description,
    sellerId: item.sellerId,
    sellerNickname: item.seller.nickname,
    category: item.category,
    createdAt: item.createdAt,
    rank,
    source: 'keyword' as const,
    score: 0,
  }));
}

// ─── 语义检索 ────────────────────────────────────────────────────────────

async function retrieveBySemantic(plan: SearchPlan): Promise<RetrievalCandidate[]> {
  if (plan.queryText.length === 0) return [];

  const embeddingResult = await generateEmbedding(plan.queryText);
  if (!embeddingResult.ok) {
    logger.warn('Semantic embedding failed, returning empty');
    return [];
  }

  const vector = embeddingResult.value.embeddings[0]!;
  const vectorLiteral = `[${vector.join(',')}]`;
  const maxPrice: number = plan.maxPriceCents ?? 999999999;
  const minPrice: number = plan.minPriceCents ?? 0;

  // 构建动态 SQL + 动态参数数组
  // $1=vectorLiteral, $2=minPrice, $3=maxPrice
  // $4..$7 按需编号，参数数组同步构建，仅传实际引用的参数
  const params: unknown[] = [vectorLiteral, minPrice, maxPrice];
  let p = 4; // 下一个可用参数编号

  let excludedClause = '';
  if (plan.excludedItemIds.length > 0) {
    excludedClause = `AND i."id" != ALL($${p}::int[])`;
    params.push(plan.excludedItemIds);
    p += 1;
  }

  let locationsClause = '';
  if (plan.tradeLocations.length > 0) {
    locationsClause = `AND i."tradeLocations" && $${p}::text[]`;
    params.push(plan.tradeLocations);
    p += 1;
  }

  let conditionClause = '';
  if (plan.condition !== null) {
    conditionClause = `AND i."condition" = $${p}`;
    params.push(plan.condition);
    p += 1;
  }

  let categoryClause = '';
  if (plan.category !== null) {
    categoryClause = `AND i."category" = $${p}`;
    params.push(plan.category);
    // p 在此后不再被引用，无需自增
  }

  const rows = await prisma.$queryRawUnsafe<
    {
      itemId: number;
      name: string;
      priceCents: number;
      condition: string;
      tradeLocations: string[];
      imageIds: number[];
      description: string | null;
      sellerId: number;
      category: string;
      createdAt: Date;
      sellerNickname: string | null;
      cosineDistance: number;
    }[]
  >(
    `SELECT
       i."id" as "itemId",
       i."name",
       i."price" as "priceCents",
       i."condition"::text,
       i."tradeLocations",
       i."imageIds",
       i."description",
       i."sellerId",
       i."category",
       i."createdAt",
       u."nickname" as "sellerNickname",
       e."embedding" <=> $1::vector as "cosineDistance"
     FROM "ItemTextEmbedding" e
     JOIN "Item" i ON e."itemId" = i."id"
     JOIN "User" u ON u."id" = i."sellerId"
     WHERE i."status" = 'on_sale'
       AND i."price" >= $2
       AND i."price" <= $3
       AND e."embedding" <=> $1::vector < ${TEXT_MAX_DISTANCE}
       ${excludedClause}
       ${locationsClause}
       ${conditionClause}
       ${categoryClause}
     ORDER BY e."embedding" <=> $1::vector ASC
     LIMIT ${SEMANTIC_TAKE}`,
    ...params,
  );

  // 断崖检测过滤（文本专属阈值，不影响图片搜索默认值）
  const filtered = filterSemanticResults(rows, {
    maxDistance: TEXT_MAX_DISTANCE,
    minResults: TEXT_MIN_RESULTS,
  });

  return filtered.map((row, rank) => ({
    itemId: row.itemId,
    name: row.name,
    priceCents: row.priceCents,
    condition: row.condition,
    tradeLocations: row.tradeLocations,
    imageIds: row.imageIds,
    description: row.description ?? null,
    sellerId: row.sellerId,
    sellerNickname: row.sellerNickname ?? null,
    category: row.category,
    createdAt: row.createdAt,
    cosineDistance: row.cosineDistance,
    rank,
    source: 'semantic' as const,
    score: 0,
  }));
}

// ─── RRF 融合 ────────────────────────────────────────────────────────────

function rrfMerge(
  keywordResults: RetrievalCandidate[],
  semanticResults: RetrievalCandidate[],
): RetrievalCandidate[] {
  const scoreMap = new Map<number, { candidate: RetrievalCandidate; rrfScore: number }>();

  keywordResults.forEach((c, idx) => {
    const rrf = KEYWORD_WEIGHT / (K + (idx + 1));
    scoreMap.set(c.itemId, { candidate: { ...c, score: rrf }, rrfScore: rrf });
  });

  semanticResults.forEach((c, idx) => {
    const rrf = SEMANTIC_WEIGHT / (K + (idx + 1));
    const existing = scoreMap.get(c.itemId);
    if (existing !== undefined) {
      existing.candidate.score = existing.rrfScore + rrf;
      existing.candidate.source = 'keyword'; // tie-break: keyword优先
    } else {
      scoreMap.set(c.itemId, { candidate: { ...c, score: rrf }, rrfScore: rrf });
    }
  });

  return [...scoreMap.values()]
    .map((v) => v.candidate)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.source === 'keyword' && b.source !== 'keyword') return -1;
      if (b.source === 'keyword' && a.source !== 'keyword') return 1;
      return a.itemId - b.itemId;
    });
}
