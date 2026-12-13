/**
 * 前端期望的响应字段集合。
 *
 * 每个 shape 对应一个 API 端点，列出前端类型中声明的字段名。
 * 契约测试使用这些 shape 验证后端 DTO 是否包含了前端需要的一切。
 *
 * 维护规则：后端 DTO 增删字段 = 必须同步更新此文件。
 */

/** GET /user/profile → UserProfileDto (后端返回，不含前端 converter 计算字段) */
export const USER_PROFILE_SHAPE = [
  'user_id',
  'nickname',
  'avatar',
  'contact',
  'email',
  'email_verified',
  'status',
  'banned_reason',
  'banned_until',
  'created_at',
  'last_login_at',
] as const;

/** GET /user/items (browse) → BuyerItemListItemDto (后端 DTO 字段) */
export const ITEM_SUMMARY_SHAPE = [
  'item_id',
  'seller_id',
  'seller_nickname',
  'name',
  'category',
  'condition',
  'price',
  'trade_locations',
  'cover_image',
  'status',
  'created_at',
] as const;

/** GET /user/my/items/:id → MyItemDetailDto (后端 DTO 字段) */
export const ITEM_DETAIL_SHAPE = [
  'item_id',
  'name',
  'category',
  'condition',
  'price',
  'description',
  'images',
  'image_ids',
  'trade_locations',
  'status',
  'off_shelf_reason',
  'off_shelf_previous_status',
  'reviewed_by_admin_id',
  'template_fields',
  'custom_fields',
  'created_at',
  'updated_at',
] as const;

/** GET /user/wallet → WalletBalance (前端 models.ts) */
export const WALLET_BALANCE_SHAPE = ['available_balance', 'frozen_balance', 'status'] as const;

/** GET /user/notifications → SystemNotificationDto (后端 DTO 字段) */
export const SYSTEM_NOTIFICATION_SHAPE = [
  'notification_id',
  'event',
  'content',
  'item_id',
  'is_read',
  'created_at',
] as const;

// TODO: 按需添加 order / admin 端点 shape 并编写对应契约测试
// 当前已覆盖：GET /user/profile · GET /user/items · GET /user/my/items/:id · GET /user/wallet

/**
 * 校验 object 包含 shape 中的所有字段。
 * 返回缺失字段列表；空数组表示全部通过。
 */
export function missingFields(obj: Record<string, unknown>, shape: readonly string[]): string[] {
  return shape.filter((field) => !(field in obj));
}
