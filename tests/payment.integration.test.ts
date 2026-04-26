// 模拟支付集成测试。
// 复用 scripts/e2e-flow.ts 的 in-process Elysia 调用模式，但用 bun:test 框架表达：
//   - beforeAll：prisma migrate reset → bootstrap admin → alice/bob 登录
//   - 每个 test 走一遍 publish→approve 拿到一件全新 on_sale 商品，避免 item 状态彼此干扰

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

process.env['WECHAT_MOCK_ENABLED'] = 'true';

const reset = Bun.spawnSync({
  cmd: ['bun', '--bun', 'run', 'prisma', 'migrate', 'reset', '--force'],
  stdio: ['inherit', 'inherit', 'inherit'],
});

if (reset.exitCode !== 0) {
  throw new Error(`Database reset failed (exit ${String(reset.exitCode)})`);
}

const { Elysia } = await import('elysia');
const adminApp = (await import('../src/modules/admin/admin-index')).default;
const userApp = (await import('../src/modules/user/user-index')).default;
const { prisma } = await import('../src/database/db-client');

const app = new Elysia({ prefix: '/api/v1' }).use(adminApp).use(userApp);

interface ApiBody<TData> {
  code: number;
  message: string;
  data: TData;
  request_id: string;
}

interface CallResult<TData> {
  status: number;
  body: ApiBody<TData>;
}

const baseUrl = 'http://localhost/api/v1';

async function call<TData = unknown>(
  method: 'GET' | 'POST',
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<CallResult<TData>> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (options.token !== undefined) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
  }
  const response = await app.handle(new Request(baseUrl + path, init));
  const text = await response.text();
  const body = JSON.parse(text) as ApiBody<TData>;
  return { status: response.status, body };
}

interface AdminLoginData {
  jwt: string;
}
interface UserLoginData {
  jwt: string;
  user_id: number;
}
interface ItemPublishedData {
  item_id: number;
}
interface OrderCreatedData {
  order_id: number;
  status: string;
}
interface OrderPaymentData {
  order_id: number;
  status: string;
  paid_at: number;
  payment_txn_id: string;
}
interface OrderTransitionData {
  order_id: number;
  status: string;
  item_id: number;
  item_status: string;
}
interface OrderDetailData {
  order_id: number;
  status: string;
  paid_at: number | null;
  payment_txn_id: string | null;
  refunded_at: number | null;
}

let adminJwt = '';
let aliceJwt = '';
let aliceId = 0;
let bobJwt = '';
let bobId = 0;
let itemCounter = 0;

async function publishAndApproveItem(): Promise<number> {
  itemCounter += 1;
  const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
    token: bobJwt,
    body: {
      name: `测试商品 ${String(itemCounter)}`,
      category: 'misc',
      condition: 'cosmetic_damage',
      price: 10 + itemCounter,
      description: '集成测试用商品',
      images: [`https://cdn.example.com/items/test/${String(itemCounter)}.jpg`],
    },
  });
  expect(publish.status).toBe(200);
  const itemId = publish.body.data.item_id;
  const review = await call('POST', `/admin/items/${String(itemId)}/review`, {
    token: adminJwt,
    body: { action: 'approve' },
  });
  expect(review.status).toBe(200);
  return itemId;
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
  const bootstrap = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: 'admin', password: 'password123' },
  });
  expect(bootstrap.status).toBe(200);

  const persist = await call('POST', '/admin/bootstrap', {
    token: bootstrap.body.data.jwt,
    body: { username: 'rootadmin', password: 'rootpassword123' },
  });
  expect(persist.status).toBe(200);

  const adminLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: 'rootadmin', password: 'rootpassword123' },
  });
  expect(adminLogin.status).toBe(200);
  adminJwt = adminLogin.body.data.jwt;

  const alice = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_alice' },
  });
  expect(alice.status).toBe(200);
  aliceJwt = alice.body.data.jwt;
  aliceId = alice.body.data.user_id;

  const bob = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_bob' },
  });
  expect(bob.status).toBe(200);
  bobJwt = bob.body.data.jwt;
  bobId = bob.body.data.user_id;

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
    const itemId = await publishAndApproveItem();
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
    const itemId = await publishAndApproveItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const confirm = await call('POST', `/user/orders/${String(orderId)}/confirm`, {
      token: bobJwt,
    });
    expect(confirm.status).toBe(409);
  });

  test('double pay returns 409', async () => {
    const itemId = await publishAndApproveItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const first = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(first.status).toBe(200);

    const second = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(second.status).toBe(409);
  });

  test('non-buyer pay returns 403', async () => {
    const itemId = await publishAndApproveItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const sellerPays = await call('POST', `/user/orders/${String(orderId)}/pay`, {
      token: bobJwt,
    });
    expect(sellerPays.status).toBe(403);
  });

  test('pay non-pending order returns 409', async () => {
    const itemId = await publishAndApproveItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    const pay = await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });
    expect(pay.status).toBe(200);

    const confirm = await call('POST', `/user/orders/${String(orderId)}/confirm`, {
      token: bobJwt,
    });
    expect(confirm.status).toBe(200);

    // 已 trading 不能再付
    const payAgain = await call('POST', `/user/orders/${String(orderId)}/pay`, {
      token: aliceJwt,
    });
    expect(payAgain.status).toBe(409);
  });

  test('cancel before pay leaves refunded_at null', async () => {
    const itemId = await publishAndApproveItem();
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
    const itemId = await publishAndApproveItem();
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
    const itemId = await publishAndApproveItem();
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
    const itemId = await publishAndApproveItem();
    const orderId = await createOrderAs(aliceJwt, itemId);

    await call('POST', `/user/orders/${String(orderId)}/pay`, { token: aliceJwt });

    const sellerDetail = await call<OrderDetailData>('GET', `/user/orders/${String(orderId)}`, {
      token: bobJwt,
    });
    expect(sellerDetail.status).toBe(200);
    expect(sellerDetail.body.data.paid_at).toBeGreaterThan(0);
    expect(sellerDetail.body.data.payment_txn_id).toMatch(/^MOCK-PAY-/);
  });

  test('actors are wired correctly (sanity)', () => {
    expect(aliceId).toBeGreaterThan(0);
    expect(bobId).toBeGreaterThan(0);
    expect(aliceId).not.toBe(bobId);
  });
});
