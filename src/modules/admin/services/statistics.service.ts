/* eslint-disable @typescript-eslint/require-await -- skeleton: 实现时会 await prisma */
import type { Result } from '../../../utils/result';
import type { OverviewStatsDto, TrendPointDto, CategoryStatDto } from '../dto';

// 加分项。可以先把 handler 接起来、service 返回 mock 数据；后面再补真实现。
// 这部分都先不做，打算创新一个微服务，这部分用Rust写，这里直接调Rust微服务的HTTP API就行了。

export interface StatsRange {
  /** Unix seconds, inclusive. */
  startTs: number;
  /** Unix seconds, inclusive. */
  endTs: number;
}

export async function getOverviewStats(
  range: StatsRange,
): Promise<Result<OverviewStatsDto, 'invalid_params' | 'internal_error'>> {
  void range;
  // TODO
  // 1) 校验 startTs <= endTs，否则 invalid_params
  // 2) 四个独立聚合 Promise.all：
  //    - new_users:        count User where createdAt in range
  //    - new_items:        count Item where createdAt in range
  //    - completed_orders: count Order where status='completed' AND createdAt in range（或 completedAt）
  //    - gmv:              sum(Order.price) 同上
  throw new Error('unimplemented');
}

export type TrendMetric = 'new_users' | 'new_items' | 'completed_orders' | 'gmv';
export type TrendGranularity = 'day' | 'week' | 'month';

export interface TrendsQuery extends StatsRange {
  metric: TrendMetric;
  granularity: TrendGranularity;
}

export async function getTrends(
  q: TrendsQuery,
): Promise<Result<TrendPointDto[], 'invalid_params' | 'internal_error'>> {
  void q;
  // TODO
  // Prisma 没有原生 date_trunc，一般用 $queryRaw。示例 shape：
  //   SELECT date_trunc($1, "createdAt") AS bucket, COUNT(*)::int AS value
  //   FROM "User" WHERE "createdAt" BETWEEN $2 AND $3
  //   GROUP BY bucket ORDER BY bucket;
  // 1) metric → 选表 / 选聚合函数
  // 2) granularity → date_trunc 的 unit ('day' | 'week' | 'month')
  // 3) 结果可能有空档：如果前端需要连续时间轴，要在应用层填零。先不填，交给前端也行。
  throw new Error('unimplemented');
}

export interface HotCategoriesQuery extends StatsRange {
  limit: number;
}

export async function getHotCategories(
  q: HotCategoriesQuery,
): Promise<Result<CategoryStatDto[], 'invalid_params' | 'internal_error'>> {
  void q;
  // TODO
  // 1) limit 夹到 [1, 50] 之类
  // 2) 按 category group by，count(item) + sum(order.price where order.status='completed')
  // 3) order by item_count desc 或 gmv desc —— 接口文档没定，默认 item_count
  throw new Error('unimplemented');
}
