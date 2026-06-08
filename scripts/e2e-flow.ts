/* eslint-disable no-console, @typescript-eslint/explicit-function-return-type */

export {};

// 端到端冒烟脚本：买家/卖家完整链路 + 管理员审核 + 模拟支付。
//   1) prisma migrate reset 拉一张干净的库
//   2) 在进程内构造 Elysia app（不 listen，直接 .handle()）
//   3) 顺序：admin login → user mock login(×2) → publish → review →
//      browse → order create → mock pay → confirm → complete
// 任意 step 不为 200 即抛错退出。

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
  type ItemPublishedData,
  type OrderCreatedData,
  type OrderPaymentData,
  type OrderTransitionData,
} from '../tests/support/fixtures';

process.env['APP_ENV'] = 'test';

resetDatabaseSync();

const app = await buildTestApp();
const call = makeCall(app);
const { prisma } = await import('../src/database/db-client');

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

interface BuyerItemListData {
  list: { item_id: number; status: string }[];
}

async function main() {
  step('Bootstrap admin → persist real admin → login as real admin');
  const { jwt: adminJwt } = await bootstrapPersistedAdmin(call);

  step('Alice (buyer) login + email verify via mock');
  const alice = await loginAndVerifyMockUser(call, 'mock_alice');
  const aliceJwt = alice.jwt;
  const aliceId = alice.userId;

  step('Bob (seller) login + email verify via mock');
  const bob = await loginAndVerifyMockUser(call, 'mock_bob');
  const bobJwt = bob.jwt;
  const bobId = bob.userId;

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
  const imageId = await createUploadedImage(bobJwt, 'e2e-flow');
  const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
    token: bobJwt,
    body: {
      name: '数据库系统概念（第7版）',
      category: 'book',
      condition: 'cosmetic_damage',
      price: 35,
      description: '封面有轻微磨损，内页全新，无笔记。',
      image_ids: [imageId],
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
  expectOk(orderCreate.body.data.status === 'pending_payment', 'order is pending_payment');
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
  expectOk(pay.body.data.status === 'escrowed', 'order is escrowed after pay');
  expectOk(pay.body.data.wallet_balance === 1000 - 35, 'wallet balance reduced');

  step('Bob confirms order (escrowed → shipped)');
  const confirm = await call<OrderTransitionData>(
    'POST',
    `/user/orders/${String(orderId)}/confirm`,
    { token: bobJwt },
  );
  logCall('POST', `/user/orders/${String(orderId)}/confirm`, confirm);
  expectOk(confirm.status === 200, 'confirm should be 200');
  expectOk(confirm.body.data.status === 'shipped', 'order is shipped');
  expectOk(confirm.body.data.item_status === 'trading', 'item is trading');

  step('Alice completes order (shipped → completed)');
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
