/* eslint-disable no-console, @typescript-eslint/explicit-function-return-type */

export {};

// 端到端冒烟脚本：买家/卖家完整链路 + 管理员审核。
//   1) prisma migrate reset 拉一张干净的库
//   2) 在进程内构造 Elysia app（不 listen，直接 .handle()）
//   3) 顺序：admin login → user mock login(×2) → publish → review →
//      browse → order create → confirm → complete
// 任意 step 不为 200 即抛错退出。

process.env['WECHAT_MOCK_ENABLED'] = 'true';

const reset = Bun.spawnSync({
  cmd: ['bun', '--bun', 'run', 'prisma', 'migrate', 'reset', '--force'],
  stdio: ['inherit', 'inherit', 'inherit'],
});

if (reset.exitCode !== 0) {
  console.error(`Database reset failed (exit ${String(reset.exitCode)})`);
  process.exit(1);
}

// 动态 import：保证 prisma client / env 在 reset 之后才初始化。
const { Elysia } = await import('elysia');
const adminApp = (await import('../src/modules/admin/admin-index')).default;
const userApp = (await import('../src/modules/user/user-index')).default;
const { prisma } = await import('../src/database/db-client');

const app = new Elysia({ prefix: '/api/v1' }).use(adminApp).use(userApp);

// ─── helpers ─────────────────────────────────────────────────────────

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
  let body: ApiBody<TData>;
  try {
    body = JSON.parse(text) as ApiBody<TData>;
  } catch {
    throw new Error(
      `Non-JSON response from ${method} ${path} (status ${String(response.status)}): ${text}`,
    );
  }
  return { status: response.status, body };
}

let stepIndex = 0;
function step(name: string) {
  stepIndex += 1;
  console.log(`\n=== STEP ${String(stepIndex)}: ${name} ===`);
}

function logCall(method: string, path: string, result: CallResult<unknown>) {
  console.log(`${method} ${path} → ${String(result.status)}`);
  console.log(JSON.stringify(result.body, null, 2));
}

function expectOk(condition: boolean, label: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${label}`);
  }
}

// ─── flow ────────────────────────────────────────────────────────────

interface AdminLoginData {
  jwt: string;
  expires_in: number;
}
interface UserLoginData {
  jwt: string;
  expires_in: number;
  user_id: number;
  is_new_user: boolean;
}
interface ItemPublishedData {
  item_id: number;
  status: string;
  created_at: number;
}
interface OrderCreatedData {
  order_id: number;
  item_id: number;
  buyer_id: number;
  seller_id: number;
  status: string;
  created_at: number;
}
interface OrderTransitionData {
  order_id: number;
  status: string;
  item_id: number;
  item_status: string;
}
interface OrderPaymentData {
  order_id: number;
  status: string;
  paid_at: number;
  payment_txn_id: string;
}
interface BuyerItemListData {
  list: { item_id: number; status: string }[];
}

async function main() {
  step('Bootstrap admin login (in-memory account)');
  const bootstrapLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: 'admin', password: 'password123' },
  });
  logCall('POST', '/admin/login', bootstrapLogin);
  expectOk(bootstrapLogin.status === 200, 'bootstrap login should be 200');
  const bootstrapJwt = bootstrapLogin.body.data.jwt;

  step('Persist first admin into DB via /admin/bootstrap');
  const bootstrapPersist = await call('POST', '/admin/bootstrap', {
    token: bootstrapJwt,
    body: { username: 'rootadmin', password: 'rootpassword123' },
  });
  logCall('POST', '/admin/bootstrap', bootstrapPersist);
  expectOk(bootstrapPersist.status === 200, 'bootstrap persist should be 200');

  step('Login with persisted admin');
  const adminLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: 'rootadmin', password: 'rootpassword123' },
  });
  logCall('POST', '/admin/login', adminLogin);
  expectOk(adminLogin.status === 200, 'persisted admin login should be 200');
  const adminJwt = adminLogin.body.data.jwt;

  step('Alice (buyer) login via mock code');
  const aliceLogin = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_alice' },
  });
  logCall('POST', '/user/login', aliceLogin);
  expectOk(aliceLogin.status === 200, 'alice login should be 200');
  expectOk(aliceLogin.body.data.is_new_user, 'alice should be a new user');
  const aliceJwt = aliceLogin.body.data.jwt;
  const aliceId = aliceLogin.body.data.user_id;

  step('Bob (seller) login via mock code');
  const bobLogin = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_bob' },
  });
  logCall('POST', '/user/login', bobLogin);
  expectOk(bobLogin.status === 200, 'bob login should be 200');
  const bobJwt = bobLogin.body.data.jwt;
  const bobId = bobLogin.body.data.user_id;

  step('Alice updates profile');
  const aliceProfile = await call('POST', '/user/profile/update', {
    token: aliceJwt,
    body: { nickname: 'Alice', contact: 'wechat:alice' },
  });
  logCall('POST', '/user/profile/update', aliceProfile);
  expectOk(aliceProfile.status === 200, 'alice profile update should be 200');

  step('Bob updates profile');
  const bobProfile = await call('POST', '/user/profile/update', {
    token: bobJwt,
    body: { nickname: 'Bob', contact: 'wechat:bob' },
  });
  logCall('POST', '/user/profile/update', bobProfile);
  expectOk(bobProfile.status === 200, 'bob profile update should be 200');

  step('Bob publishes an item');
  const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
    token: bobJwt,
    body: {
      name: '数据库系统概念（第7版）',
      category: 'book',
      condition: 'cosmetic_damage',
      price: 35,
      description: '封面有轻微磨损，内页全新，无笔记。',
      images: ['https://cdn.example.com/items/tmp/0.jpg'],
    },
  });
  logCall('POST', '/user/items/publish', publish);
  expectOk(publish.status === 200, 'publish should be 200');
  expectOk(publish.body.data.status === 'pending_review', 'item should be pending_review');
  const itemId = publish.body.data.item_id;

  step('Admin approves the item');
  const review = await call('POST', `/admin/items/${String(itemId)}/review`, {
    token: adminJwt,
    body: { action: 'approve' },
  });
  logCall('POST', `/admin/items/${String(itemId)}/review`, review);
  expectOk(review.status === 200, 'review approve should be 200');

  step('Alice browses on_sale items');
  const browse = await call<BuyerItemListData>('GET', '/user/items?page=1&page_size=20', {
    token: aliceJwt,
  });
  logCall('GET', '/user/items', browse);
  expectOk(browse.status === 200, 'browse should be 200');
  expectOk(
    browse.body.data.list.some((it) => it.item_id === itemId && it.status === 'on_sale'),
    'published item should appear in browse list as on_sale',
  );

  step('Alice views item detail');
  const detail = await call('GET', `/user/items/${String(itemId)}`, { token: aliceJwt });
  logCall('GET', `/user/items/${String(itemId)}`, detail);
  expectOk(detail.status === 200, 'detail should be 200');

  step('Alice creates order');
  const orderCreate = await call<OrderCreatedData>('POST', '/user/orders/create', {
    token: aliceJwt,
    body: { item_id: itemId },
  });
  logCall('POST', '/user/orders/create', orderCreate);
  expectOk(orderCreate.status === 200, 'order create should be 200');
  expectOk(orderCreate.body.data.status === 'pending', 'order is pending');
  expectOk(orderCreate.body.data.buyer_id === aliceId, 'buyer is alice');
  expectOk(orderCreate.body.data.seller_id === bobId, 'seller is bob');
  const orderId = orderCreate.body.data.order_id;

  step('Alice pays (mock) before seller can confirm');
  const pay = await call<OrderPaymentData>('POST', `/user/orders/${String(orderId)}/pay`, {
    token: aliceJwt,
  });
  logCall('POST', `/user/orders/${String(orderId)}/pay`, pay);
  expectOk(pay.status === 200, 'pay should be 200');
  expectOk(pay.body.data.paid_at > 0, 'paid_at is set');
  expectOk(pay.body.data.payment_txn_id.startsWith('MOCK-PAY-'), 'mock txn id has expected prefix');

  step('Bob confirms order');
  const confirm = await call<OrderTransitionData>(
    'POST',
    `/user/orders/${String(orderId)}/confirm`,
    { token: bobJwt },
  );
  logCall('POST', `/user/orders/${String(orderId)}/confirm`, confirm);
  expectOk(confirm.status === 200, 'confirm should be 200');
  expectOk(confirm.body.data.status === 'trading', 'order is trading');
  expectOk(confirm.body.data.item_status === 'trading', 'item is trading');

  step('Alice completes order');
  const complete = await call<OrderTransitionData>(
    'POST',
    `/user/orders/${String(orderId)}/complete`,
    { token: aliceJwt },
  );
  logCall('POST', `/user/orders/${String(orderId)}/complete`, complete);
  expectOk(complete.status === 200, 'complete should be 200');
  expectOk(complete.body.data.status === 'completed', 'order is completed');
  expectOk(complete.body.data.item_status === 'sold', 'item is sold');

  step('Final state check (Alice queries order detail)');
  const final = await call('GET', `/user/orders/${String(orderId)}`, { token: aliceJwt });
  logCall('GET', `/user/orders/${String(orderId)}`, final);
  expectOk(final.status === 200, 'final fetch should be 200');

  console.log('\n✓ E2E flow passed end-to-end');
}

try {
  await main();
  await prisma.$disconnect();
  process.exit(0);
} catch (err) {
  console.error('\n✗ E2E flow failed:');
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
}
