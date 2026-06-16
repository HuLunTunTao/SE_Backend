// 商品文本向量索引服务
//
// 职责：
// - 确定性文本构造（不含价格/状态/卖家信息）
// - SHA-256 content hash
// - 任务入队（不阻塞商品业务）
// - 调度处理（FOR UPDATE SKIP LOCKED，最多 20 条/次，60s 租约）
// - 最多重试 3 次，退避 30s / 5min / 30min

import { prisma } from '../../../database/db-client';
import { generateEmbedding } from '../../../utils/embedding';
import { logger } from '../../../utils/logger';
import { createHash } from 'node:crypto';

const MAX_SOURCE_CHARS = 4000;
const LEASE_SECONDS = 60;
const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 4; // 3 retries with backoff: 30s, 5min, 30min
const BACKOFF_SECONDS = [30, 300, 1800]; // 30s, 5min, 30min

// ─── 文本构造（spec 第 6 节）─────────────────────────────────────────────

import type { Prisma } from '../../../database/schema/client';

interface ItemTextField {
  name: string;
  category: string;
  condition: string;
  description: string;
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

export function buildItemText(item: ItemTextField): string {
  const parts: string[] = [];

  // 商品名重复 3 次，提升标题在 embedding 中的权重
  parts.push(item.name);
  parts.push(item.name);
  parts.push(item.name);

  // 分类
  parts.push(item.category);

  // 模板字段与自定义字段的值（不加 key），作为别名/关键词
  const fieldValues = collectFieldValues(item.templateFields, item.customFields);
  if (fieldValues.length > 0) {
    parts.push(fieldValues.join(' '));
  }

  // 弱成色，最多一次，不加 Key
  const condLabel = CONDITION_LABELS[item.condition];
  if (condLabel) {
    parts.push(condLabel);
  }

  // 描述
  if (item.description.length > 0) {
    parts.push(item.description);
  }

  // 去除多余空白，限制长度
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

  if (templateFields !== null && typeof templateFields === 'object' && !Array.isArray(templateFields)) {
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

// ─── Content hash ────────────────────────────────────────────────────────

export function computeContentHash(
  modelName: string,
  dimensions: number,
  sourceText: string,
): string {
  const input = `${modelName}\n${dimensions}\n${sourceText}`;
  return createHash('sha256').update(input).digest('hex');
}

// ─── 任务管理 ────────────────────────────────────────────────────────────

/**
 * 入队商品文本向量任务。不阻塞商品业务。
 * 如果该商品已有 pending/processing 任务则跳过。
 */
export async function enqueueEmbeddingTask(itemId: number): Promise<void> {
  try {
    // 检查是否已有 active 任务
    const existing = await prisma.$queryRawUnsafe<{ id: number }[]>(
      `SELECT id FROM "ItemTextEmbeddingTask"
       WHERE "itemId" = $1 AND "status" IN ('pending', 'processing')
       LIMIT 1`,
      itemId,
    );

    if (existing.length > 0) {
      return;
    }

    await prisma.$executeRawUnsafe(
      `INSERT INTO "ItemTextEmbeddingTask" ("itemId", "status")
       VALUES ($1, 'pending')
       ON CONFLICT DO NOTHING`,
      itemId,
    );
  } catch (err) {
    logger.warn({ err, itemId }, 'Failed to enqueue embedding task');
  }
}

// ─── 调度处理 ────────────────────────────────────────────────────────────

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let processingRunning = false;

export function startEmbeddingScheduler(): void {
  if (schedulerTimer !== null) return;

  logger.info('Starting item text embedding scheduler (5s interval)');

  schedulerTimer = setInterval(() => {
    void processEmbeddingTasks();
  }, 5000);
}

export function stopEmbeddingScheduler(): void {
  if (schedulerTimer !== null) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    logger.info('Stopped item text embedding scheduler');
  }
}

export async function processEmbeddingTasks(): Promise<void> {
  // 防止并发重叠
  if (processingRunning) return;
  processingRunning = true;

  try {
    // ── 配置检查 ──────────────────────────────────────────────────────────
    const { GLM_EMBEDDING_CONFIG } = await import('../../../config/env');
    if (!GLM_EMBEDDING_CONFIG.enabled) {
      return;
    }

    // FOR UPDATE SKIP LOCKED 领取任务
    const tasks = await prisma.$queryRawUnsafe<
      { id: number; itemId: number; attempts: number }[]
    >(
      `UPDATE "ItemTextEmbeddingTask"
       SET "status" = 'processing',
           "lockedAt" = NOW(),
           "leaseUntil" = NOW() + INTERVAL '${LEASE_SECONDS} seconds',
           "attempts" = "attempts" + 1,
           "updatedAt" = NOW()
       WHERE id IN (
         SELECT id FROM "ItemTextEmbeddingTask"
         WHERE "status" = 'pending'
            OR ("status" = 'processing' AND "leaseUntil" < NOW())
         ORDER BY "createdAt" ASC
         LIMIT ${BATCH_SIZE}
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, "itemId", "attempts"`,
    );

    if (tasks.length === 0) return;

    logger.info({ count: tasks.length }, 'Processing embedding tasks');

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
      const text = buildItemText(item);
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

    // 写入结果。每个 item 独立隔离，单个失败不影响同批其他 item
    const taskById = new Map(tasks.map((t) => [t.itemId, t.id]));

    for (let i = 0; i < texts.length; i++) {
      const text = texts[i]!;
      const embedding = embeddingResult.value.embeddings[i]!;
      const targetItemIds = textToItems.get(text)!;

      for (const itemId of targetItemIds) {
        const taskId = taskById.get(itemId);
        if (taskId === undefined) continue;
        try {
          await upsertEmbedding(itemId, text, embedding);
          await markTaskDone(taskId);
        } catch (err) {
          logger.warn({ err, itemId }, 'Failed to upsert embedding for item');
        }
      }
    }
  } catch (err) {
    logger.warn({ err }, 'Embedding scheduler iteration failed');
  } finally {
    processingRunning = false;
  }
}

// ─── 内部辅助 ────────────────────────────────────────────────────────────

async function upsertEmbedding(
  itemId: number,
  sourceText: string,
  embedding: number[],
): Promise<void> {
  const contentHash = computeContentHash('embedding-3', 1024, sourceText);
  const vectorLiteral = `[${embedding.join(',')}]`;

  await prisma.$executeRawUnsafe(
    `INSERT INTO "ItemTextEmbedding" ("itemId", "embedding", "modelName", "dimensions", "contentHash", "sourceText", "updatedAt")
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
    `UPDATE "ItemTextEmbeddingTask" SET "status" = 'done', "lastError" = NULL, "updatedAt" = NOW() WHERE id = $1`,
    taskId,
  );
}

async function markTaskFailed(taskId: number, error: string): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE "ItemTextEmbeddingTask" SET "status" = 'failed', "lastError" = $2, "updatedAt" = NOW() WHERE id = $1`,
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
      'Embedding task exhausted retries, marked failed',
    );
    return;
  }

  // 退避重试：根据 attempt 设置 leaseUntil
  const backoffSec = BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? 1800;

  await prisma.$executeRawUnsafe(
    `UPDATE "ItemTextEmbeddingTask"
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
    'Embedding task will retry after backoff',
  );
}
