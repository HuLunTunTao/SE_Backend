/* eslint-disable no-console, @typescript-eslint/explicit-function-return-type */

export {};

// 负向用例脚本：覆盖关闭路径下的状态机和权限检查。
//   1) 重置 DB
//   2) 起 4 个用户（alice 买家 / bob 卖家 / charlie 第三方 / evil 被封号）
//   3) bob 准备 4 件 on_sale 商品，分别用于不同 scenario
//   4) 每个 scenario 校验该返回 400/403/404/409 的接口确实如此
// 任意 step 状态码不符即抛错退出。

import {
  buildTestApp,
  makeCall,
  resetDatabaseSync,
  type CallResult,
} from '../tests/support/api-client';
import {
  bootstrapPersistedAdmin,
  createUploadedImage,
  loginAndVerifyMockUser,
  publishAndApproveItem,
  type OrderCreatedData,
} from '../tests/support/fixtures';

process.env['APP_ENV'] = 'test';

resetDatabaseSync();

const app = await buildTestApp();
const call = makeCall(app);
const { prisma } = await import('../src/database/db-client');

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

async function setup() {
  console.log('\n━━━ SETUP ━━━');

  const { jwt: adminJwt } = await bootstrapPersistedAdmin(call);

  const alice = await loginAndVerifyMockUser(call, 'mock_alice');
  const bob = await loginAndVerifyMockUser(call, 'mock_bob');
  const charlie = await loginAndVerifyMockUser(call, 'mock_charlie');
  const evil = await loginAndVerifyMockUser(call, 'mock_evil');

  const itemIds: number[] = [];
  for (let index = 1; index <= 4; index += 1) {
    const id = await publishAndApproveItem(call, {
      sellerJwt: bob.jwt,
      adminJwt,
      nameSuffix: String(index),
      item: {
        name: `测试商品 ${String(index)}`,
        price: 10 + index,
        description: `第 ${String(index)} 件测试商品。`,
      },
    });
    itemIds.push(id);
  }

  if (itemIds.length !== 4) {
    throw new Error('Setup expected 4 item ids');
  }

  const ban = await call('POST', `/admin/users/${String(evil.userId)}/ban`, {
    token: adminJwt,
    body: { reason: '违规', duration: 30 },
  });
  expectStatus(ban, 200, 'admin bans evil');

  return {
    adminJwt,
    aliceJwt: alice.jwt,
    aliceId: alice.userId,
    bobJwt: bob.jwt,
    bobId: bob.userId,
    charlieJwt: charlie.jwt,
    evilJwt: evil.jwt,
    itemIds: itemIds as [number, number, number, number],
  };
}

async function main() {
  const ctx = await setup();
  const [itemSelfBuy, itemTradingEdit, itemOffShelf, itemNonOwnerEdit] = ctx.itemIds;

  scenario('Banned user write blocked');
  const evilProfile = await call('POST', '/user/profile/update', {
    token: ctx.evilJwt,
    body: { nickname: 'Evil' },
  });
  expectStatus(evilProfile, 403, 'banned user profile/update → 403');

  const evilImageId = await createUploadedImage(ctx.evilJwt, 'evil');
  const evilPublish = await call('POST', '/user/items/publish', {
    token: ctx.evilJwt,
    body: {
      name: '违禁品',
      category: 'misc',
      condition: 'brand_new',
      price: 1,
      description: '不应通过',
      image_ids: [evilImageId],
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
  expectStatus(confirm, 200, 'bob confirms → 200 (shipped)');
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
  // item is now reserved after order creation, off_shelf should still fail (only on_sale/trading allowed)
  const offShelf = await call('POST', `/user/items/${String(itemOffShelf)}/off_shelf`, {
    token: ctx.bobJwt,
  });
  expectStatus(offShelf, 409, 'bob tries to off_shelf reserved item → 409');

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
