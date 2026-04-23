// Unix 时间戳工具。接口文档统一使用秒级 UTC 整数。

/**
 * Date → Unix seconds (UTC)，向下取整。
 */
export function toUnixSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

/**
 * Unix seconds → Date。
 */
export function fromUnixSeconds(seconds: number): Date {
  return new Date(seconds * 1000);
}

/**
 * 当前 Unix 秒级时间戳。
 */
export function nowUnixSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * 基于当前时刻偏移 N 天，返回 Unix 秒。
 * 用于 ban 业务中计算 bannedUntil。duration = -1 由调用方处理为 null，不走这里。
 */
export function unixSecondsFromNow(days: number): number {
  return Math.floor(Date.now() / 1000) + days * 86400;
}
