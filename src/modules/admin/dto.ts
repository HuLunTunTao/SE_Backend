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

// 撤销邮箱验证(调试用):置空 email + emailVerifiedAt 后返回当前值(均为 null)。
export interface UserEmailUnverifyResultDto {
  user_id: number;
  email: string | null;
  email_verified_at: number | null;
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
  category: string;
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
  escrow_status?: string | null; // 托管状态, 仅 escrowed/shipped/disputed 时有值
}

export interface OrderDetailDto extends OrderListItemDto {
  end_reason: string | null;
  closed_by_admin_id: number | null;
  escrow_amount?: string | null; // 托管金额
  buyer_nickname?: string;
  seller_nickname?: string;
}

// ─── Statistics ──────────────────────────────────────────────────────

export interface OverviewStatsDto {
  new_users: number;
  new_items: number;
  completed_orders: number;
  gmv: string; // "18.50" 格式
  active_users: number; // 登录活跃:lastLoginAt 落在区间的用户数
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

export type OperationTargetType =
  | 'admin'
  | 'user'
  | 'item'
  | 'order'
  | 'report'
  | 'appeal'
  | 'review'
  | 'image'
  | 'conversation'
  | 'message'
  | 'banned_keyword'
  | 'category'
  | 'wallet'
  | 'ai_provider';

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

// ─── Wallet management ──────────────────────────────────────────────

export type WalletTransactionType = 'payment_hold' | 'settlement' | 'refund' | 'admin_adjust';

export type WalletStatus = 'active' | 'frozen';

export interface WalletBalanceDto {
  available_balance: string;
  frozen_balance: string;
  status: WalletStatus;
}

export interface WalletListItemDto {
  user_id: number;
  nickname: string;
  available_balance: string;
  frozen_balance: string;
  status: string;
  updated_at: number;
}

export interface WalletDetailDto extends WalletListItemDto {
  created_at: number;
}

export interface WalletAdjustResultDto {
  previous_balance: string;
  new_balance: string;
  adjust_amount: string;
}

export interface WalletTransactionDto {
  transaction_id: number;
  type: WalletTransactionType;
  amount: string;
  balance_after: string;
  reason: string | null;
  order_id: number | null;
  created_at: number;
}

/** Global transaction list item — adds user_id for cross-user views */
export interface GlobalTransactionDto extends WalletTransactionDto {
  user_id: number;
}

// ─── Conversations ─────────────────────────────────────────────────

export interface ConversationListItemDto {
  conversation_id: number;
  order_id: number;
  buyer_id: number;
  seller_id: number;
  message_count: number;
  status: string;
  created_at: number;
}

export interface ConversationMessageDto {
  message_id: number;
  sender_type: 'buyer' | 'seller';
  sender_id: number;
  content: string | null;
  hidden: boolean;
  created_at: number;
}

// ─── Reviews ───────────────────────────────────────────────────────

export interface ReviewListItemDto {
  review_id: number;
  order_id: number;
  item_id: number;
  item_name: string;
  reviewer_id: number;
  reviewer_nickname: string;
  description_score: number;
  communication_score: number;
  fulfillment_score: number;
  content: string;
  hidden: boolean;
  hidden_by_admin_id: number | null;
  created_at: number;
}

// ─── Images ────────────────────────────────────────────────────────

export type ImageStatusWire = 'normal' | 'deleted';

export interface ImageListItemDto {
  image_id: number;
  filename: string;
  mime_type: string;
  size: number;
  uploader_id: number;
  status: ImageStatusWire;
  ref_count: number;
  created_at: number;
}

// ─── Admins ────────────────────────────────────────────────────────

export interface AdminListItemDto {
  admin_id: number;
  username: string;
  created_at: number;
  last_login_at: number | null;
}

// ─── Categories ────────────────────────────────────────────────────

export interface CategoryDto {
  category_id: number;
  name: string;
  parent_id: number | null;
  sort_order: number;
}

// ─── Banned keywords ───────────────────────────────────────────────

export interface BannedKeywordDto {
  keyword_id: number;
  keyword: string;
  created_at: number;
}

// ─── Roles (placeholder) ───────────────────────────────────────────

export interface RoleDto {
  role_id: number;
  name: string;
  permissions: string[];
}

// ─── Log export ────────────────────────────────────────────────────

export type ExportFormat = 'csv' | 'json';

// ─── AI Conversations (审计) ────────────────────────────────────────

export interface AiConversationListItemDto {
  conversation_id: number;
  user_id: number;
  user_nickname: string;
  title: string;
  status: string;
  message_count: number;
  last_message_at: number;
  created_at: number;
}

export interface AiConversationMessageDto {
  message_id: number;
  role: 'user' | 'assistant';
  content_markdown: string;
  status: string;
  retrieved_item_ids: number[];
  error_code: string | null;
  created_at: number;
}

export interface AiAgentRunSummaryDto {
  run_id: number;
  assistant_message_id: number;
  status: string;
  model_name: string | null;
  model_call_count: number;
  tool_call_count: number;
  stop_reason: string | null;
  started_at: number | null;
  completed_at: number | null;
}

export interface AiToolExecutionDto {
  tool_execution_id: number;
  tool_call_id: string;
  tool_name: string;
  arguments_json: unknown;
  status: string;
  result_summary_json: unknown;
  duration_ms: number | null;
}
