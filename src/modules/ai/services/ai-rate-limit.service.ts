// AI 限流 —— PostgreSQL 桶，每次创建 run 前检查
//
// spec 第 12.2 节：每分钟 5 次，每天 100 次

import { prisma } from '../../../database/db-client';

const MINUTE_LIMIT = 5;
const DAY_LIMIT = 100;

// ─── 公开 API ────────────────────────────────────────────────────────────

export async function checkRateLimit(
  userId: number,
): Promise<{ ok: true } | { ok: false; error: 'rate_limited' }> {
  const now = new Date();
  const minuteStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    0,
    0,
  );
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);

  try {
    // Minute bucket upsert
    await prisma.$executeRawUnsafe(
      `INSERT INTO "AiRateLimitBucket" ("userId", "bucketType", "bucketStart", "requestCount", "updatedAt")
       VALUES ($1, 'minute', $2, 1, NOW())
       ON CONFLICT ("userId", "bucketType", "bucketStart")
       DO UPDATE SET "requestCount" = "AiRateLimitBucket"."requestCount" + 1, "updatedAt" = NOW()`,
      userId,
      minuteStart,
    );

    // Day bucket upsert
    await prisma.$executeRawUnsafe(
      `INSERT INTO "AiRateLimitBucket" ("userId", "bucketType", "bucketStart", "requestCount", "updatedAt")
       VALUES ($1, 'day', $2, 1, NOW())
       ON CONFLICT ("userId", "bucketType", "bucketStart")
       DO UPDATE SET "requestCount" = "AiRateLimitBucket"."requestCount" + 1, "updatedAt" = NOW()`,
      userId,
      dayStart,
    );

    // Read back to check limits
    const counts = await prisma.$queryRawUnsafe<
      Array<{ bucketType: string; requestCount: number }>
    >(
      `SELECT "bucketType", "requestCount" FROM "AiRateLimitBucket"
       WHERE "userId" = $1 AND "bucketStart" IN ($2, $3)`,
      userId,
      minuteStart,
      dayStart,
    );

    for (const row of counts) {
      if (row.bucketType === 'minute' && row.requestCount > MINUTE_LIMIT) {
        return { ok: false, error: 'rate_limited' };
      }
      if (row.bucketType === 'day' && row.requestCount > DAY_LIMIT) {
        return { ok: false, error: 'rate_limited' };
      }
    }

    return { ok: true };
  } catch {
    // 限流故障级放行：不因限流系统异常阻塞用户
    return { ok: true };
  }
}
