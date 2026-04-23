import type { Result } from './result';

export type UserRole = 'admin' | 'user';

// ─── Branded ID types ────────────────────────────────────────────────
// Per CLAUDE.md: 对不同种类的 ID 使用 branded types，避免把 UserId 当 ItemId 传。

declare const brand: unique symbol;
type Brand<T, B> = T & { readonly [brand]: B };

export type AdminId = Brand<number, 'AdminId'>;
export type UserId = Brand<number, 'UserId'>;
export type ItemId = Brand<number, 'ItemId'>;
export type OrderId = Brand<number, 'OrderId'>;
export type PunishmentId = Brand<number, 'PunishmentId'>;
export type OperationLogId = Brand<number, 'OperationLogId'>;

// ─── Parsers from path params ────────────────────────────────────────
// 约定：path 里传进来都是 string；解析失败统一返回 'invalid_params'。
// TODO: 实现时要点
// 1) 用 Number.parseInt(raw, 10) 而不是 Number()（空串 / '1.5' 都要拒绝）
// 2) Number.isSafeInteger + > 0 校验
// 3) 通过校验后用 `as XxxId` cast 回 branded 类型

export function parseAdminId(raw: string): Result<AdminId, 'invalid_params'> {
  void raw;
  // TODO
  throw new Error('unimplemented');
}

export function parseUserId(raw: string): Result<UserId, 'invalid_params'> {
  void raw;
  // TODO
  throw new Error('unimplemented');
}

export function parseItemId(raw: string): Result<ItemId, 'invalid_params'> {
  void raw;
  // TODO
  throw new Error('unimplemented');
}

export function parseOrderId(raw: string): Result<OrderId, 'invalid_params'> {
  void raw;
  // TODO
  throw new Error('unimplemented');
}
