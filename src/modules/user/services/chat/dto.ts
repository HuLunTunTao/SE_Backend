// 站内私信对外 DTO（snake_case 与接口文档对齐）。
// 语义说明详见 `docs/接口文档.md` §2.7.6。
//
// 设计取舍：
//   - text/image 用 kind 字段区分；image 不允许文本，text 不允许 image_id（service 层校验）。
//   - 列表项 `unread_count` 站在请求者视角：始终是"我"作为接收方在该会话里的未读条数。
//   - 时间字段统一 Unix 秒。

export type MessageKindWire = 'text' | 'image' | 'system';

/** 当前用户在私信对端身份卡片，用于会话列表/详情顶栏。 */
export interface ChatPeerDto {
  user_id: number;
  nickname: string;
  avatar: string | null;
}

/** 商品上下文卡片，挂在 (peer, item) 私信会话上。商品被删 / 下架仍保留卡片，前端按 status 决定 CTA。 */
export interface ChatItemContextDto {
  item_id: number;
  name: string;
  price: string; // "18.50" 格式
  cover_image: string | null;
}

/** 会话列表里展示的最后一条消息预览。kind=image 时 content 为 null。 */
export interface MessagePreviewDto {
  message_id: number;
  kind: MessageKindWire;
  /** kind=text 时为正文；kind=image 时为 null。 */
  content: string | null;
  /** kind=image 时为图片可访问 URL；kind=text 时为 null。 */
  image_url: string | null;
  sender_id: number;
  system_event: string | null;
  order_id: number | null;
  created_at: number;
}

export interface ConversationSummaryDto {
  conversation_id: number;
  peer: ChatPeerDto;
  item: ChatItemContextDto | null;
  last_message: MessagePreviewDto | null;
  /** 当前请求者作为接收方在该会话里的未读条数。 */
  unread_count: number;
  last_message_at: number;
}

export interface MessageDto {
  message_id: number;
  conversation_id: number;
  sender_id: number;
  kind: MessageKindWire;
  content: string | null;
  image_url: string | null;
  system_event: string | null;
  order_id: number | null;
  created_at: number;
}

export interface MarkReadResultDto {
  conversation_id: number;
  /** 标记后未读数始终为 0；保留字段方便前端直接落库。 */
  unread_count: 0;
}

// ─── 输入参数（路由层 t.Object 校验后的形状）────────────────────────

export interface StartConversationInput {
  peer_user_id: number;
  /** 可选商品上下文。null/undefined 表示纯人对人会话。 */
  item_id?: number;
}

export interface SendMessageInput {
  kind: MessageKindWire;
  /** kind=text 必填，1..MAX_TEXT_LENGTH；kind=image 必须缺省。 */
  content?: string;
  /** kind=image 必填且必须为发送者本人上传；kind=text 必须缺省。 */
  image_id?: number;
}
