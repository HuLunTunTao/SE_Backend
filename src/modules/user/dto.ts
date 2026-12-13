// User 模块返回给小程序前端的 DTO 形状定义。
// 字段名沿用 snake_case —— 对外 API 契约，见 docs/接口文档.md 第 2.7 节。

import type { ItemStatus, OrderStatus, UserStatus } from '../admin/dto';
// ItemCondition 从 Prisma 生成的枚举导入，避免与 schema.prisma 漂移
import type { ItemCondition } from '../../database/schema/enums';

// 复用 admin 模块对枚举的字面量声明，保证 user/admin 两侧不漂移。
export type { ItemStatus, OrderStatus, UserStatus };
export type { ItemCondition };

export type WalletStatus = 'active' | 'frozen';

export type ItemBrowseSort = 'newest' | 'price_asc' | 'price_desc';
export type ItemTradeLocation =
  | 'east_campus'
  | 'west_campus'
  | 'online'
  | 'peili'
  | 'yantai'
  | 'sanya'
  | 'other';

export type MyItemStatusFilter = ItemStatus | 'all';
export type MyOrderRoleFilter = 'buyer' | 'seller' | 'all';
export type MyOrderStatusFilter = OrderStatus | 'all';

// ─── 认证 / 资料 ─────────────────────────────────────────────────────

export interface UserProfileDto {
  user_id: number;
  nickname: string;
  avatar: string | null;
  contact: string | null;
  email: string | null;
  email_verified: boolean;
  status: UserStatus;
  banned_reason: string | null;
  banned_until: number | null;
  created_at: number;
  last_login_at: number | null;
}

export interface UserProfileUpdateInput {
  nickname?: string;
  avatar_image_id?: number | null;
  contact?: string | null;
}

export interface UserProfileUpdatedDto {
  user_id: number;
  nickname: string;
  avatar: string | null;
  contact: string | null;
}

// ─── 邮箱认证（.cau.edu.cn 升级 guest → user）────────────────────────

export interface EmailSendCodeData {
  email: string;
  cooldown_seconds: number;
  expires_in: number;
}

export interface EmailVerifyData {
  jwt: string;
  expires_in: number;
  user_id: number;
  role: 'user';
  email: string;
  email_verified_at: number;
}

// ─── 邮箱异常申诉 ───────────────────────────────────────────────────

export type AppealStatus = 'pending' | 'approved' | 'rejected';

export interface VerificationAppealDto {
  appeal_id: number;
  email: string;
  description: string;
  evidence_image_ids: number[];
  evidence_images: string[];
  status: AppealStatus;
  handled_by_admin_id: number | null;
  handled_at: number | null;
  admin_note: string | null;
  created_at: number;
  updated_at: number;
}

export interface VerificationAppealSubmittedDto {
  appeal_id: number;
  status: Extract<AppealStatus, 'pending'>;
  created_at: number;
}

// ─── 商品浏览（买家视角）─────────────────────────────────────────────

export interface BuyerItemListItemDto {
  item_id: number;
  name: string;
  category: string;
  condition: ItemCondition;
  price: string; // "18.50" 格式
  trade_locations: ItemTradeLocation[];
  cover_image: string | null;
  status: 'on_sale';
  seller_id: number;
  seller_nickname: string;
  created_at: number;
}

export interface BuyerItemSellerDto {
  user_id: number;
  nickname: string;
  avatar: string | null;
  /** 仅 trading / sold 状态对买家可见；其它状态返回 null。 */
  contact: string | null;
}

export interface BuyerItemDetailDto {
  item_id: number;
  name: string;
  category: string;
  condition: ItemCondition;
  price: string; // "18.50" 格式
  description: string;
  trade_locations: ItemTradeLocation[];
  images: string[];
  status: Extract<ItemStatus, 'on_sale' | 'reserved' | 'trading' | 'sold'>;
  seller: BuyerItemSellerDto;
  seller_avg_rating: number | null;
  seller_completed_order_count: number;
  created_at: number;
  updated_at: number;
}

export type FavoriteStatusFilter = 'all' | 'on_sale' | 'trading' | 'sold' | 'off_shelf';

export interface FavoriteItemDto {
  item_id: number;
  name: string;
  price: string;
  cover_image: string | null;
  status: ItemStatus;
  seller_id: number;
  seller_nickname: string;
  favorited_at: number;
}

// ─── 商品发布与管理（卖家视角）───────────────────────────────────────

export interface PublishItemInput {
  name: string;
  category: string;
  condition: ItemCondition;
  price: string; // "18.50" 格式
  description: string;
  image_ids: number[];
  trade_locations: ItemTradeLocation[];
  template_fields?: Record<string, unknown> | null;
  custom_fields?: Record<string, unknown> | null;
}

export interface EditItemInput {
  name?: string;
  category?: string;
  condition?: ItemCondition;
  price?: string; // "18.50" 格式
  description?: string;
  image_ids?: number[];
  trade_locations?: ItemTradeLocation[];
  template_fields?: Record<string, unknown> | null;
  custom_fields?: Record<string, unknown> | null;
}

export interface MyItemListItemDto {
  item_id: number;
  name: string;
  category: string;
  condition: ItemCondition;
  price: string; // "18.50" 格式
  cover_image: string | null;
  status: ItemStatus;
  created_at: number;
  updated_at: number;
}

export interface MyItemDetailDto {
  item_id: number;
  name: string;
  category: string;
  condition: ItemCondition;
  price: string; // "18.50" 格式
  description: string;
  images: string[];
  image_ids: number[];
  trade_locations: ItemTradeLocation[];
  status: ItemStatus;
  off_shelf_reason: string | null;
  off_shelf_previous_status: ItemStatus | null;
  reviewed_by_admin_id: number | null;
  template_fields: Record<string, unknown> | null;
  custom_fields: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
}

export interface ItemPublishedDto {
  item_id: number;
  status: 'pending_review';
  created_at: number;
}

export interface ItemStatusChangedDto {
  item_id: number;
  status: ItemStatus;
}

// ─── 订单（买家 / 卖家共用）──────────────────────────────────────────

export interface OrderCounterpartyDto {
  user_id: number;
  nickname: string;
  contact: string | null;
}

export interface MyOrderListItemDto {
  order_id: number;
  item_id: number;
  item_name: string;
  item_cover: string | null;
  price: string; // "18.50" 格式
  role: 'buyer' | 'seller';
  counterparty: OrderCounterpartyDto;
  status: OrderStatus;
  created_at: number;
  updated_at: number;
}

export interface MyOrderDetailDto extends MyOrderListItemDto {
  end_reason: string | null;
  // 模拟支付字段：仅订单本人（买家或卖家）可见。
  paid_at: number | null;
  payment_txn_id: string | null;
  refunded_at: number | null;
  // Spec 订单详情字段
  item_category: string;
  quantity: number;
  proposed_price: string | null; // "18.50" 格式
  bargain_note: string | null;
  handover_method: string | null;
  handover_location: string | null;
  remark: string | null;
  seller_note: string | null;
  shipped_at: number | null;
  shipping_method: string | null;
  shipping_location: string | null;
  shipping_note: string | null;
  shipping_evidence_image_ids: number[];
  dispute_reason: string | null;
  dispute_description: string | null;
  dispute_evidence_image_ids: number[];
  dispute_result: string | null;
  // 托管
  escrow_amount: string | null; // "18.50" 格式
  escrow_status: string | null;
  // 评价
  review: OrderReviewDto | null;
}

export interface OrderCreatedDto {
  order_id: number;
  item_id: number;
  buyer_id: number;
  seller_id: number;
  status: 'pending_payment';
  price_at_order: string; // "18.50" 格式
  created_at: number;
}

export interface OrderTransitionDto {
  order_id: number;
  status: OrderStatus;
  item_id: number;
  item_status: ItemStatus;
}

// ─── 订单评价 ────────────────────────────────────────────────────────

export interface OrderReviewDto {
  review_id: number;
  description_score: number;
  communication_score: number;
  fulfillment_score: number;
  content: string;
  created_at: number;
}

// ─── 模拟支付 ────────────────────────────────────────────────────────

export interface OrderPaymentDto {
  order_id: number;
  /** 支付完成后订单进入 escrowed 状态。 */
  status: OrderStatus;
  paid_at: number;
  payment_txn_id: string;
  wallet_balance: string; // "18.50" 格式
  escrow_amount: string; // "18.50" 格式
}

// ─── 商品举报 ────────────────────────────────────────────────────────

export interface ReportSubmittedDto {
  report_id: number;
  item_id: number;
  report_type: string | null;
  status: 'pending';
  created_at: number;
}

// ─── 钱包 ────────────────────────────────────────────────────────

export interface WalletBalanceDto {
  available_balance: string; // "18.50" 格式
  frozen_balance: string; // "18.50" 格式
  status: WalletStatus;
}

// ─── 卖家个人统计 ────────────────────────────────────────────────────

export interface SellerStatsDto {
  on_sale_count: number;
  off_shelf_count: number;
  completed_order_count: number;
  total_gmv: string; // "18.50" 格式
  /** pending + trading 之和，给卖家做工作流提醒。 */
  in_progress_order_count: number;
}

// ─── 卖家公开信息 ────────────────────────────────────────────────────

export interface SellerPublicProfileDto {
  user_id: number;
  nickname: string;
  avatar: string | null;
  joined_at: number;
  stats: SellerAggregatedStatsDto;
}

export interface SellerAggregatedStatsDto {
  on_sale_count: number;
  completed_order_count: number;
  avg_rating: number;
  avg_description_score: number;
  avg_communication_score: number;
  avg_fulfillment_score: number;
  total_review_count: number;
}

export interface SellerPublicReviewDto {
  review_id: number;
  buyer: { user_id: number; nickname: string; avatar: string | null };
  description_score: number;
  communication_score: number;
  fulfillment_score: number;
  content: string;
  created_at: number;
}

export interface SellerOnSaleItemDto {
  item_id: number;
  name: string;
  price: string;
  cover_image: string | null;
  created_at: number;
}

// ─── 系统通知（平台 → 用户单向通知）────────────────────────────────────
// 与私聊会话解耦：管理员/系统事件不再塞进 Conversation/Message，避免把非 User 当成 sender。

export interface SystemNotificationDto {
  notification_id: number;
  event: string; // SystemEvent key：item_approved | item_rejected | item_off_shelf
  content: string;
  item_id: number | null;
  is_read: boolean;
  created_at: number; // Unix 秒
}
