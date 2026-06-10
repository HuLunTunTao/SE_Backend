export type UserRole = 'admin' | 'user' | 'guest';

// ─── Branded ID types ────────────────────────────────────────────────
// Per CLAUDE.md: 对不同种类的 ID 使用 branded types，避免把 UserId 当 ItemId 传。
// 因为 Elysia 的 t.Numeric() 已经在路由边界负责 string → number + 校验，

declare const brand: unique symbol;
type Brand<T, B> = T & { readonly [brand]: B };

export type AdminId = Brand<number, 'AdminId'>;
export type UserId = Brand<number, 'UserId'>;
export type ItemId = Brand<number, 'ItemId'>;
export type OrderId = Brand<number, 'OrderId'>;
export type PunishmentId = Brand<number, 'PunishmentId'>;
export type OperationLogId = Brand<number, 'OperationLogId'>;
export type ImageId = Brand<number, 'ImageId'>;
export type ReportId = Brand<number, 'ReportId'>;
export type AppealId = Brand<number, 'AppealId'>;
export type ConversationId = Brand<number, 'ConversationId'>;
export type MessageId = Brand<number, 'MessageId'>;
export type ReviewId = Brand<number, 'ReviewId'>;
export type CategoryId = Brand<number, 'CategoryId'>;
export type BannedKeywordId = Brand<number, 'BannedKeywordId'>;
