// 混合商品检索 —— 关键词 + 语义并行 → RRF 融合
//
// spec 第 9 节：
// - 关键词搜索复用 item-browse 公共查询逻辑
// - 语义搜索使用 pgvector cosine distance
// - RRF: K=60, keywordWeight=1.2, semanticWeight=1.0
// - 最多 20 候选 → 最多 5 卡片
// - 任一分支失败，另一分支仍返回结果

import { prisma } from '../../../database/db-client';
import { generateEmbedding } from '../../../utils/embedding';
import { logger } from '../../../utils/logger';
import type { SearchPlan, GroundedItem } from './query-intent.service';
import { Prisma } from '../../../database/schema/client';

const K = 60;
const KEYWORD_WEIGHT = 1.2;
const SEMANTIC_WEIGHT = 1.0;
const MAX_CANDIDATES = 20;
const MAX_CARDS = 5;

export interface RetrievalCandidate {
  itemId: number;
  name: string;
  priceCents: number;
  condition: string;
  tradeLocations: string[];
  imageUrl: string | null;
  rank: number;
  source: 'keyword' | 'semantic';
  score: number;
}

export interface RetrievalResult {
  items: GroundedItem[];
  keywordOk: boolean;
  semanticOk: boolean;
}

// ─── 公开 API ────────────────────────────────────────────────────────────

export async function retrieveItems(plan: SearchPlan): Promise<RetrievalResult> {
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
    items: merged.slice(0, MAX_CARDS).map((c) => ({
      itemId: c.itemId,
      name: c.name,
      priceCents: c.priceCents,
    })),
    keywordOk: keywordResult.status === 'fulfilled',
    semanticOk: semanticResult.status === 'fulfilled',
  };
}

// ─── 关键词检索 ──────────────────────────────────────────────────────────

async function retrieveByKeyword(plan: SearchPlan): Promise<RetrievalCandidate[]> {
  const where: Prisma.ItemWhereInput = { status: 'on_sale' };

  if (plan.queryText.length > 0) {
    where.name = { contains: plan.queryText, mode: 'insensitive' as const };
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
    plan.sort === 'newest' ? { createdAt: 'desc' } :
    plan.sort === 'price_asc' ? { price: 'asc' } :
    plan.sort === 'price_desc' ? { price: 'desc' } :
    { createdAt: 'desc' };

  const items = await prisma.item.findMany({
    where,
    orderBy,
    take: MAX_CANDIDATES,
    select: {
      id: true,
      name: true,
      price: true,
      condition: true,
      tradeLocations: true,
      imageIds: true,
    },
  });

  return items.map((item, rank) => ({
    itemId: item.id,
    name: item.name,
    priceCents: item.price,
    condition: item.condition,
    tradeLocations: item.tradeLocations,
    imageUrl: item.imageIds.length > 0 ? null : null, // 后续解析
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

  // 语义搜索：取 TOP_K 50 条，在 TypeScript 中做相对阈值过滤
  const hasLocations = plan.tradeLocations.length > 0;
  const hasCondition = plan.condition !== null;

  const rows = await prisma.$queryRawUnsafe<
    Array<{
      itemId: number;
      name: string;
      priceCents: number;
      condition: string;
      tradeLocations: string[];
      imageIds: number[];
      cosineDistance: number;
    }>
  >(
    `SELECT
       i."id" as "itemId",
       i."name",
       i."price" as "priceCents",
       i."condition"::text,
       i."tradeLocations",
       i."imageIds",
       e."embedding" <=> $1::vector as "cosineDistance"
     FROM "ItemTextEmbedding" e
     JOIN "Item" i ON e."itemId" = i."id"
     WHERE i."status" = 'on_sale'
       AND i."price" >= $2
       AND i."price" <= $3
       ${plan.excludedItemIds.length > 0 ? 'AND i."id" != ALL($4::int[])' : ''}
       ${plan.tradeLocations.length > 0 ? 'AND i."tradeLocations" && $5::text[]' : ''}
       ${plan.condition !== null ? 'AND i."condition" = $6' : ''}
     ORDER BY e."embedding" <=> $1::vector ASC
     LIMIT 50`,
    vectorLiteral,
    minPrice,
    maxPrice,
    plan.excludedItemIds,
    plan.tradeLocations,
    plan.condition,
  );

  // 相对阈值过滤（复用相同逻辑）
  const filtered = filterByRelativeGap(rows);

  return filtered.map((row, rank) => ({
    itemId: row.itemId,
    name: row.name,
    priceCents: row.priceCents,
    condition: row.condition,
    tradeLocations: row.tradeLocations,
    imageUrl: null,
    rank,
    source: 'semantic' as const,
    score: 0,
  }));
}

function filterByRelativeGap<T extends { cosineDistance: number }>(rows: T[]): T[] {
  if (rows.length === 0) return [];
  const sorted = [...rows].sort((a, b) => a.cosineDistance - b.cosineDistance);
  const topDistance = sorted[0]!.cosineDistance;
  const keepDistance = Math.min(topDistance + 0.15, 0.7);
  let filtered = sorted.filter((r) => r.cosineDistance <= keepDistance);
  if (filtered.length < 3) filtered = sorted.slice(0, 3);
  if (filtered.length > 20) filtered = filtered.slice(0, 20);
  return filtered;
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
