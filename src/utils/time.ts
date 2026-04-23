// Unix 时间戳工具。接口文档统一使用秒级 UTC 整数。

/**
 * Date → Unix seconds (UTC)，向下取整。
 * TODO: Math.floor(date.getTime() / 1000)
 */
export function toUnixSeconds(date: Date): number {
  void date;
  // TODO
  throw new Error('unimplemented');
}

/**
 * Unix seconds → Date。
 * TODO: new Date(seconds * 1000)
 */
export function fromUnixSeconds(seconds: number): Date {
  void seconds;
  // TODO
  throw new Error('unimplemented');
}

/**
 * 当前 Unix 秒级时间戳。
 * TODO: toUnixSeconds(new Date())
 */
export function nowUnixSeconds(): number {
  // TODO
  throw new Error('unimplemented');
}

/**
 * 基于当前时刻偏移 N 天，返回 Unix 秒。
 * 用于 ban 业务中计算 bannedUntil。duration = -1 由调用方处理为 null，不走这里。
 * TODO: Date.now() + days * 86400 * 1000
 */
export function unixSecondsFromNow(days: number): number {
  void days;
  // TODO
  throw new Error('unimplemented');
}
