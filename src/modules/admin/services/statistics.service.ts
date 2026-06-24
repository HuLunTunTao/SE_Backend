import type { Result } from '../../../utils/result';
import type { OverviewStatsDto, TrendPointDto, CategoryStatDto } from '../dto';
import { prisma } from '../../../database/db-client';
import { Prisma } from '../../../database/schema/client';
import { fromUnixSeconds, toUnixSeconds } from '../../../utils/time';
import { logger } from '../../../utils/logger';
import { serializeAmount } from '../../../utils/amount';

// 注意：GMV 走 Order → Item.price（Order 表无 price 列）。
// 若 Item.price 在售出后被编辑，历史 GMV 会随之变化；本期不做价格快照。

const MAX_RANGE_SECONDS = 366 * 24 * 60 * 60;
const HOT_CATEGORIES_LIMIT_MIN = 1;
const HOT_CATEGORIES_LIMIT_MAX = 50;

export interface StatsRange {
  /** Unix seconds, inclusive. */
  startTs: number;
  /** Unix seconds, inclusive. */
  endTs: number;
}

export type TrendMetric = 'new_users' | 'new_items' | 'completed_orders' | 'gmv' | 'active_users';
export type TrendGranularity = 'day' | 'week' | 'month';

export interface TrendsQuery extends StatsRange {
  metric: TrendMetric;
  granularity: TrendGranularity;
}

export interface HotCategoriesQuery extends StatsRange {
  limit: number;
}

export async function getOverviewStats(
  range: StatsRange,
): Promise<Result<OverviewStatsDto, 'invalid_params' | 'internal_error'>> {
  const validation = validateStatsRange(range);
  if (!validation.ok) {
    return validation;
  }
  const { gte, lte } = validation.value;

  try {
    const [newUsers, newItems, completedOrders, gmvOrders, activeUsers] = await Promise.all([
      prisma.user.count({ where: { createdAt: { gte, lte } } }),
      prisma.item.count({ where: { createdAt: { gte, lte } } }),
      prisma.order.count({
        where: { status: 'completed', createdAt: { gte, lte } },
      }),
      prisma.order.findMany({
        where: { status: 'completed', createdAt: { gte, lte } },
        select: { item: { select: { price: true } } },
      }),
      // 用户活跃 = 最近登录时间落在区间的用户数(登录活跃口径)
      prisma.user.count({ where: { lastLoginAt: { gte, lte } } }),
    ]);

    const gmv = gmvOrders.reduce((sum, order) => sum + order.item.price, 0);

    return {
      ok: true,
      value: {
        new_users: newUsers,
        new_items: newItems,
        completed_orders: completedOrders,
        gmv: serializeAmount(gmv),
        active_users: activeUsers,
      },
    };
  } catch (err) {
    logger.error({ err }, 'getOverviewStats failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function getTrends(
  q: TrendsQuery,
): Promise<Result<TrendPointDto[], 'invalid_params' | 'internal_error'>> {
  const validation = validateStatsRange(q);
  if (!validation.ok) {
    return validation;
  }
  const { gte, lte } = validation.value;

  try {
    const rows = await runTrendQuery(q.metric, q.granularity, gte, lte);
    // 不填空桶；前端如需连续时间轴自行补 0。
    return { ok: true, value: rows };
  } catch (err) {
    logger.error({ err, metric: q.metric, granularity: q.granularity }, 'getTrends failed');
    return { ok: false, error: 'internal_error' };
  }
}

export async function getHotCategories(
  q: HotCategoriesQuery,
): Promise<Result<CategoryStatDto[], 'invalid_params' | 'internal_error'>> {
  const validation = validateStatsRange(q);
  if (!validation.ok) {
    return validation;
  }
  const { gte, lte } = validation.value;

  const limit = clampLimit(q.limit);

  try {
    const rows = await prisma.$queryRaw<
      { category: string; item_count: bigint; gmv: number | null }[]
    >(Prisma.sql`
      SELECT
        i."category" AS "category",
        COUNT(*)::bigint AS "item_count",
        COALESCE(
          SUM(
            CASE
              WHEN o."status" = 'completed' AND o."createdAt" BETWEEN ${gte} AND ${lte}
              THEN i."price"
              ELSE 0
            END
          ),
          0
        ) AS "gmv"
      FROM "Item" i
      LEFT JOIN "Order" o ON o."itemId" = i."id"
      WHERE i."createdAt" BETWEEN ${gte} AND ${lte}
      GROUP BY i."category"
      ORDER BY "item_count" DESC
      LIMIT ${limit}
    `);

    return {
      ok: true,
      value: rows.map((row) => ({
        category: row.category,
        item_count: Number(row.item_count),
        gmv: serializeAmount(row.gmv ?? 0),
      })),
    };
  } catch (err) {
    logger.error({ err }, 'getHotCategories failed');
    return { ok: false, error: 'internal_error' };
  }
}

// ─── helpers ────────────────────────────────────────────────────────

function validateStatsRange(range: StatsRange): Result<{ gte: Date; lte: Date }, 'invalid_params'> {
  if (
    !Number.isFinite(range.startTs) ||
    !Number.isFinite(range.endTs) ||
    range.startTs < 0 ||
    range.endTs < 0
  ) {
    return { ok: false, error: 'invalid_params' };
  }
  if (range.startTs > range.endTs) {
    return { ok: false, error: 'invalid_params' };
  }
  if (range.endTs - range.startTs > MAX_RANGE_SECONDS) {
    return { ok: false, error: 'invalid_params' };
  }
  return {
    ok: true,
    value: { gte: fromUnixSeconds(range.startTs), lte: fromUnixSeconds(range.endTs) },
  };
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) {
    return HOT_CATEGORIES_LIMIT_MAX;
  }
  const truncated = Math.trunc(limit);
  if (truncated < HOT_CATEGORIES_LIMIT_MIN) {
    return HOT_CATEGORIES_LIMIT_MIN;
  }
  if (truncated > HOT_CATEGORIES_LIMIT_MAX) {
    return HOT_CATEGORIES_LIMIT_MAX;
  }
  return truncated;
}

async function runTrendQuery(
  metric: TrendMetric,
  granularity: TrendGranularity,
  gte: Date,
  lte: Date,
): Promise<TrendPointDto[]> {
  const unit = granularityToUnit(granularity);

  if (metric === 'gmv') {
    const rows = await prisma.$queryRaw<{ bucket: Date; value: number | null }[]>(
      Prisma.sql`
        SELECT
          date_trunc(${unit}, o."createdAt") AS "bucket",
          COALESCE(SUM(i."price"), 0) AS "value"
        FROM "Order" o
        JOIN "Item" i ON i."id" = o."itemId"
        WHERE o."status" = 'completed'
          AND o."createdAt" BETWEEN ${gte} AND ${lte}
        GROUP BY "bucket"
        ORDER BY "bucket"
      `,
    );
    return rows.map((row) => ({
      ts: toUnixSeconds(row.bucket),
      value: row.value === null ? 0 : Number(row.value),
    }));
  }

  if (metric === 'active_users') {
    // 登录活跃:每个 User 仅一条 lastLoginAt,按区间分桶 COUNT(*) 即去重活跃用户数。
    const rows = await prisma.$queryRaw<{ bucket: Date; value: bigint }[]>(
      Prisma.sql`
        SELECT
          date_trunc(${unit}, "lastLoginAt") AS "bucket",
          COUNT(*)::bigint AS "value"
        FROM "User"
        WHERE "lastLoginAt" BETWEEN ${gte} AND ${lte}
        GROUP BY "bucket"
        ORDER BY "bucket"
      `,
    );
    return rows.map((row) => ({
      ts: toUnixSeconds(row.bucket),
      value: Number(row.value),
    }));
  }

  const { table, extraWhere } = trendTableFor(metric);
  const rows = await prisma.$queryRaw<{ bucket: Date; value: bigint }[]>(
    Prisma.sql`
      SELECT
        date_trunc(${unit}, "createdAt") AS "bucket",
        COUNT(*)::bigint AS "value"
      FROM ${table}
      WHERE "createdAt" BETWEEN ${gte} AND ${lte}
      ${extraWhere}
      GROUP BY "bucket"
      ORDER BY "bucket"
    `,
  );
  return rows.map((row) => ({
    ts: toUnixSeconds(row.bucket),
    value: Number(row.value),
  }));
}

function trendTableFor(metric: Exclude<TrendMetric, 'gmv' | 'active_users'>): {
  table: Prisma.Sql;
  extraWhere: Prisma.Sql;
} {
  switch (metric) {
    case 'new_users':
      return { table: Prisma.sql`"User"`, extraWhere: Prisma.empty };
    case 'new_items':
      return { table: Prisma.sql`"Item"`, extraWhere: Prisma.empty };
    case 'completed_orders':
      return {
        table: Prisma.sql`"Order"`,
        extraWhere: Prisma.sql`AND "status" = 'completed'`,
      };
  }
}

function granularityToUnit(granularity: TrendGranularity): string {
  switch (granularity) {
    case 'day':
      return 'day';
    case 'week':
      return 'week';
    case 'month':
      return 'month';
  }
}
