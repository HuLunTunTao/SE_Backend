// User orders routes — 验证路由层错误码映射。
// 模拟 service 函数，关注 HTTP 响应而非业务逻辑。

import { Elysia, t } from 'elysia';
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { UserId } from '../../../src/utils/ids';

// ── Mock auth middleware ────────────────────────────────────────────────

// 预先构造插件实例,用 typeof 取其推断类型作为工厂返回类型:
// 既满足 explicit-function-return-type,又保留 .resolve 注入的精确上下文类型(避免退化为裸 Elysia)。
const userAuthPlugin = new Elysia().resolve({ as: 'scoped' }, () => ({
  authenticatedUser: {
    userId: 1 as UserId,
    nickname: 'tester',
    jwt: 'mock.jwt',
    token: { sub: '1', role: 'user' as const, username: 'tester' },
  },
}));
const optionalUserAuthPlugin = new Elysia().resolve({ as: 'scoped' }, () => ({
  authenticatedUser: null,
}));

await mock.module('../../../src/middleware/auth-user', () => ({
  createUserAuthPlugin: (): typeof userAuthPlugin => userAuthPlugin,
  createOptionalUserAuthPlugin: (): typeof optionalUserAuthPlugin => optionalUserAuthPlugin,
  createUserLoginPayload: (v: unknown): unknown => v,
  userLoginBodySchema: t.Object({ code: t.String() }),
  devLoginBodySchema: t.Object({ user_id: t.Number() }),
  loginUserAndIssueToken: (): Promise<{
    ok: true;
    value: { userId: number; jwt: string; isNewUser: boolean; role: string };
  }> =>
    Promise.resolve({
      ok: true,
      value: { userId: 1, jwt: 'x', isNewUser: false, role: 'user' },
    }),
  loginDevUserAndIssueToken: (): Promise<{
    ok: true;
    value: { userId: number; jwt: string; isNewUser: boolean; role: string };
  }> =>
    Promise.resolve({
      ok: true,
      value: { userId: 1, jwt: 'x', isNewUser: false, role: 'user' },
    }),
  logoutUser: (): { userId: number } => ({ userId: 1 }),
}));

await mock.module('../../../src/middleware/auth-shared', () => ({
  authJwtPlugin: new Elysia().resolve(() => ({ authJwt: {} })),
  AuthJwt: class {},
  authJwtPluginName: 'authJwt',
}));

await mock.module('../../../src/utils/logger', () => ({
  logger: {
    info: (): void => {
      /* 测试桩:无需记录日志 */
    },
    warn: (): void => {
      /* 测试桩:无需记录日志 */
    },
    error: (): void => {
      /* 测试桩:无需记录日志 */
    },
  },
  requestContext: { getStore: (): { requestId: string } => ({ requestId: 'req_test' }) },
  runWithRequestId: (_id: string, fn: () => unknown): unknown => fn(),
}));

// ── Mock services ───────────────────────────────────────────────────────

const createOrderMock = mock(
  (): Promise<
    | {
        ok: true;
        value: {
          order_id: number;
          item_id: number;
          buyer_id: number;
          seller_id: number;
          status: string;
          price_at_order: string;
          created_at: number;
        };
      }
    | { ok: false; error: string }
  > =>
    Promise.resolve({
      ok: true,
      value: {
        order_id: 1,
        item_id: 100,
        buyer_id: 1,
        seller_id: 2,
        status: 'pending_payment',
        price_at_order: '99.00',
        created_at: 1_700_000_000,
      },
    }),
);
const payOrderMock = mock(
  (): Promise<
    | {
        ok: true;
        value: {
          order_id: number;
          status: string;
          paid_at: number;
          payment_txn_id: string;
          wallet_balance: string;
          escrow_amount: string;
        };
      }
    | { ok: false; error: string }
  > =>
    Promise.resolve({
      ok: true,
      value: {
        order_id: 1,
        status: 'escrowed',
        paid_at: 1,
        payment_txn_id: 'MOCK-PAY-xxx',
        wallet_balance: '9.01',
        escrow_amount: '0.99',
      },
    }),
);
const listMyOrdersMock = mock(() =>
  Promise.resolve({
    ok: true,
    value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
  }),
);
const getMyOrderDetailMock = mock(() => Promise.resolve({ ok: true, value: {} }));
const confirmOrderBySellerMock = mock(() =>
  Promise.resolve({
    ok: true,
    value: { order_id: 1, status: 'shipped', item_id: 100, item_status: 'trading' },
  }),
);
const cancelOrderMock = mock(
  (): Promise<
    | {
        ok: true;
        value: { order_id: number; status: string; item_id: number; item_status: string };
      }
    | { ok: false; error: string }
  > =>
    Promise.resolve({
      ok: true,
      value: { order_id: 1, status: 'cancelled', item_id: 100, item_status: 'on_sale' },
    }),
);
const completeOrderByBuyerMock = mock(
  (): Promise<
    | {
        ok: true;
        value: { order_id: number; status: string; item_id: number; item_status: string };
      }
    | { ok: false; error: string }
  > =>
    Promise.resolve({
      ok: true,
      value: { order_id: 1, status: 'completed', item_id: 100, item_status: 'sold' },
    }),
);

await mock.module('../../../src/modules/user/services/order.service', () => ({
  createOrder: createOrderMock,
  listMyOrders: listMyOrdersMock,
  getMyOrderDetail: getMyOrderDetailMock,
  confirmOrderBySeller: confirmOrderBySellerMock,
  cancelOrder: cancelOrderMock,
  completeOrderByBuyer: completeOrderByBuyerMock,
  sendOrderEvent: mock(() => Promise.resolve()),
}));

await mock.module('../../../src/modules/user/services/payment.service', () => ({
  payOrder: payOrderMock,
  refundPaidOrderInTx: mock(() => Promise.resolve()),
  settleEscrowToSellerInTx: mock(() => Promise.resolve({ ok: true, value: undefined })),
}));

await mock.module('../../../src/modules/user/services/user-account.service', () => ({
  getUserProfile: mock(() => Promise.resolve({ ok: true, value: {} })),
  updateUserProfile: mock(() => Promise.resolve({ ok: true, value: {} })),
}));

await mock.module('../../../src/modules/user/services/item-browse.service', () => ({
  browseItems: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getItemDetailForBuyer: mock(() => Promise.resolve({ ok: true, value: {} })),
}));

await mock.module('../../../src/modules/user/services/item-management.service', () => ({
  publishItem: mock(() =>
    Promise.resolve({ ok: true, value: { item_id: 1, status: 'pending_review', created_at: 1 } }),
  ),
  listMyItems: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getMyItemDetail: mock(() => Promise.resolve({ ok: true, value: {} })),
  editItem: mock(() => Promise.resolve({ ok: true, value: {} })),
  offShelfMyItem: mock(() => Promise.resolve({ ok: true, value: {} })),
  restoreMyItem: mock(() => Promise.resolve({ ok: true, value: {} })),
  changeItemPrice: mock(() =>
    Promise.resolve({
      ok: true,
      value: { item_id: 1, item_price: '99.00', order_id: null, order_price: null },
    }),
  ),
}));

await mock.module('../../../src/modules/user/services/item-report.service', () => ({
  submitItemReport: mock(() =>
    Promise.resolve({
      ok: true,
      value: { report_id: 1, item_id: 1, status: 'pending', created_at: 1 },
    }),
  ),
  listMyReports: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/modules/user/services/wallet.service', () => ({
  getWalletBalance: mock(() =>
    Promise.resolve({
      ok: true,
      value: { available_balance: '1000.00', frozen_balance: '0.00', status: 'normal' },
    }),
  ),
  listWalletTransactions: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/modules/user/services/seller-statistics.service', () => ({
  getSellerStatistics: mock(() =>
    Promise.resolve({
      ok: true,
      value: {
        on_sale_count: 0,
        off_shelf_count: 0,
        completed_order_count: 0,
        total_gmv: 0,
        in_progress_order_count: 0,
      },
    }),
  ),
}));

await mock.module('../../../src/modules/user/services/email-verification.service', () => ({
  sendVerificationCode: mock(() =>
    Promise.resolve({
      ok: true,
      value: { email: 'a@cau.edu.cn', cooldown_seconds: 60, expires_in: 600 },
    }),
  ),
  verifyEmailCode: mock(() =>
    Promise.resolve({
      ok: true,
      value: {
        jwt: 'x',
        expires_in: 7200,
        user_id: 1,
        role: 'user',
        email: 'a@cau.edu.cn',
        email_verified_at: 1,
      },
    }),
  ),
}));

await mock.module('../../../src/modules/user/services/verification-appeal.service', () => ({
  submitVerificationAppeal: mock(() =>
    Promise.resolve({ ok: true, value: { appeal_id: 1, status: 'pending', created_at: 1 } }),
  ),
  getLatestVerificationAppeal: mock(() => Promise.resolve({ ok: true, value: {} })),
  getMyVerificationAppeal: mock(() => Promise.resolve({ ok: true, value: {} })),
  claimApprovedVerificationAppeal: mock(() => Promise.resolve({ ok: true, value: {} })),
}));

await mock.module('../../../src/modules/user/services/chat/conversation.service', () => ({
  startConversation: mock(() => Promise.resolve({ ok: true, value: {} })),
  listConversations: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getConversation: mock(() => Promise.resolve({ ok: true, value: {} })),
  markRead: mock(() => Promise.resolve({ ok: true, value: {} })),
}));

await mock.module('../../../src/modules/user/services/chat/message.service', () => ({
  sendMessage: mock(() => Promise.resolve({ ok: true, value: {} })),
  listMessages: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/config/env', () => ({
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://localhost:5432/swe_test',
  DEV_AUTH_CONFIG: { enabled: false },
  AUTH_JWT_CONFIG: { secret: 't', expiresIn: '2h', issuer: 'x', audience: 'x' },
  IMAGE_STORAGE_CONFIG: {
    maxBytes: 5_000_000,
    allowedMimes: ['image/jpeg', 'image/png', 'image/webp'],
    cacheMaxAgeSeconds: 3600,
    storage: {
      provider: 'cos',
      cos: {
        bucket: '',
        region: '',
        secretId: '',
        secretKey: '',
        prefix: '',
        publicBaseUrl: '',
        storageClass: 'STANDARD',
        uploadPolicyTtlSeconds: 600,
        orphanRetentionHours: 24,
        orphanCleanupIntervalHours: 6,
        orphanCleanupBatchSize: 100,
      },
    },
  },
  IMAGE_SEARCH_CONFIG: { enabled: false },
  ALTCHA_CONFIG: { enabled: false },
  GLM_EMBEDDING_CONFIG: { defaultDimensions: 1024 },
  WECHAT_MINI_PROGRAM_CONFIG: { appId: '', appSecret: '' },
  EMAIL_SENDER_CONFIG: { host: 'localhost', port: 587, user: '', pass: '', from: 'test@test.com' },
  EMAIL_VERIFICATION_CONFIG: { codeLength: 6, codeTTLSeconds: 600, sendCooldownSeconds: 60 },
  APP_CONFIG: {},
  FIRST_ADMIN: { username: 'admin', password: 'admin' },
  LOGGER_CONFIG: { level: 'silent' },
}));

// ── Build app ───────────────────────────────────────────────────────────

const userApp = (await import('../../../src/modules/user/user-index')).default;
const app = new Elysia({ prefix: '/api/v1' }).use(userApp);

interface CallResult {
  status: number;
  body: { code: number; message: string; data: unknown; request_id: string };
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<CallResult> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const resp = await app.handle(new Request(`http://localhost/api/v1${path}`, init));
  const text = await resp.text();
  let parsed: CallResult['body'];
  try {
    parsed = JSON.parse(text) as CallResult['body'];
  } catch {
    parsed = { code: resp.status, message: text, data: {}, request_id: 'req_unknown' };
  }
  return { status: resp.status, body: parsed };
}

// ── Tests ───────────────────────────────────────────────────────────────

beforeEach(() => {
  for (const m of [
    createOrderMock,
    payOrderMock,
    listMyOrdersMock,
    getMyOrderDetailMock,
    confirmOrderBySellerMock,
    cancelOrderMock,
    completeOrderByBuyerMock,
  ]) {
    m.mockReset();
  }
  createOrderMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: {
        order_id: 1,
        item_id: 100,
        buyer_id: 1,
        seller_id: 2,
        status: 'pending_payment',
        price_at_order: '99.00',
        created_at: 1,
      },
    }),
  );
  payOrderMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: {
        order_id: 1,
        status: 'escrowed',
        paid_at: 1,
        payment_txn_id: 'MOCK-PAY-xxx',
        wallet_balance: '9.01',
        escrow_amount: '0.99',
      },
    }),
  );
  listMyOrdersMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  );
  getMyOrderDetailMock.mockImplementation(() => Promise.resolve({ ok: true, value: {} }));
  confirmOrderBySellerMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { order_id: 1, status: 'shipped', item_id: 100, item_status: 'trading' },
    }),
  );
  cancelOrderMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { order_id: 1, status: 'cancelled', item_id: 100, item_status: 'on_sale' },
    }),
  );
  completeOrderByBuyerMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { order_id: 1, status: 'completed', item_id: 100, item_status: 'sold' },
    }),
  );
});

describe('POST /user/orders/create', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/user/orders/create', { item_id: 100 });
    expect(result.status).toBe(200);
  });

  test('item not found → 404', async () => {
    createOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'not_found' }));
    const result = await call('POST', '/user/orders/create', { item_id: 999 });
    expect(result.status).toBe(404);
  });

  test('forbidden → 403', async () => {
    createOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'forbidden' }));
    const result = await call('POST', '/user/orders/create', { item_id: 100 });
    expect(result.status).toBe(403);
  });

  test('conflict → 409', async () => {
    createOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'conflict' }));
    const result = await call('POST', '/user/orders/create', { item_id: 100 });
    expect(result.status).toBe(409);
  });

  test('invalid_params → 400', async () => {
    createOrderMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'invalid_params' }),
    );
    const result = await call('POST', '/user/orders/create', { item_id: 100 });
    expect(result.status).toBe(400);
  });
});

describe('POST /user/orders/:order_id/pay', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/user/orders/1/pay');
    expect(result.status).toBe(200);
  });

  test('forbidden → 403', async () => {
    payOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'forbidden' }));
    const result = await call('POST', '/user/orders/1/pay');
    expect(result.status).toBe(403);
  });

  test('insufficient balance → 409', async () => {
    payOrderMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'insufficient_balance' }),
    );
    const result = await call('POST', '/user/orders/1/pay');
    expect(result.status).toBe(409);
  });

  test('not_found → 404', async () => {
    payOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'not_found' }));
    const result = await call('POST', '/user/orders/1/pay');
    expect(result.status).toBe(404);
  });
});

describe('POST /user/orders/:order_id/cancel', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/user/orders/1/cancel', { reason: '不想要了' });
    expect(result.status).toBe(200);
  });

  test('forbidden → 403', async () => {
    cancelOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'forbidden' }));
    const result = await call('POST', '/user/orders/1/cancel', { reason: 'x' });
    expect(result.status).toBe(403);
  });

  test('conflict → 409', async () => {
    cancelOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'conflict' }));
    const result = await call('POST', '/user/orders/1/cancel', { reason: 'x' });
    expect(result.status).toBe(409);
  });
});

describe('POST /user/orders/:order_id/confirm_receipt', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/user/orders/1/confirm_receipt');
    expect(result.status).toBe(200);
  });

  test('forbidden → 403', async () => {
    completeOrderByBuyerMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'forbidden' }),
    );
    const result = await call('POST', '/user/orders/1/confirm_receipt');
    expect(result.status).toBe(403);
  });

  test('conflict → 409', async () => {
    completeOrderByBuyerMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'conflict' }),
    );
    const result = await call('POST', '/user/orders/1/confirm_receipt');
    expect(result.status).toBe(409);
  });
});

describe('GET /user/my/orders', () => {
  test('success → 200', async () => {
    const result = await call('GET', '/user/my/orders');
    expect(result.status).toBe(200);
  });
});
