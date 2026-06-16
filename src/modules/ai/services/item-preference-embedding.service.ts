// 商品偏好向量服务
//
// 职责：
// - 构造偏好向量文本（包含成色、地点、价格带等偏好信息）
// - SHA-256 content hash（复用 text embedding 的 computeContentHash）
// - 任务入队（不阻塞商品业务）
// - 调度处理（FOR UPDATE SKIP LOCKED，最多 20 条/次，60s 租约）
// - 最多重试 3 次，退避 30s / 5min / 30min
//
// 与搜索向量的区别：
// - 搜索向量（ItemTextEmbedding）：商品名 + 分类 + 描述 + 弱成色，不含地点/价格
// - 偏好向量（ItemPreferenceEmbedding）：商品名 + 分类 + 描述 + 成色 + 地点 + 价格带 + 场景词

import { prisma } from '../../../database/db-client';
import { generateEmbedding } from '../../../utils/embedding';
import { logger } from '../../../utils/logger';
import { computeContentHash } from './item-text-embedding.service';

import type { Prisma } from '../../../database/schema/client';

const MAX_SOURCE_CHARS = 4000;
const LEASE_SECONDS = 60;
const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 4;
const BACKOFF_SECONDS = [30, 300, 1800];

// ─── 字段类型 ──────────────────────────────────────────────────────────

interface PreferenceItemTextField {
  name: string;
  category: string;
  condition: string;
  description: string;
  price: number; // 单位：分
  tradeLocations: string[];
  templateFields: Prisma.JsonValue;
  customFields: Prisma.JsonValue;
}

const CONDITION_LABELS: Record<string, string> = {
  brand_new: '全新',
  like_new: '几乎全新',
  lightly_used: '轻微使用',
  visibly_used: '明显使用',
  defective: '瑕疵',
};

const LOCATION_LABELS: Record<string, string> = {
  east_campus: '东校区',
  west_campus: '西校区',
  online: '线上',
  peili: '培黎校区',
  yantai: '烟台校区',
  sanya: '三亚校区',
  other: '其他',
};

// ─── 价格带 ────────────────────────────────────────────────────────────

function priceToBand(priceCents: number): string {
  if (priceCents <= 2000) return '低价 20元以内';
  if (priceCents <= 5000) return '低价 50元以内';
  if (priceCents <= 10000) return '中低价 100元以内';
  if (priceCents <= 20000) return '中价 200元以内';
  if (priceCents <= 50000) return '中高价 500元以内';
  return '高价 500元以上';
}

// ─── 文本构造（spec 第 5 节）─────────────────────────────────────────────

export function buildItemPreferenceText(item: PreferenceItemTextField): string {
  const parts: string[] = [];

  // 商品名重复 2 次
  parts.push(item.name);
  parts.push(item.name);

  // 分类
  parts.push(item.category);

  // 模板字段与自定义字段的值（不加 key），作为别名/关键词
  const fieldValues = collectFieldValues(item.templateFields, item.customFields);
  if (fieldValues.length > 0) {
    parts.push(fieldValues.join(' '));
  }

  // 成色中文标签
  const condLabel = CONDITION_LABELS[item.condition];
  if (condLabel) {
    parts.push(condLabel);
  }

  // 交易地点中文标签
  if (item.tradeLocations.length > 0) {
    const locationLabels = item.tradeLocations
      .map((l) => LOCATION_LABELS[l])
      .filter((l): l is string => l !== undefined);
    if (locationLabels.length > 0) {
      parts.push(locationLabels.join(' '));
    }
  }

  // 价格带（不是具体价格数字）
  if (Number.isFinite(item.price) && item.price > 0) {
    parts.push(priceToBand(item.price));
  }

  // 描述
  if (item.description.length > 0) {
    parts.push(item.description);
  }

  let text = parts.join('\n').replace(/\s+/g, ' ').trim();
  if (text.length > MAX_SOURCE_CHARS) {
    text = text.slice(0, MAX_SOURCE_CHARS);
  }
  return text;
}

function collectFieldValues(
  templateFields: Prisma.JsonValue,
  customFields: Prisma.JsonValue,
): string[] {
  const values: string[] = [];

  if (
    templateFields !== null &&
    typeof templateFields === 'object' &&
    !Array.isArray(templateFields)
  ) {
    for (const v of Object.values(templateFields as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        values.push(v.trim());
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        values.push(String(v));
      }
    }
  }

  if (customFields !== null && typeof customFields === 'object' && !Array.isArray(customFields)) {
    for (const v of Object.values(customFields as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        values.push(v.trim());
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        values.push(String(v));
      }
    }
  }

  return values;
}

// ─── 任务管理 ──────────────────────────────────────────────────────────

/**
 * 入队商品偏好向量任务。不阻塞商品业务。
 * 如果该商品已有 pending/processing 任务则跳过。
 */
export async function enqueuePreferenceEmbeddingTask(itemId: number): Promise<void> {
  try {
    const existing = await prisma.$queryRawUnsafe<{ id: number }[]>(
      `SELECT id FROM "ItemPreferenceEmbeddingTask"
       WHERE "itemId" = $1 AND "status" IN ('pending', 'processing')
       LIMIT 1`,
      itemId,
    );

    if (existing.length > 0) {
      return;
    }

    await prisma.$executeRawUnsafe(
      `INSERT INTO "ItemPreferenceEmbeddingTask" ("itemId", "status")
       VALUES ($1, 'pending')
       ON CONFLICT DO NOTHING`,
      itemId,
    );
  } catch (err) {
    logger.warn({ err, itemId }, 'Failed to enqueue preference embedding task');
  }
}

// ─── 调度处理 ──────────────────────────────────────────────────────────

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let processingRunning = false;

export function startPreferenceEmbeddingScheduler(): void {
  if (schedulerTimer !== null) return;

  logger.info('Starting item preference embedding scheduler (5s interval)');

  schedulerTimer = setInterval(() => {
    void processPreferenceEmbeddingTasks();
  }, 5000);
}

export function stopPreferenceEmbeddingScheduler(): void {
  if (schedulerTimer !== null) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    logger.info('Stopped item preference embedding scheduler');
  }
}

export async function processPreferenceEmbeddingTasks(): Promise<void> {
  if (processingRunning) return;
  processingRunning = true;

  try {
    const { GLM_EMBEDDING_CONFIG } = await import('../../../config/env');
    if (!GLM_EMBEDDING_CONFIG.enabled) {
      return;
    }

    // FOR UPDATE SKIP LOCKED 领取任务
    const tasks = await prisma.$queryRawUnsafe<{ id: number; itemId: number; attempts: number }[]>(
      `UPDATE "ItemPreferenceEmbeddingTask"
       SET "status" = 'processing',
           "lockedAt" = NOW(),
           "leaseUntil" = NOW() + INTERVAL '${LEASE_SECONDS} seconds',
           "attempts" = "attempts" + 1,
           "updatedAt" = NOW()
       WHERE id IN (
         SELECT id FROM "ItemPreferenceEmbeddingTask"
         WHERE "status" = 'pending'
            OR ("status" = 'processing' AND "leaseUntil" < NOW())
         ORDER BY "createdAt" ASC
         LIMIT ${BATCH_SIZE}
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, "itemId", "attempts"`,
    );

    if (tasks.length === 0) return;

    logger.info({ count: tasks.length }, 'Processing preference embedding tasks');

    // 收集 item 文本
    const itemIds = tasks.map((t) => t.itemId);
    const items = await prisma.item.findMany({
      where: { id: { in: itemIds } },
      select: {
        id: true,
        name: true,
        category: true,
        condition: true,
        description: true,
        price: true,
        tradeLocations: true,
        templateFields: true,
        customFields: true,
      },
    });

    const itemMap = new Map(items.map((i) => [i.id, i]));

    // 构造文本（去重：相同文本只请求一次 embedding）
    const texts: string[] = [];
    const textToItems = new Map<string, number[]>();

    for (const task of tasks) {
      const item = itemMap.get(task.itemId);
      if (item === undefined) {
        await markTaskFailed(task.id, 'item_not_found');
        continue;
      }
      const text = buildItemPreferenceText(item);
      if (text.length === 0) {
        await markTaskFailed(task.id, 'empty_source_text');
        continue;
      }
      const existing = textToItems.get(text);
      if (existing) {
        existing.push(task.itemId);
      } else {
        texts.push(text);
        textToItems.set(text, [task.itemId]);
      }
    }

    if (texts.length === 0) return;

    // 批量调用 embedding
    const embeddingResult = await generateEmbedding(texts);
    if (!embeddingResult.ok) {
      for (const task of tasks) {
        await handleTaskFailure(task.id, task.itemId, task.attempts, 'embedding_api_failed');
      }
      return;
    }

    // 写入结果
    const taskById = new Map(tasks.map((t) => [t.itemId, t.id]));

    for (let i = 0; i < texts.length; i++) {
      const text = texts[i]!;
      const embedding = embeddingResult.value.embeddings[i]!;
      const targetItemIds = textToItems.get(text)!;

      for (const itemId of targetItemIds) {
        const taskId = taskById.get(itemId);
        if (taskId === undefined) continue;
        try {
          await upsertPreferenceEmbedding(itemId, text, embedding);
          await markTaskDone(taskId);
        } catch (err) {
          logger.warn({ err, itemId }, 'Failed to upsert preference embedding for item');
        }
      }
    }
  } catch (err) {
    logger.warn({ err }, 'Preference embedding scheduler iteration failed');
  } finally {
    processingRunning = false;
  }
}

// ─── 内部辅助 ──────────────────────────────────────────────────────────

async function upsertPreferenceEmbedding(
  itemId: number,
  sourceText: string,
  embedding: number[],
): Promise<void> {
  const contentHash = computeContentHash('embedding-3', 1024, sourceText);
  const vectorLiteral = `[${embedding.join(',')}]`;

  await prisma.$executeRawUnsafe(
    `INSERT INTO "ItemPreferenceEmbedding" ("itemId", "embedding", "modelName", "dimensions", "contentHash", "sourceText", "updatedAt")
     VALUES ($1, $2::vector, 'embedding-3', 1024, $3, $4, NOW())
     ON CONFLICT ("itemId") DO UPDATE SET
       "embedding" = EXCLUDED."embedding",
       "modelName" = EXCLUDED."modelName",
       "dimensions" = EXCLUDED."dimensions",
       "contentHash" = EXCLUDED."contentHash",
       "sourceText" = EXCLUDED."sourceText",
       "updatedAt" = EXCLUDED."updatedAt"`,
    itemId,
    vectorLiteral,
    contentHash,
    sourceText,
  );
}

async function markTaskDone(taskId: number): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE "ItemPreferenceEmbeddingTask" SET "status" = 'done', "lastError" = NULL, "updatedAt" = NOW() WHERE id = $1`,
    taskId,
  );
}

async function markTaskFailed(taskId: number, error: string): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE "ItemPreferenceEmbeddingTask" SET "status" = 'failed', "lastError" = $2, "updatedAt" = NOW() WHERE id = $1`,
    taskId,
    error,
  );
}

async function handleTaskFailure(
  taskId: number,
  itemId: number,
  attempts: number,
  error: string,
): Promise<void> {
  if (attempts >= MAX_ATTEMPTS) {
    await markTaskFailed(taskId, error);
    logger.warn(
      { itemId, attempts, error },
      'Preference embedding task exhausted retries, marked failed',
    );
    return;
  }

  const backoffSec = BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? 1800;

  await prisma.$executeRawUnsafe(
    `UPDATE "ItemPreferenceEmbeddingTask"
     SET "status" = 'pending',
         "lastError" = $2,
         "leaseUntil" = NOW() + INTERVAL '${backoffSec} seconds',
         "updatedAt" = NOW()
     WHERE id = $1`,
    taskId,
    error,
  );

  logger.warn(
    { itemId, attempts, backoffSec, error },
    'Preference embedding task will retry after backoff',
  );
}
