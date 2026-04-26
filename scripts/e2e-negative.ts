/* eslint-disable no-console, @typescript-eslint/explicit-function-return-type */

export {};

// 负向用例脚本：覆盖关闭路径下的状态机和权限检查。
//   1) 重置 DB
//   2) 起 4 个用户（alice 买家 / bob 卖家 / charlie 第三方 / evil 被封号）
//   3) bob 准备 4 件 on_sale 商品，分别用于不同 scenario
//   4) 每个 scenario 校验该返回 400/403/404/409 的接口确实如此
// 任意 step 状态码不符即抛错退出。

process.env['WECHAT_MOCK_ENABLED'] = 'true';

const reset = Bun.spawnSync({
  cmd: ['bun', '--bun', 'run', 'prisma', 'migrate', 'reset', '--force'],
  stdio: ['inherit', 'inherit', 'inherit'],
});

if (reset.exitCode !== 0) {
  console.error(`Database reset failed (exit ${String(reset.exitCode)})`);
  process.exit(1);
}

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

let scenarioIndex = 0;
function scenario(name: string) {
  scenarioIndex += 1;
  console.log(`\n━━━ SCENARIO ${String(scenarioIndex)}: ${name} ━━━`);
}

function expectStatus(result: CallResult<unknown>, expected: number, label: string) {
  const ok = result.status === expected;
  const symbol = ok ? '✓' : '✗';
  console.log(
    `  ${symbol} ${label}: expected ${String(expected)}, got ${String(result.status)} (${result.body.message})`,
  );
  if (!ok) {
    throw new Error(
      `${label} expected status ${String(expected)} but got ${String(result.status)}: ${JSON.stringify(result.body)}`,
    );
  }
}

// ─── DTO shapes ──────────────────────────────────────────────────────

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

// ─── setup ───────────────────────────────────────────────────────────

async function setup() {
  console.log('\n━━━ SETUP ━━━');

  // bootstrap → persist → real admin
  const bootstrapLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: 'admin', password: 'password123' },
  });
  expectStatus(bootstrapLogin, 200, 'bootstrap admin login');
  const bootstrapJwt = bootstrapLogin.body.data.jwt;

  const bootstrapPersist = await call('POST', '/admin/bootstrap', {
    token: bootstrapJwt,
    body: { username: 'rootadmin', password: 'rootpassword123' },
  });
  expectStatus(bootstrapPersist, 200, 'persist first admin');

  const adminLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: 'rootadmin', password: 'rootpassword123' },
  });
  expectStatus(adminLogin, 200, 'login as persisted admin');
  const adminJwt = adminLogin.body.data.jwt;

  // 4 users
  const aliceLogin = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_alice' },
  });
  expectStatus(aliceLogin, 200, 'alice login');
  const aliceJwt = aliceLogin.body.data.jwt;
  const aliceId = aliceLogin.body.data.user_id;

  const bobLogin = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_bob' },
  });
  expectStatus(bobLogin, 200, 'bob login');
  const bobJwt = bobLogin.body.data.jwt;
  const bobId = bobLogin.body.data.user_id;

  const charlieLogin = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_charlie' },
  });
  expectStatus(charlieLogin, 200, 'charlie login');
  const charlieJwt = charlieLogin.body.data.jwt;

  const evilLogin = await call<UserLoginData>('POST', '/user/login', {
    body: { code: 'mock_evil' },
  });
  expectStatus(evilLogin, 200, 'evil login');
  const evilJwt = evilLogin.body.data.jwt;
  const evilId = evilLogin.body.data.user_id;

  // bob publishes 4 items, admin approves all → on_sale
  const itemIds: number[] = [];
  for (let index = 1; index <= 4; index += 1) {
    const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
      token: bobJwt,
      body: {
        name: `测试商品 ${String(index)}`,
        category: 'misc',
        condition: 'cosmetic_damage',
        price: 10 + index,
        description: `第 ${String(index)} 件测试商品。`,
        images: [`https://cdn.example.com/items/test/${String(index)}.jpg`],
      },
    });
    expectStatus(publish, 200, `bob publish item ${String(index)}`);
    const itemId = publish.body.data.item_id;
    itemIds.push(itemId);

    const review = await call('POST', `/admin/items/${String(itemId)}/review`, {
      token: adminJwt,
      body: { action: 'approve' },
    });
    expectStatus(review, 200, `admin approve item ${String(itemId)}`);
  }

  if (itemIds.length !== 4) {
    throw new Error('Setup expected 4 item ids');
  }

  // ban evil (30 days)
  const ban = await call('POST', `/admin/users/${String(evilId)}/ban`, {
    token: adminJwt,
    body: { reason: '违规', duration: 30 },
  });
  expectStatus(ban, 200, 'admin bans evil');

  return {
    adminJwt,
    aliceJwt,
    aliceId,
    bobJwt,
    bobId,
    charlieJwt,
    evilJwt,
    itemIds: itemIds as [number, number, number, number],
  };
}

// ─── scenarios ───────────────────────────────────────────────────────

async function main() {
  const ctx = await setup();
  const [itemSelfBuy, itemTradingEdit, itemOffShelf, itemNonOwnerEdit] = ctx.itemIds;

  scenario('Banned user write blocked');
  const evilProfile = await call('POST', '/user/profile/update', {
    token: ctx.evilJwt,
    body: { nickname: 'Evil' },
  });
  expectStatus(evilProfile, 403, 'banned user profile/update → 403');

  const evilPublish = await call('POST', '/user/items/publish', {
    token: ctx.evilJwt,
    body: {
      name: '违禁品',
      category: 'misc',
      condition: 'brand_new',
      price: 1,
      description: '不应通过',
      images: ['https://cdn.example.com/items/evil/0.jpg'],
    },
  });
  expectStatus(evilPublish, 403, 'banned user publish → 403');

  const evilOrder = await call('POST', '/user/orders/create', {
    token: ctx.evilJwt,
    body: { item_id: itemSelfBuy },
  });
  expectStatus(evilOrder, 403, 'banned user create order → 403');

  scenario('Self-buy rejected');
  const selfBuy = await call('POST', '/user/orders/create', {
    token: ctx.bobJwt,
    body: { item_id: itemSelfBuy },
  });
  expectStatus(selfBuy, 400, 'bob buys his own item → 400');

  scenario('Duplicate order on same on_sale item rejected');
  const aliceOrder = await call<OrderCreatedData>('POST', '/user/orders/create', {
    token: ctx.aliceJwt,
    body: { item_id: itemSelfBuy },
  });
  expectStatus(aliceOrder, 200, 'alice creates first order → 200');
  const aliceOrderId = aliceOrder.body.data.order_id;

  const charlieDup = await call('POST', '/user/orders/create', {
    token: ctx.charlieJwt,
    body: { item_id: itemSelfBuy },
  });
  expectStatus(charlieDup, 409, 'charlie tries duplicate order → 409');

  scenario('Non-owner / wrong-role order operations');
  const charlieConfirm = await call('POST', `/user/orders/${String(aliceOrderId)}/confirm`, {
    token: ctx.charlieJwt,
  });
  expectStatus(charlieConfirm, 403, 'charlie tries to confirm someone else order → 403');

  const bobCompleteAsBuyer = await call('POST', `/user/orders/${String(aliceOrderId)}/complete`, {
    token: ctx.bobJwt,
  });
  expectStatus(bobCompleteAsBuyer, 403, 'seller tries to complete (buyer-only action) → 403');

  scenario('Wrong-state order op (complete before trading)');
  const earlyComplete = await call('POST', `/user/orders/${String(aliceOrderId)}/complete`, {
    token: ctx.aliceJwt,
  });
  expectStatus(earlyComplete, 409, 'alice completes pending order → 409');

  scenario('Already-sold item cannot be reordered');
  const confirmBeforePay = await call('POST', `/user/orders/${String(aliceOrderId)}/confirm`, {
    token: ctx.bobJwt,
  });
  expectStatus(confirmBeforePay, 409, 'bob confirms before alice pays → 409');

  const aliceOrderPay = await call('POST', `/user/orders/${String(aliceOrderId)}/pay`, {
    token: ctx.aliceJwt,
  });
  expectStatus(aliceOrderPay, 200, 'alice pays → 200');

  const aliceDoublePay = await call('POST', `/user/orders/${String(aliceOrderId)}/pay`, {
    token: ctx.aliceJwt,
  });
  expectStatus(aliceDoublePay, 409, 'alice double-pays → 409');

  const confirm = await call('POST', `/user/orders/${String(aliceOrderId)}/confirm`, {
    token: ctx.bobJwt,
  });
  expectStatus(confirm, 200, 'bob confirms → 200 (trading)');
  const complete = await call('POST', `/user/orders/${String(aliceOrderId)}/complete`, {
    token: ctx.aliceJwt,
  });
  expectStatus(complete, 200, 'alice completes → 200 (sold)');
  const reorder = await call('POST', '/user/orders/create', {
    token: ctx.charlieJwt,
    body: { item_id: itemSelfBuy },
  });
  expectStatus(reorder, 409, 'charlie reorders sold item → 409');

  scenario('Off-shelf rejected when pending order exists');
  const aliceOrderForOffShelf = await call<OrderCreatedData>('POST', '/user/orders/create', {
    token: ctx.aliceJwt,
    body: { item_id: itemOffShelf },
  });
  expectStatus(aliceOrderForOffShelf, 200, 'alice creates pending order → 200');
  const offShelf = await call('POST', `/user/items/${String(itemOffShelf)}/off_shelf`, {
    token: ctx.bobJwt,
  });
  expectStatus(offShelf, 409, 'bob tries to off_shelf with pending order → 409');

  scenario('Edit rejected on trading item');
  const aliceOrderForEdit = await call<OrderCreatedData>('POST', '/user/orders/create', {
    token: ctx.aliceJwt,
    body: { item_id: itemTradingEdit },
  });
  expectStatus(aliceOrderForEdit, 200, 'alice creates pending order → 200');
  const editOrderId = aliceOrderForEdit.body.data.order_id;

  const editOrderPay = await call('POST', `/user/orders/${String(editOrderId)}/pay`, {
    token: ctx.aliceJwt,
  });
  expectStatus(editOrderPay, 200, 'alice pays edit-flow order → 200');

  const confirmForEdit = await call('POST', `/user/orders/${String(editOrderId)}/confirm`, {
    token: ctx.bobJwt,
  });
  expectStatus(confirmForEdit, 200, 'bob confirms → trading');

  const editTrading = await call('POST', `/user/items/${String(itemTradingEdit)}/edit`, {
    token: ctx.bobJwt,
    body: { name: '改个名字' },
  });
  expectStatus(editTrading, 409, 'bob edits trading item → 409');

  scenario('Non-owner edit rejected');
  const charlieEdit = await call('POST', `/user/items/${String(itemNonOwnerEdit)}/edit`, {
    token: ctx.charlieJwt,
    body: { name: '我不是卖家' },
  });
  expectStatus(charlieEdit, 403, 'charlie edits bob item → 403');

  scenario('Restore rejected on non-off_shelf item');
  const restoreOnSale = await call('POST', `/user/items/${String(itemNonOwnerEdit)}/restore`, {
    token: ctx.bobJwt,
  });
  expectStatus(restoreOnSale, 409, 'bob restores on_sale item → 409');

  scenario('404 paths');
  const notFoundItem = await call('GET', '/user/items/999999', { token: ctx.aliceJwt });
  expectStatus(notFoundItem, 404, 'alice fetches missing item → 404');

  const notFoundOrder = await call('GET', '/user/orders/999999', { token: ctx.aliceJwt });
  expectStatus(notFoundOrder, 404, 'alice fetches missing order → 404');

  scenario('Unauthenticated access blocked');
  const noAuth = await call('GET', '/user/profile');
  expectStatus(noAuth, 401, 'GET /user/profile without token → 401');

  console.log('\n✓ All negative scenarios produced expected error codes');
}

try {
  await main();
  await prisma.$disconnect();
  process.exit(0);
} catch (err) {
  console.error('\n✗ Negative-case flow failed:');
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
}
