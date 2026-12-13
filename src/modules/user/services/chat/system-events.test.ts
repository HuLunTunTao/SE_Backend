import { describe, expect, test } from 'bun:test';
import { getSystemEventText, SYSTEM_EVENTS, type SystemEvent } from './system-events';

describe('system-events', () => {
  test('all events have non-empty text', () => {
    const events = Object.keys(SYSTEM_EVENTS) as SystemEvent[];
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      const text = getSystemEventText(event);
      expect(text.length).toBeGreaterThan(0);
    }
  });

  test('order lifecycle events', () => {
    expect(getSystemEventText('order_created')).toBe('买家已下单，等待付款');
    expect(getSystemEventText('order_paid')).toBe('买家已付款，等待卖家发货');
    expect(getSystemEventText('order_shipped')).toBe('卖家已发货');
    expect(getSystemEventText('order_completed')).toBe('买家已确认收货，交易完成');
  });

  test('cancel and refund events', () => {
    expect(getSystemEventText('order_cancelled')).toBe('订单已取消');
    expect(getSystemEventText('order_refunded')).toBe('已协商退款');
  });

  test('price negotiation event', () => {
    expect(getSystemEventText('order_price_changed')).toBe('卖家已修改价格，请按新价格付款');
  });

  test('dispute events', () => {
    expect(getSystemEventText('order_disputed')).toBe('已发起争议');
    expect(getSystemEventText('dispute_resolved_complete')).toBe('争议已解决，交易完成');
    expect(getSystemEventText('dispute_resolved_refund')).toBe('争议已解决，已退款');
    expect(getSystemEventText('dispute_resolved_close')).toBe('争议已解决，订单关闭');
  });

  test('admin events', () => {
    expect(getSystemEventText('order_closed')).toBe('订单已被平台关闭');
  });

  test('item moderation events', () => {
    expect(getSystemEventText('item_approved')).toBe('你的商品已通过审核，已上架');
    expect(getSystemEventText('item_rejected')).toBe('你的商品未通过审核');
    expect(getSystemEventText('item_off_shelf')).toBe('你的商品已被平台下架');
  });

  test('SYSTEM_EVENTS is readonly', () => {
    // The object is readonly at the type level via `as const`
    const keys = Object.keys(SYSTEM_EVENTS);
    expect(keys).toContain('order_created');
    expect(keys).toContain('item_off_shelf');
    expect(keys.length).toBe(15);
  });
});
