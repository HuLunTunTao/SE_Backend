// Admin 模块集成测试。
// 覆盖：bootstrap 关闭、权限边界、register/change_password、ban/unban、item review、order close、audit log。

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { buildTestApp, makeCall, resetDatabaseSync, type CallFn } from './support/api-client';
import {
  bootstrapPersistedAdmin,
  loginAndVerifyMockUser,
  publishAndApproveItem,
  type AdminLoginData,
  type ItemPublishedData,
  type OrderCreatedData,
} from './support/fixtures';

process.env['WECHAT_MOCK_ENABLED'] = 'true';
process.env['EMAIL_MOCK_ENABLED'] = 'true';

resetDatabaseSync();

const app = await buildTestApp();
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');

interface UserListItem {
  user_id: number;
  nickname: string;
  status: string;
}

interface UserListData {
  list: UserListItem[];
}

interface UserDetailData {
  user_id: number;
  status: string;
  banned_reason: string | null;
  banned_until: number | null;
}

interface OperationLogItem {
  log_id: number;
  admin_id: number;
  operation: string;
  target_type: string;
  target_id: number;
  created_at: number;
}

interface OperationLogListData {
  list: OperationLogItem[];
}

interface ItemDetailData {
  item_id: number;
  status: string;
}

interface OrderDetailForAdmin {
  order_id: number;
  status: string;
  closed_reason: string | null;
  closed_by_admin_id: number | null;
}

let adminJwt = '';
let bobJwt = '';
let adminUserCounter = 0;
let mockUserCounter = 0;

async function makeMockUser(): Promise<{ jwt: string; userId: number; code: string }> {
  mockUserCounter += 1;
  const code = `mock_admin_test_${String(mockUserCounter)}`;
  const result = await loginAndVerifyMockUser(call, code);
  return { jwt: result.jwt, userId: result.userId, code };
}

async function bobPublishItem(): Promise<number> {
  adminUserCounter += 1;
  const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
    token: bobJwt,
    body: {
      name: `审核测试商品 ${String(adminUserCounter)}`,
      category: 'misc',
      condition: 'cosmetic_damage',
      price: 50 + adminUserCounter,
      description: 'admin review test',
      images: [`https://cdn.example.com/items/admin-test/${String(adminUserCounter)}.jpg`],
    },
  });
  expect(publish.status).toBe(200);
  expect(publish.body.data.status).toBe('pending_review');
  return publish.body.data.item_id;
}

beforeAll(async () => {
  ({ jwt: adminJwt } = await bootstrapPersistedAdmin(call));

  // bob 作为卖家用于产生 pending_review / on_sale 商品和后续订单。需要邮箱认证后才能调写接口。
  const bob = await loginAndVerifyMockUser(call, 'admin_test_bob');
  bobJwt = bob.jwt;
  await call('POST', '/user/profile/update', {
    token: bobJwt,
    body: { nickname: 'Bob', contact: 'wechat:bob' },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('admin authentication & permissions', () => {
  test('bootstrap admin login is closed once a real admin exists', async () => {
    const result = await call('POST', '/admin/login', {
      body: { username: 'admin', password: 'password123' },
    });
    expect(result.status).toBe(401);
  });

  test('GET /admin/profile without token returns 401', async () => {
    const result = await call('GET', '/admin/profile');
    expect(result.status).toBe(401);
  });

  test('GET /admin/profile with a regular user token returns 403', async () => {
    const user = await makeMockUser();
    const result = await call('GET', '/admin/profile', { token: user.jwt });
    expect(result.status).toBe(403);
  });

  test('GET /admin/profile with real admin token returns admin info', async () => {
    interface ProfileData {
      admin_id: number;
      username: string;
    }
    const result = await call<ProfileData>('GET', '/admin/profile', { token: adminJwt });
    expect(result.status).toBe(200);
    expect(result.body.data.username).toBe('rootadmin');
    expect(result.body.data.admin_id).toBeGreaterThan(0);
  });
});

describe('admin registration & password change', () => {
  test('register new admin → re-login → change password → re-login with new password', async () => {
    const username = 'staff_admin_a';
    const initial = 'staffpass1234';
    const updated = 'staffpass5678';

    const register = await call('POST', '/admin/register', {
      token: adminJwt,
      body: { username, password: initial },
    });
    expect(register.status).toBe(200);

    const firstLogin = await call<AdminLoginData>('POST', '/admin/login', {
      body: { username, password: initial },
    });
    expect(firstLogin.status).toBe(200);
    const staffJwt = firstLogin.body.data.jwt;

    const wrongOld = await call('POST', '/admin/change_password', {
      token: staffJwt,
      body: { old_password: 'wrongpass1', new_password: updated },
    });
    expect(wrongOld.status).toBe(401);

    const change = await call('POST', '/admin/change_password', {
      token: staffJwt,
      body: { old_password: initial, new_password: updated },
    });
    expect(change.status).toBe(200);

    const oldPasswordLogin = await call('POST', '/admin/login', {
      body: { username, password: initial },
    });
    expect(oldPasswordLogin.status).toBe(401);

    const newPasswordLogin = await call('POST', '/admin/login', {
      body: { username, password: updated },
    });
    expect(newPasswordLogin.status).toBe(200);
  });

  test('register duplicate admin username returns 409', async () => {
    const username = 'staff_admin_dup';
    const first = await call('POST', '/admin/register', {
      token: adminJwt,
      body: { username, password: 'staffpass1234' },
    });
    expect(first.status).toBe(200);

    const second = await call('POST', '/admin/register', {
      token: adminJwt,
      body: { username, password: 'anotherpass1' },
    });
    expect(second.status).toBe(409);
  });
});

describe('admin user management', () => {
  test('list users returns paginated payload', async () => {
    const result = await call<UserListData>('GET', '/admin/users?page=1&page_size=20', {
      token: adminJwt,
    });
    expect(result.status).toBe(200);
    expect(Array.isArray(result.body.data.list)).toBe(true);
    expect(result.body.data.list.length).toBeGreaterThan(0);
  });

  test('ban user (30d) sets banned_until and blocks user write actions', async () => {
    const target = await makeMockUser();

    const ban = await call('POST', `/admin/users/${String(target.userId)}/ban`, {
      token: adminJwt,
      body: { reason: '违规', duration: 30 },
    });
    expect(ban.status).toBe(200);

    const detail = await call<UserDetailData>('GET', `/admin/users/${String(target.userId)}`, {
      token: adminJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('banned');
    expect(detail.body.data.banned_until).toBeGreaterThan(0);
    expect(detail.body.data.banned_reason).toBe('违规');

    const blockedWrite = await call('POST', '/user/profile/update', {
      token: target.jwt,
      body: { nickname: 'BannedUser' },
    });
    expect(blockedWrite.status).toBe(403);
  });

  test('ban user permanent (duration=-1) leaves banned_until null', async () => {
    const target = await makeMockUser();

    const ban = await call('POST', `/admin/users/${String(target.userId)}/ban`, {
      token: adminJwt,
      body: { reason: '永封', duration: -1 },
    });
    expect(ban.status).toBe(200);

    const detail = await call<UserDetailData>('GET', `/admin/users/${String(target.userId)}`, {
      token: adminJwt,
    });
    expect(detail.body.data.status).toBe('banned');
    expect(detail.body.data.banned_until).toBeNull();
  });

  test('unban restores user to active and unblocks writes', async () => {
    const target = await makeMockUser();

    const ban = await call('POST', `/admin/users/${String(target.userId)}/ban`, {
      token: adminJwt,
      body: { reason: '临时', duration: 7 },
    });
    expect(ban.status).toBe(200);

    const unban = await call('POST', `/admin/users/${String(target.userId)}/unban`, {
      token: adminJwt,
    });
    expect(unban.status).toBe(200);

    const detail = await call<UserDetailData>('GET', `/admin/users/${String(target.userId)}`, {
      token: adminJwt,
    });
    expect(detail.body.data.status).toBe('active');
    expect(detail.body.data.banned_until).toBeNull();

    const writeAfter = await call('POST', '/user/profile/update', {
      token: target.jwt,
      body: { nickname: 'BackToActive' },
    });
    expect(writeAfter.status).toBe(200);
  });
});

describe('admin item moderation', () => {
  test('approve pending_review item → on_sale, audit log written', async () => {
    const itemId = await bobPublishItem();

    const approve = await call('POST', `/admin/items/${String(itemId)}/review`, {
      token: adminJwt,
      body: { action: 'approve' },
    });
    expect(approve.status).toBe(200);

    const detail = await call<ItemDetailData>('GET', `/admin/items/${String(itemId)}`, {
      token: adminJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('on_sale');

    const logs = await call<OperationLogListData>(
      'GET',
      '/admin/operation_logs?action=item_review&target_type=item&page=1&page_size=20',
      { token: adminJwt },
    );
    expect(logs.status).toBe(200);
    const matching = logs.body.data.list.find(
      (entry) => entry.target_type === 'item' && entry.target_id === itemId,
    );
    expect(matching).toBeDefined();
    expect(matching?.operation).toBe('item_review');
  });

  test('reject pending_review item → rejected', async () => {
    const itemId = await bobPublishItem();

    const reject = await call('POST', `/admin/items/${String(itemId)}/review`, {
      token: adminJwt,
      body: { action: 'reject', reason: '描述不清' },
    });
    expect(reject.status).toBe(200);

    const detail = await call<ItemDetailData>('GET', `/admin/items/${String(itemId)}`, {
      token: adminJwt,
    });
    expect(detail.body.data.status).toBe('rejected');
  });

  test('admin off_shelf removes on_sale item', async () => {
    const itemId = await bobPublishItem();
    const approve = await call('POST', `/admin/items/${String(itemId)}/review`, {
      token: adminJwt,
      body: { action: 'approve' },
    });
    expect(approve.status).toBe(200);

    const offShelf = await call('POST', `/admin/items/${String(itemId)}/off_shelf`, {
      token: adminJwt,
      body: { reason: '违规' },
    });
    expect(offShelf.status).toBe(200);

    const detail = await call<ItemDetailData>('GET', `/admin/items/${String(itemId)}`, {
      token: adminJwt,
    });
    expect(detail.body.data.status).toBe('off_shelf');
  });
});

describe('admin order management', () => {
  test('close pending order → closed with admin id stamped', async () => {
    const buyer = await makeMockUser();
    const itemId = await publishAndApproveItem(call, {
      sellerJwt: bobJwt,
      adminJwt,
      nameSuffix: `close_pending_${String(adminUserCounter)}`,
    });

    const order = await call<OrderCreatedData>('POST', '/user/orders/create', {
      token: buyer.jwt,
      body: { item_id: itemId },
    });
    expect(order.status).toBe(200);
    const orderId = order.body.data.order_id;

    const close = await call('POST', `/admin/orders/${String(orderId)}/close`, {
      token: adminJwt,
      body: { reason: '违规交易' },
    });
    expect(close.status).toBe(200);

    const detail = await call<OrderDetailForAdmin>('GET', `/admin/orders/${String(orderId)}`, {
      token: adminJwt,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('closed');
    expect(detail.body.data.closed_reason).toBe('违规交易');
    expect(detail.body.data.closed_by_admin_id).toBeGreaterThan(0);
  });

  test('close completed order → 409', async () => {
    const buyer = await makeMockUser();
    const itemId = await publishAndApproveItem(call, {
      sellerJwt: bobJwt,
      adminJwt,
      nameSuffix: `close_completed_${String(adminUserCounter)}`,
    });

    const order = await call<OrderCreatedData>('POST', '/user/orders/create', {
      token: buyer.jwt,
      body: { item_id: itemId },
    });
    expect(order.status).toBe(200);
    const orderId = order.body.data.order_id;

    await call('POST', `/user/orders/${String(orderId)}/pay`, { token: buyer.jwt });
    await call('POST', `/user/orders/${String(orderId)}/confirm`, { token: bobJwt });
    await call('POST', `/user/orders/${String(orderId)}/complete`, { token: buyer.jwt });

    const close = await call('POST', `/admin/orders/${String(orderId)}/close`, {
      token: adminJwt,
      body: { reason: '试图关闭已完成的' },
    });
    expect(close.status).toBe(409);
  });
});

describe('admin operation logs', () => {
  test('list logs filtered by action returns matching entries', async () => {
    const target = await makeMockUser();
    const ban = await call('POST', `/admin/users/${String(target.userId)}/ban`, {
      token: adminJwt,
      body: { reason: '日志测试', duration: 1 },
    });
    expect(ban.status).toBe(200);

    const logs = await call<OperationLogListData>(
      'GET',
      '/admin/operation_logs?action=user_ban&target_type=user&page=1&page_size=20',
      { token: adminJwt },
    );
    expect(logs.status).toBe(200);
    const matching = logs.body.data.list.find(
      (entry) => entry.target_type === 'user' && entry.target_id === target.userId,
    );
    expect(matching).toBeDefined();
    expect(matching?.operation).toBe('user_ban');
  });
});
