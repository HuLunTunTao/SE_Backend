// 模拟钱包支付集成测试。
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

process.env['APP_ENV'] = 'test';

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

interface WalletBalanceData {
  available_balance: number;
}

async function freshItem(price?: number): Promise<number> {
  itemCounter += 1;
  return publishAndApproveItem(call, {
    sellerJwt: bobJwt,
    adminJwt,
    nameSuffix: String(itemCounter),
    item: { price: price ?? 10 + itemCounter },
  });
}

async function createOrderAs(buyerJwt: string, itemId: number): Promise<number> {
  const created = await call<OrderCreatedData>('POST', '/user/orders/create', {
    token: buyerJwt,
    body: { item_id: itemId },
  });
  expect(created.status).toBe(200);
  expect(created.body.data.status).toBe('pending_payment');
  return created.body.data.order_id;
}

async function getWalletBalance(token: string): Promise<number> {
  const wallet = await call<WalletBalanceData>('GET', '/user/wallet', { token });
  expect(wallet.status).toBe(200);
  return wallet.body.data.available_balance;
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

describe('simulated wallet payment integration', () => {
  test('happy path: create → pay → ship → complete settles escrow', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);
    const buyerBalanceBeforePay = await getWalletBalance(aliceJwt);
    const sellerBalanceBeforeSettlement = await getWalletBalance(bobJwt);

    const pay = await call<OrderPaymentData>('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
    });
    expect(pay.status).toBe(200);
    expect(pay.body.data.status).toBe('escrowed');
    expect(pay.body.data.paid_at).toBeGreaterThan(0);
    expect(pay.body.data.payment_txn_id.startsWith('MOCK-PAY-')).toBe(true);
    expect(pay.body.data.wallet_balance).toBe(buyerBalanceBeforePay - pay.body.data.escrow_amount);

    const ship = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/confirm`,
      {
        token: bobJwt,
      },
    );
    expect(ship.status).toBe(200);
    expect(ship.body.data.status).toBe('shipped');
    expect(ship.body.data.item_status).toBe('trading');

    const complete = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/complete`,
      { token: aliceJwt },
    );
    expect(complete.status).toBe(200);
    expect(complete.body.data.status).toBe('completed');
    expect(complete.body.data.item_status).toBe('sold');
    expect(await getWalletBalance(bobJwt)).toBe(
      sellerBalanceBeforeSettlement + pay.body.data.escrow_amount,
    );

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.paid_at).toBeGreaterThan(0);
    expect(detail.body.data.payment_txn_id).toMatch(/^MOCK-PAY-/);
    expect(detail.body.data.refunded_at).toBeNull();

    const escrow = await prisma.escrowAccount.findUniqueOrThrow({
      where: { orderId },
      select: { status: true, amount: true },
    });
    expect(escrow.status).toBe('released');
    expect(Number(escrow.amount)).toBe(pay.body.data.escrow_amount);

    const settlement = await prisma.walletTransaction.findFirst({
      where: { orderId, walletUserId: bobId, type: 'settlement' },
      select: { amount: true, balanceAfter: true },
    });
    expect(settlement).not.toBeNull();
    expect(Number(settlement?.amount)).toBe(pay.body.data.escrow_amount);
    expect(Number(settlement?.balanceAfter)).toBe(await getWalletBalance(bobJwt));
  });

  test('complete before pay returns 409', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const complete = await call('POST', `/user/orders/${String(orderId)}/complete`, {
      token: aliceJwt,
    });
    expect(complete.status).toBe(409);
  });

  test('complete after pay before seller ships returns 409', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const complete = await call('POST', `/user/orders/${String(orderId)}/complete`, {
      token: aliceJwt,
    });
    expect(complete.status).toBe(409);

    const escrow = await prisma.escrowAccount.findUniqueOrThrow({
      where: { orderId },
      select: { status: true },
    });
    expect(escrow.status).toBe('held');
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

  test('pay non-pending_payment order returns 409', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const payAgain = await call('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
    });
    expect(payAgain.status).toBe(409);
  });

  test('cancel before pay restores item to on_sale', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const cancel = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/cancel`,
      {
        token: aliceJwt,
        body: { reason: '改主意了' },
      },
    );
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('cancelled');
    expect(cancel.body.data.item_status).toBe('on_sale');

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('cancelled');
    expect(detail.body.data.paid_at).toBeNull();
    expect(detail.body.data.refunded_at).toBeNull();
  });

  test('cancel after pay refunds and restores item to on_sale', async () => {
    const itemId = await freshItem();
    const orderId = await createOrderAs(aliceJwt, itemId);
    const buyerBalanceBeforePay = await getWalletBalance(aliceJwt);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const cancel = await call<OrderTransitionData>(
      'POST',
      `/user/orders/${String(orderId)}/cancel`,
      { token: bobJwt, body: { reason: '协商取消' } },
    );
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('refunded');
    expect(cancel.body.data.item_status).toBe('on_sale');

    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.body.data.refunded_at).toBeGreaterThan(0);

    // 验证钱包余额恢复到本订单付款前
    expect(await getWalletBalance(aliceJwt)).toBe(buyerBalanceBeforePay);

    const escrow = await prisma.escrowAccount.findUniqueOrThrow({
      where: { orderId },
      select: { status: true },
    });
    expect(escrow.status).toBe('refunded');
  });

  test('pay non-existent order returns 404', async () => {
    const pay = await call('POST', '/user/orders/999999/pay', { token: aliceJwt });
    expect(pay.status).toBe(404);
  });

  test('insufficient balance returns 409', async () => {
    // 创建一个价格大于钱包余额的商品
    const itemId = await freshItem(2000);

    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(409); // conflict maps to 409

    // 确认订单状态不变
    const detail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: aliceJwt,
    });
    expect(detail.body.data.status).toBe('pending_payment');
    expect(detail.body.data.paid_at).toBeNull();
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

  test('wallet balance endpoint returns correct balance', async () => {
    const wallet = await call<{ available_balance: number }>('GET', '/user/wallet', {
      token: aliceJwt,
    });
    expect(wallet.status).toBe(200);
    expect(wallet.body.data.available_balance).toBeGreaterThanOrEqual(0);
  });

  test('item locks when order created', async () => {
    const itemId = await freshItem();
    await createOrderAs(aliceJwt, itemId);

    // 验证商品状态变为 reserved
    const itemDetail = await call<{ status: string }>('GET', `/user/items/${String(itemId)}`, {
      token: aliceJwt,
    });
    expect(itemDetail.status).toBe(200);
    expect(itemDetail.body.data.status).toBe('reserved');

    // 另一个买家不能对同一商品下单
    const secondOrder = await call('POST', '/user/orders/create', {
      token: bobJwt,
      body: { item_id: itemId },
    });
    expect(secondOrder.status).toBe(409);
  });

  test('self purchase not allowed', async () => {
    const itemId = await freshItem();

    const selfOrder = await call('POST', '/user/orders/create', {
      token: bobJwt,
      body: { item_id: itemId },
    });
    expect(selfOrder.status).toBe(400); // invalid_params maps to 400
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
