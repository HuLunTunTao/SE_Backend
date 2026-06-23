// 系统消息事件类型 —— 定义所有 systemEvent 标识及对应的中文描述。
// 仅后端内部使用，前端根据 systemEvent 渲染对应 UI。
export const SYSTEM_EVENTS = {
  // 订单生命周期
  order_created: { text: '买家已下单，等待付款' },
  order_paid: { text: '买家已付款，等待卖家发货' },
  order_shipped: { text: '卖家已发货' },
  order_completed: { text: '买家已确认收货，交易完成' },
  // 价格协商
  order_price_changed: { text: '卖家已修改价格，请按新价格付款' },
  // 取消与退款
  order_cancelled: { text: '订单已取消' },
  order_refunded: { text: '已协商退款' },
  // 争议
  order_disputed: { text: '已发起争议' },
  dispute_resolved_complete: { text: '争议已解决，交易完成' },
  dispute_resolved_refund: { text: '争议已解决，已退款' },
  dispute_resolved_close: { text: '争议已解决，订单关闭' },
  // 管理员关闭
  order_closed: { text: '订单已被平台关闭' },
  // 商品审核（通知卖家）
  item_approved: { text: '你的商品已通过审核，已上架' },
  item_rejected: { text: '你的商品未通过审核' },
  item_off_shelf: { text: '你的商品已被平台下架' },
} as const;

export type SystemEvent = keyof typeof SYSTEM_EVENTS;

export function getSystemEventText(event: SystemEvent): string {
  return SYSTEM_EVENTS[event].text;
}
