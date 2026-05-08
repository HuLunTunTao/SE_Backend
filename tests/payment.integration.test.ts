// 模拟支付集成测试。
// 使用 tests/support/* 共享 client + fixtures，避免与 e2e 脚本重复样板代码。

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { buildTestApp, makeCall, resetDatabaseSync, type CallFn } from './support/api-client';
import {
  bootstrapPersistedAdmin,
  loginAndVerifyMockUser,
  publishAndApproveItem,
  type OrderCreatedData,
  type OrderDetailData,
  type OrderPaymentData,
  type OrderTransitionData,
} from './support/fixtures';

process.env['WECHAT_MOCK_ENABLED'] = 'true';
process.env['EMAIL_MOCK_ENABLED'] = 'true';

resetDatabaseSync();

const app = await buildTestApp();
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');

let adminJwt = '';
let aliceJwt = '';
let aliceId = 0;
let bobJwt = '';
let bobId = 0;
let itemCounter = 0;

async function freshItem(): Promise<number> {
  itemCounter += 1;
  return publishAndApproveItem(call, {
    sellerJwt: bobJwt,
    adminJwt,
    nameSuffix: String(itemCounter),
    item: { price: 10 + itemCounter },
  });
}

async function createOrderAs(buyerJwt: string, itemId: number): Promise<number> {
  const created = await call<OrderCreatedData>('POST', '/user/orders/create', {
    token: buyerJwt,
    body: { item_id: itemId },
  });
  expect(created.status).toBe(200);
  expect(created.body.data.status).toBe('pending');
  return created.body.data.order_id;
}

beforeAll(async () => {
  ({ jwt: adminJwt } = await bootstrapPersistedAdmin(call));

  ({ jwt: aliceJwt, userId: aliceId } = await loginAndVerifyMockUser(call, 'mock_alice'));
  ({ jwt: bobJwt, userId: bobId } = await loginAndVerifyMockUser(call, 'mock_bob'));

  await call('POST', '/user/profile/update', {
    token: aliceJwt,
    body: { nickname: 'Alice', contact: 'wechat:alice' },
  });
  await call('POST', '/user/profile/update', {
    token: bobJwt,
    body: { nickname: 'Bob', contact: 'wechat:bob' },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('mock payment integration', () => {
  test('happy path: create → pay → confirm → complete', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call<OrderPaymentData>('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
    });
    expect(pay.status).toBe(200);
    expect(pay.body.data.status).toBe('pending');
    expect(pay.body.data.paid_at).toBeGreaterThan(0);
    expect(pay.body.data.payment_txn_id.startsWith('MOCK-PAY-')).toBe(true);

    const confirm = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/confirm`,
      { token: bobJwt },
    );
    expect(confirm.status).toBe(200);
    expect(confirm.body.data.status).toBe('trading');
    expect(confirm.body.data.item_status).toBe('trading');

    const complete = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/complete`,
      { token: aliceJwt },
    );
    expect(complete.status).toBe(200);
    expect(complete.body.data.status).toBe('completed');
    expect(complete.body.data.item_status).toBe('sold');

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.paid_at).toBeGreaterThan(0);
    expect(detail.body.data.payment_txn_id).toMatch(/^MOCK-PAY-/);
    expect(detail.body.data.refunded_at).toBeNull();
  });

  test('confirm before pay returns 409', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const confirm = await call('POST', `/user/orders/${String(orderId)}/confirm`, {
      token: bobJwt,
    });
    expect(confirm.status).toBe(409);
  });

  test('double pay returns 409', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const first = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(first.status).toBe(200);

    const second = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(second.status).toBe(409);
  });

  test('non-buyer pay returns 403', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const sellerPays = await call('POST', `/user/orders/${String(orderId)}/pay`, {
      token: bobJwt,
    });
    expect(sellerPays.status).toBe(403);
  });

  test('pay non-pending order returns 409', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const confirm = await call('POST', `/user/orders/${String(orderId)}/confirm`, {
      token: bobJwt,
    });
    expect(confirm.status).toBe(200);

    const payAgain = await call('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
    });
    expect(payAgain.status).toBe(409);
  });

  test('cancel before pay leaves refunded_at null', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const cancel = await call('POST', `/user/orders/${String(orderId)}/cancel`, {
      token: aliceJwt,
      body: { reason: '改主意了' },
    });
    expect(cancel.status).toBe(200);

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('closed');
    expect(detail.body.data.paid_at).toBeNull();
    expect(detail.body.data.refunded_at).toBeNull();
  });

  test('cancel after pay (still pending) writes refunded_at', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const cancel = await call('POST', `/user/orders/${String(orderId)}/cancel`, {
      token: aliceJwt,
      body: { reason: '不想要了' },
    });
    expect(cancel.status).toBe(200);

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('closed');
    expect(detail.body.data.paid_at).toBeGreaterThan(0);
    expect(detail.body.data.refunded_at).toBeGreaterThan(0);
  });

  test('cancel after pay & confirm refunds and returns item to on_sale', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const confirm = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/confirm`,
      { token: bobJwt },
    );
    expect(confirm.status).toBe(200);
    expect(confirm.body.data.item_status).toBe('trading');

    const cancel = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/cancel`,
      { token: bobJwt, body: { reason: '协商取消' } },
    );
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('closed');
    expect(cancel.body.data.item_status).toBe('on_sale');

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.body.data.refunded_at).toBeGreaterThan(0);
  });

  test('pay non-existent order returns 404', async () => {
    const pay = await call('POST', '/user/orders/999999/pay', { token: aliceJwt });
    expect(pay.status).toBe(404);
  });

  test('order detail surfaces payment fields to seller too', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });

    const sellerDetail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: bobJwt,
    });
    expect(sellerDetail.status).toBe(200);
    expect(sellerDetail.body.data.paid_at).toBeGreaterThan(0);
    expect(sellerDetail.body.data.payment_txn_id).toMatch(/^MOCK-PAY-/);
  });

  test('request_id is generated and surfaced in body + X-Request-Id header', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call<OrderPaymentData>('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
    });
    expect(pay.body.request_id).toMatch(/^req_/);
    expect(pay.body.request_id).not.toBe('req_unknown');
    expect(pay.headers.get('x-request-id')).toBe(pay.body.request_id);
  });

  test('upstream X-Request-Id header is honored', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const upstream = 'req_upstream_trace_123';
    const pay = await call<OrderPaymentData>('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
      requestId: upstream,
    });
    expect(pay.body.request_id).toBe(upstream);
    expect(pay.headers.get('x-request-id')).toBe(upstream);
  });

  test('actors are wired correctly (sanity)', () => {
    expect(aliceId).toBeGreaterThan(0);
    expect(bobId).toBeGreaterThan(0);
    expect(aliceId).not.toBe(bobId);
  });
});
