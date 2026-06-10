// Admin 模块返回给前端的 DTO 形状定义。
// 字段名故意使用 snake_case —— 这是对外 API 契约，见 docs/接口文档.md。
// ESLint 的 naming-convention 对 property 不做限制，所以这里可以直接用 snake_case。

import type { Prisma } from '../../database/schema/client';

export interface AdminProfileDto {
  admin_id: number;
  username: string;
  created_at: number;
  last_login_at: number | null;
}

export interface AdminLoginDataDto {
  jwt: string;
  expires_in: number;
}

export interface AdminCreatedDto {
  admin_id: number;
  username: string;
  created_at: number;
}

// ─── User management ─────────────────────────────────────────────────

export type UserStatus = 'active' | 'banned';

export interface UserListItemDto {
  user_id: number;
  nickname: string;
  status: UserStatus;
  created_at: number;
}

export interface UserDetailDto {
  user_id: number;
  open_id: string;
  nickname: string;
  avatar: string | null;
  contact: string | null;
  status: UserStatus;
  banned_reason: string | null;
  banned_until: number | null;
  created_at: number;
  on_sale_amount: number; // item count
  sold_amount: number; // item count
  total_sales: string; // "18.50" 格式
  last_login_at: number | null;
  updated_at: number | null;
}

export interface UserBanResultDto {
  user_id: number;
  status: 'banned';
  banned_until: number | null;
}

export interface UserUnbanResultDto {
  user_id: number;
  status: 'active';
}

export interface PunishmentDto {
  punishment_id: number;
  reason: string;
  duration: number;
  created_at: number;
}

// ─── Item moderation ─────────────────────────────────────────────────

export type ItemStatus =
  | 'on_sale'
  | 'reserved'
  | 'trading'
  | 'sold'
  | 'off_shelf'
  | 'pending_review'
  | 'rejected';

export interface ItemListItemDto {
  item_id: number;
  name: string;
  status: ItemStatus;
  price: string; // "18.50" 格式
  created_at: number;
}

export interface ItemDetailDto extends ItemListItemDto {
  seller_id: number;
  category: string;
  description: string;
  images: string[];
  condition: string;
  reviewed_by_admin_id: number | null;
}

// ─── Orders ──────────────────────────────────────────────────────────

export type OrderStatus =
  | 'pending_payment'
  | 'escrowed'
  | 'shipped'
  | 'disputed'
  | 'completed'
  | 'cancelled'
  | 'refunded'
  | 'closed';
export type OrderRole = 'buyer' | 'seller';

export interface UserOrderListItemDto {
  order_id: number;
  item_id: number;
  item_name: string;
  role: OrderRole;
  status: OrderStatus;
  price: string; // "18.50" 格式
  created_at: number;
}

export interface OrderListItemDto {
  order_id: number;
  item_id: number;
  item_name: string;
  buyer_id: number;
  seller_id: number;
  status: OrderStatus;
  price: string; // "18.50" 格式
  created_at: number;
}

export interface OrderDetailDto extends OrderListItemDto {
  end_reason: string | null;
  closed_by_admin_id: number | null;
}

// ─── Statistics ──────────────────────────────────────────────────────

export interface OverviewStatsDto {
  new_users: number;
  new_items: number;
  completed_orders: number;
  gmv: string; // "18.50" 格式
}

export interface TrendPointDto {
  ts: number; // bucket 起始 Unix 秒
  value: number;
}

export interface CategoryStatDto {
  category: string;
  item_count: number;
  gmv: string; // "18.50" 格式
}

// ─── Operation logs ──────────────────────────────────────────────────

export type OperationTargetType = 'admin' | 'user' | 'item' | 'order' | 'report' | 'appeal';

export interface OperationLogDto {
  log_id: number;
  admin_id: number;
  operation: string;
  target_type: OperationTargetType;
  target_id: number;
  meta: Prisma.JsonValue;
  created_at: number;
}

// ─── Reports ─────────────────────────────────────────────────────────

export type ReportStatus = 'pending' | 'accepted' | 'rejected';

export interface ReportListItemDto {
  report_id: number;
  item_id: number;
  item_name: string;
  reporter_id: number;
  reporter_nickname: string;
  reason: string;
  status: ReportStatus;
  created_at: number;
}

export interface ReportDetailDto extends ReportListItemDto {
  handled_by_admin_id: number | null;
  handled_at: number | null;
  admin_note: string | null;
  updated_at: number;
}

// ─── Verification appeals ───────────────────────────────────────────

export type AppealStatus = 'pending' | 'approved' | 'rejected';

export interface AppealListItemDto {
  appeal_id: number;
  user_id: number;
  user_nickname: string;
  email: string;
  status: AppealStatus;
  created_at: number;
}

export interface AppealDetailDto extends AppealListItemDto {
  description: string;
  evidence_image_ids: number[];
  evidence_images: string[];
  handled_by_admin_id: number | null;
  handled_at: number | null;
  admin_note: string | null;
  updated_at: number;
}
