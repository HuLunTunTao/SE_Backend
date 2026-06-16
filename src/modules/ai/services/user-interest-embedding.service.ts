// 用户兴趣画像向量服务
//
// 职责：
// - 从收藏和有效购买构造用户兴趣文本
// - 数量衰减（收藏权重 ≥ 购买权重）
// - 异步任务调度（60s 延迟合并，5s 扫描）
// - 最多重试 3 次，退避 30s / 5min / 30min

import { prisma } from '../../../database/db-client';
import { generateEmbedding } from '../../../utils/embedding';
import { logger } from '../../../utils/logger';
import { computeContentHash } from './item-text-embedding.service';
import { buildItemPreferenceText } from './item-preference-embedding.service';

const MAX_SOURCE_CHARS = 8000;
const LEASE_SECONDS = 60;
const BATCH_SIZE = 10;
const MAX_ATTEMPTS = 4;
const BACKOFF_SECONDS = [30, 300, 1800];
const NOT_BEFORE_DELAY_MS = 60_000; // 60s 延迟合并

// ─── 信号配置 ──────────────────────────────────────────────────────────

const FAVORITE_LIMITS = [5, 15, 20] as const;
const FAVORITE_WEIGHTS = [3, 2, 1] as const;
const PURCHASE_LIMITS = [3, 10] as const;
const PURCHASE_WEIGHTS = [2, 1] as const;

const VALID_PURCHASE_STATUSES = ['escrowed', 'shipped', 'completed'] as const;

// ─── 用户画像文本构造 ──────────────────────────────────────────────────

export interface InterestSignalSummary {
  source: string;
  favorite_count: number;
  purchase_count: number;
  favorite_limits: readonly number[];
  purchase_limits: readonly number[];
  favorite_weights: readonly number[];
  purchase_weights: readonly number[];
}

export async function buildUserInterestText(
  userId: number,
): Promise<{ text: string; summary: InterestSignalSummary | null }> {
  // 收集收藏商品（最近 20 个）
  const favorites = await prisma.itemFavorite.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: FAVORITE_LIMITS[2],
    select: {
      item: {
        select: {
          name: true,
          category: true,
          condition: true,
          description: true,
          price: true,
          tradeLocations: true,
          templateFields: true,
          customFields: true,
        },
      },
    },
  });

  // 收集有效购买（最近 10 个）
  const purchases = await prisma.order.findMany({
    where: {
      buyerId: userId,
      status: { in: [...VALID_PURCHASE_STATUSES] },
    },
    orderBy: { createdAt: 'desc' },
    take: PURCHASE_LIMITS[1],
    select: {
      item: {
        select: {
          name: true,
          category: true,
          condition: true,
          description: true,
          price: true,
          tradeLocations: true,
          templateFields: true,
          customFields: true,
        },
      },
    },
  });

  if (favorites.length === 0 && purchases.length === 0) {
    return { text: '', summary: null };
  }

  const parts: string[] = [];

  // 收藏加权
  for (let i = 0; i < favorites.length; i++) {
    const item = favorites[i]!.item;
    const text = buildItemPreferenceText(item);
    if (text.length === 0) continue;

    let weight = 1;
    if (i < FAVORITE_LIMITS[0]) weight = FAVORITE_WEIGHTS[0];
    else if (i < FAVORITE_LIMITS[1]) weight = FAVORITE_WEIGHTS[1];
    else weight = FAVORITE_WEIGHTS[2];

    for (let w = 0; w < weight; w++) {
      parts.push(text);
    }
  }

  // 购买加权
  for (let i = 0; i < purchases.length; i++) {
    const item = purchases[i]!.item;
    const text = buildItemPreferenceText(item);
    if (text.length === 0) continue;

    let weight = 1;
    if (i < PURCHASE_LIMITS[0]) weight = PURCHASE_WEIGHTS[0];
    else weight = PURCHASE_WEIGHTS[1];

    for (let w = 0; w < weight; w++) {
      parts.push(text);
    }
  }

  const text = parts.join('\n').replace(/\s+/g, ' ').trim().slice(0, MAX_SOURCE_CHARS);

  const summary: InterestSignalSummary = {
    source: 'favorites_and_purchases',
    favorite_count: favorites.length,
    purchase_count: purchases.length,
    favorite_limits: FAVORITE_LIMITS,
    purchase_limits: PURCHASE_LIMITS,
    favorite_weights: FAVORITE_WEIGHTS,
    purchase_weights: PURCHASE_WEIGHTS,
  };

  return { text, summary };
}

// ─── 任务管理 ──────────────────────────────────────────────────────────

export async function enqueueUserInterestTask(userId: number): Promise<void> {
  try {
    // 检查是否已有 active 任务
    const existing = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
      `SELECT id FROM "UserInterestEmbeddingTask"
       WHERE "userId" = $1 AND "status" IN ('pending', 'processing')
       LIMIT 1`,
      userId,
    );

    if (existing.length > 0) {
      // 已有 pending/processing 任务，不重复入队
      return;
    }

    const notBefore = new Date(Date.now() + NOT_BEFORE_DELAY_MS);

    await prisma.$executeRawUnsafe(
      `INSERT INTO "UserInterestEmbeddingTask" ("userId", "status", "notBefore")
       VALUES ($1, 'pending', $2)
       ON CONFLICT DO NOTHING`,
      userId,
      notBefore,
    );
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to enqueue user interest task');
  }
}

// ─── 调度处理 ──────────────────────────────────────────────────────────

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let processingRunning = false;

export function startUserInterestScheduler(): void {
  if (schedulerTimer !== null) return;

  logger.info('Starting user interest embedding scheduler (5s interval)');

  schedulerTimer = setInterval(() => {
    void processUserInterestTasks();
  }, 5000);
}

export function stopUserInterestScheduler(): void {
  if (schedulerTimer !== null) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    logger.info('Stopped user interest embedding scheduler');
  }
}

export async function processUserInterestTasks(): Promise<void> {
  if (processingRunning) return;
  processingRunning = true;

  try {
    const { GLM_EMBEDDING_CONFIG } = await import('../../../config/env');
    if (!GLM_EMBEDDING_CONFIG.enabled) {
      return;
    }

    // FOR UPDATE SKIP LOCKED 领取到期任务
    const tasks = await prisma.$queryRawUnsafe<
      Array<{ id: number; userId: number; attempts: number }>
    >(
      `UPDATE "UserInterestEmbeddingTask"
       SET "status" = 'processing',
           "lockedAt" = NOW(),
           "leaseUntil" = NOW() + INTERVAL '${LEASE_SECONDS} seconds',
           "attempts" = "attempts" + 1,
           "updatedAt" = NOW()
       WHERE id IN (
         SELECT id FROM "UserInterestEmbeddingTask"
         WHERE "status" = 'pending'
           AND ("notBefore" IS NULL OR "notBefore" <= NOW())
         ORDER BY "createdAt" ASC
         LIMIT ${BATCH_SIZE}
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, "userId", "attempts"`,
    );

    if (tasks.length === 0) return;

    logger.info({ count: tasks.length }, 'Processing user interest embedding tasks');

    for (const task of tasks) {
      try {
        const { text, summary } = await buildUserInterestText(task.userId);

        if (text.length === 0) {
          // 无信号：删除旧向量，标记 done
          await prisma.$executeRawUnsafe(
            `DELETE FROM "UserInterestEmbedding" WHERE "userId" = $1`,
            task.userId,
          );
          await markTaskDone(task.id);
          continue;
        }

        const contentHash = computeContentHash('embedding-3', 1024, text);

        // contentHash 未变化 → 跳过
        const existing = await prisma.$queryRawUnsafe<
          Array<{ contentHash: string }>
        >(
          `SELECT "contentHash" FROM "UserInterestEmbedding" WHERE "userId" = $1`,
          task.userId,
        );
        if (existing.length > 0 && existing[0]!.contentHash === contentHash) {
          await markTaskDone(task.id);
          continue;
        }

        // 调用 embedding
        const embeddingResult = await generateEmbedding(text);
        if (!embeddingResult.ok) {
          await handleTaskFailure(task.id, task.userId, task.attempts, 'embedding_api_failed');
          continue;
        }

        const embedding = embeddingResult.value.embeddings[0]!;
        const vectorLiteral = `[${embedding.join(',')}]`;

        await prisma.$executeRawUnsafe(
          `INSERT INTO "UserInterestEmbedding" ("userId", "embedding", "modelName", "dimensions", "contentHash", "sourceText", "signalSummary", "updatedAt")
           VALUES ($1, $2::vector, 'embedding-3', 1024, $3, $4, $5::jsonb, NOW())
           ON CONFLICT ("userId") DO UPDATE SET
             "embedding" = EXCLUDED."embedding",
             "modelName" = EXCLUDED."modelName",
             "dimensions" = EXCLUDED."dimensions",
             "contentHash" = EXCLUDED."contentHash",
             "sourceText" = EXCLUDED."sourceText",
             "signalSummary" = EXCLUDED."signalSummary",
             "updatedAt" = EXCLUDED."updatedAt"`,
          task.userId,
          vectorLiteral,
          contentHash,
          text,
          JSON.stringify(summary),
        );

        await markTaskDone(task.id);
      } catch (err) {
        logger.warn({ err, userId: task.userId }, 'Failed to process user interest task');
        await handleTaskFailure(task.id, task.userId, task.attempts, 'processing_failed');
      }
    }
  } catch (err) {
    logger.warn({ err }, 'User interest scheduler iteration failed');
  } finally {
    processingRunning = false;
  }
}

// ─── 内部辅助 ──────────────────────────────────────────────────────────

async function markTaskDone(taskId: number): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE "UserInterestEmbeddingTask" SET "status" = 'done', "lastError" = NULL, "updatedAt" = NOW() WHERE id = $1`,
    taskId,
  );
}

async function handleTaskFailure(
  taskId: number,
  userId: number,
  attempts: number,
  error: string,
): Promise<void> {
  if (attempts >= MAX_ATTEMPTS) {
    await prisma.$executeRawUnsafe(
      `UPDATE "UserInterestEmbeddingTask" SET "status" = 'failed', "lastError" = $2, "updatedAt" = NOW() WHERE id = $1`,
      taskId,
      error,
    );
    logger.warn({ userId, attempts, error }, 'User interest task exhausted retries');
    return;
  }

  const backoffSec = BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? 1800;

  await prisma.$executeRawUnsafe(
    `UPDATE "UserInterestEmbeddingTask"
     SET "status" = 'pending',
         "lastError" = $2,
         "leaseUntil" = NOW() + INTERVAL '${backoffSec} seconds',
         "updatedAt" = NOW()
     WHERE id = $1`,
    taskId,
    error,
  );

  logger.warn({ userId, attempts, backoffSec, error }, 'User interest task will retry after backoff');
}
