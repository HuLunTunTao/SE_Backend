import { IMAGE_SEARCH_CONFIG } from '../../../config/env';
import { prisma } from '../../../database/db-client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import { buildPagination } from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import type { Result } from '../../../utils/result';
import { logger } from '../../../utils/logger';
import { toUnixSeconds } from '../../../utils/time';
import { serializeAmount } from '../../../utils/amount';
import type { ImageId, ItemId } from '../../../utils/ids';
import type { ItemTradeLocation } from '../dto';
import { getImageUrlMap } from './image.service';
import { filterSemanticResults, ABSOLUTE_MAX_DISTANCE } from '../../ai/services/semantic-filter';

// 召回候选池大小:先取一批最近邻(带绝对距离上限),再交给断崖检测动态截断。
// 取值需明显大于最终展示条数,断崖才检测得出来。
const SEMANTIC_CANDIDATE_POOL = 100;

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

interface TaskInsertRow {
  id: number;
}

interface QueryTaskRow {
  status: string;
  error: string | null;
  embedding_text: string | null;
}

type ImageSearchItemCondition =
  | 'brand_new'
  | 'like_new'
  | 'lightly_used'
  | 'visibly_used'
  | 'defective';

interface ImageSearchItemDto {
  item_id: number;
  name: string;
  category: string;
  condition: ImageSearchItemCondition;
  price: string;
  trade_locations: ItemTradeLocation[];
  cover_image: string | null;
  status: 'on_sale';
  seller_id: number;
  seller_nickname: string;
  created_at: number;
}

interface SearchItemRow {
  item_id: number;
  name: string;
  category: string;
  condition: string;
  price: number;
  trade_locations: string[];
  image_ids: number[];
  seller_id: number;
  seller_nickname: string;
  created_at: Date;
  // 查询向量与该商品图片向量的余弦距离(pgvector `<=>`),供断崖检测使用。
  cosineDistance: number;
}

export type ImageSearchError =
  | 'invalid_params'
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'internal_error';

export async function enqueueItemImageIndexTask(itemId: number): Promise<void> {
  if (!IMAGE_SEARCH_CONFIG.enabled) return;

  try {
    const item = await prisma.item.findUnique({
      where: { id: itemId as ItemId },
      select: { id: true, imageIds: true },
    });
    const imageId = item?.imageIds[0];
    if (item === null || imageId === undefined) return;

    await prisma.$executeRaw`
      INSERT INTO "ImageSearchTask" (
        "taskType",
        "status",
        "imageId",
        "itemId",
        "modelProfile",
        "modelSha256",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        'index_item',
        'pending',
        ${imageId},
        ${item.id},
        ${IMAGE_SEARCH_CONFIG.modelProfile},
        ${IMAGE_SEARCH_CONFIG.modelSha256},
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
    `;
  } catch (err) {
    logger.warn({ err, itemId }, 'Failed to enqueue item image search index task');
  }
}

export async function searchItemsByImage(
  actor: AuthenticatedUser,
  input: { image_id: number; top_k?: number },
): Promise<Result<Paginated<ImageSearchItemDto>, ImageSearchError>> {
  if (!IMAGE_SEARCH_CONFIG.enabled) {
    return { ok: false, error: 'not_found' };
  }
  if (!Number.isSafeInteger(input.image_id) || input.image_id <= 0) {
    return { ok: false, error: 'invalid_params' };
  }

  const requestedTopK = input.top_k ?? IMAGE_SEARCH_CONFIG.topK;
  if (!Number.isSafeInteger(requestedTopK) || requestedTopK <= 0 || requestedTopK > 50) {
    return { ok: false, error: 'invalid_params' };
  }
  const topK = Math.min(requestedTopK, IMAGE_SEARCH_CONFIG.topK);

  try {
    const image = await prisma.image.findFirst({
      where: { id: input.image_id as ImageId, uploaderId: actor.userId, deletedAt: null },
      select: { id: true },
    });
    if (image === null) {
      return { ok: false, error: 'not_found' };
    }

    const taskId = await createQueryTask(actor, image.id);
    const task = await waitForQueryTask(taskId);
    if (task === null || task.status === 'failed' || task.embedding_text === null) {
      return { ok: false, error: 'internal_error' };
    }

    const rows = await searchSimilarItems(task.embedding_text, topK);
    const coverUrlMap = await getImageUrlMap(rows.flatMap((item) => item.image_ids.slice(0, 1)));
    return {
      ok: true,
      value: {
        list: rows.map((item) => ({
          item_id: item.item_id,
          name: item.name,
          category: item.category,
          condition: normalizeItemCondition(item.condition),
          price: serializeAmount(item.price),
          trade_locations: item.trade_locations as ItemTradeLocation[],
          cover_image: coverUrlMap.get(item.image_ids[0] ?? -1) ?? null,
          status: 'on_sale',
          seller_id: item.seller_id,
          seller_nickname: item.seller_nickname,
          created_at: toUnixSeconds(item.created_at),
        })),
        pagination: buildPagination({ page: 1, pageSize: topK }, rows.length),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId, imageId: input.image_id }, 'Image search failed');
    return { ok: false, error: 'internal_error' };
  }
}

function normalizeItemCondition(value: string): ImageSearchItemCondition {
  if (
    value === 'brand_new' ||
    value === 'like_new' ||
    value === 'lightly_used' ||
    value === 'visibly_used' ||
    value === 'defective'
  ) {
    return value;
  }
  return 'visibly_used';
}

async function createQueryTask(actor: AuthenticatedUser, imageId: number): Promise<number> {
  const rows = await prisma.$queryRaw<TaskInsertRow[]>`
    INSERT INTO "ImageSearchTask" (
      "taskType",
      "status",
      "imageId",
      "requesterId",
      "modelProfile",
      "modelSha256",
      "createdAt",
      "updatedAt"
    )
    VALUES (
      'query',
      'pending',
      ${imageId},
      ${actor.userId},
      ${IMAGE_SEARCH_CONFIG.modelProfile},
      ${IMAGE_SEARCH_CONFIG.modelSha256},
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    RETURNING "id"
  `;
  const taskId = rows[0]?.id;
  if (taskId === undefined) throw new Error('image_search_task_insert_failed');
  return taskId;
}

async function waitForQueryTask(taskId: number): Promise<QueryTaskRow | null> {
  const started = Date.now();
  while (Date.now() - started < IMAGE_SEARCH_CONFIG.syncWaitTimeoutMs) {
    const rows = await prisma.$queryRaw<QueryTaskRow[]>`
      SELECT
        "status",
        "error",
        "embedding"::text AS "embedding_text"
      FROM "ImageSearchTask"
      WHERE "id" = ${taskId}
      LIMIT 1
    `;
    const task = rows[0];
    if (task === undefined) return null;
    if (task.status === 'done' || task.status === 'failed') return task;
    await sleep(IMAGE_SEARCH_CONFIG.pollIntervalMs);
  }
  return null;
}

async function searchSimilarItems(embeddingText: string, topK: number): Promise<SearchItemRow[]> {
  const vectorLiteral = sanitizeVectorText(embeddingText);
  // 先按余弦距离召回一个较大的候选池(带 0.7 绝对上限,滤掉完全无关项),
  // 再用断崖检测(filterSemanticResults)动态截断到真正相似的那一簇,
  // 最后用 topK 作为硬上限。复用文本向量检索的同一套过滤逻辑(semantic-filter)。
  const rows = await prisma.$queryRawUnsafe<SearchItemRow[]>(
    `
      SELECT
        i."id" AS "item_id",
        i."name",
        i."category",
        i."condition",
        i."price",
        i."tradeLocations" AS "trade_locations",
        i."imageIds" AS "image_ids",
        i."sellerId" AS "seller_id",
        u."nickname" AS "seller_nickname",
        i."createdAt" AS "created_at",
        (e."embedding" <=> '${vectorLiteral}'::vector) AS "cosineDistance"
      FROM "ItemImageEmbedding" e
      INNER JOIN "Item" i ON i."id" = e."itemId"
      INNER JOIN "User" u ON u."id" = i."sellerId"
      WHERE
        i."status" = 'on_sale'
        AND e."modelProfile" = $1
        AND e."modelSha256" = $2
        AND (e."embedding" <=> '${vectorLiteral}'::vector) < ${ABSOLUTE_MAX_DISTANCE}
      ORDER BY e."embedding" <=> '${vectorLiteral}'::vector ASC
      LIMIT $3
    `,
    IMAGE_SEARCH_CONFIG.modelProfile,
    IMAGE_SEARCH_CONFIG.modelSha256,
    SEMANTIC_CANDIDATE_POOL,
  );
  return filterSemanticResults(rows).slice(0, topK);
}

function sanitizeVectorText(value: string): string {
  if (!/^\[-?(?:\d|\.)[\d,.\-eE+\s]*\]$/.test(value)) {
    throw new Error('invalid_vector_text');
  }
  return value;
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}
