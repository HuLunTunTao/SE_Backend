// Admin items routes — 验证路由层错误码映射和鉴权边界。
// 模拟 service 函数，关注 HTTP 响应而非业务逻辑。

import { Elysia, t } from 'elysia';
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AdminId } from '../../../src/utils/ids';

// ── Mock auth middleware ────────────────────────────────────────────────

await mock.module('../../../src/middleware/auth-admin', () => ({
  createAdminAuthPlugin: (): Elysia =>
    new Elysia().resolve({ as: 'scoped' }, () => ({
      authenticatedAdmin: {
        adminId: 1 as AdminId,
        username: 'testadmin',
        jwt: 'mock.jwt',
        token: { sub: '1', role: 'admin' as const, username: 'testadmin' },
      },
    })) as unknown as Elysia,
  createAdminLoginPayload: (v: unknown): unknown => v,
  adminLoginBodySchema: t.Object({ username: t.String(), password: t.String() }),
  loginAdminAndIssueToken: (): Promise<{
    ok: true;
    value: { jwt: string; adminId: number };
  }> => Promise.resolve({ ok: true, value: { jwt: 'x', adminId: 1 } }),
  logoutAdmin: (): { username: string } => ({ username: 'x' }),
}));

await mock.module('../../../src/middleware/auth-shared', () => ({
  authJwtPlugin: new Elysia().resolve(() => ({ authJwt: {} })),
  AuthJwt: class {},
  authJwtPluginName: 'authJwt',
}));

await mock.module('../../../src/middleware/password-policy', () => ({
  createPasswordPolicyPlugin: (): Elysia => new Elysia(),
}));

// ── Mock admin services ─────────────────────────────────────────────────

const reviewItemMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);
const offShelfItemMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);
const restoreItemMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);
const listItemsForAdminMock = mock(
  (): Promise<
    | {
        ok: true;
        value: {
          list: never[];
          pagination: { page: number; page_size: number; total: number; total_pages: number };
        };
      }
    | { ok: false; error: string }
  > =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
);
const getItemDetailForAdminMock = mock(
  (): Promise<{ ok: true; value: object } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: {} }),
);
const closeOrderMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);
const listOrdersForAdminMock = mock(() =>
  Promise.resolve({
    ok: true,
    value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
  }),
);

await mock.module('../../../src/modules/admin/services/item-moderation.service', () => ({
  reviewItem: reviewItemMock,
  offShelfItem: offShelfItemMock,
  restoreItem: restoreItemMock,
  listItemsForAdmin: listItemsForAdminMock,
  getItemDetailForAdmin: getItemDetailForAdminMock,
}));

await mock.module('../../../src/modules/admin/services/order-management.service', () => ({
  closeOrder: closeOrderMock,
  listOrdersForAdmin: listOrdersForAdminMock,
  getOrderDetailForAdmin: mock(() => Promise.resolve({ ok: true, value: {} })),
  markDisputed: mock(() => Promise.resolve({ ok: true, value: {} })),
  resolveDispute: mock(() => Promise.resolve({ ok: true, value: {} })),
}));

await mock.module('../../../src/modules/admin/services/user-management.service', () => ({
  listUsers: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getUserDetail: mock(() => Promise.resolve({ ok: true, value: {} })),
  banUser: mock(() => Promise.resolve({ ok: true, value: {} })),
  unbanUser: mock(() => Promise.resolve({ ok: true, value: {} })),
  revokeEmailVerification: mock(() => Promise.resolve({ ok: true, value: {} })),
  listUserPunishments: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  listUserItems: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  listUserOrders: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/modules/admin/services/report-management.service', () => ({
  listReports: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getReportDetail: mock(() => Promise.resolve({ ok: true, value: {} })),
  handleReport: mock(() => Promise.resolve({ ok: true, value: undefined })),
}));

await mock.module('../../../src/modules/admin/services/appeal-management.service', () => ({
  listAppeals: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getAppealDetail: mock(() => Promise.resolve({ ok: true, value: {} })),
  handleAppeal: mock(() => Promise.resolve({ ok: true, value: undefined })),
}));

await mock.module('../../../src/modules/admin/services/operation-log.service', () => ({
  listOperationLogs: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  writeLog: mock(() => Promise.resolve()),
}));

await mock.module('../../../src/modules/admin/services/statistics.service', () => ({
  getOverviewStats: mock(() => Promise.resolve({ ok: true, value: {} })),
  getTrends: mock(() => Promise.resolve({ ok: true, value: [] })),
  getHotCategories: mock(() => Promise.resolve({ ok: true, value: [] })),
}));

await mock.module('../../../src/modules/admin/services/admin-account.service', () => ({
  findAdminProfileById: mock(() => Promise.resolve({ ok: true, value: {} })),
  changeAdminPassword: mock(() => Promise.resolve({ ok: true, value: undefined })),
  bootstrapFirstAdmin: mock(() => Promise.resolve({ ok: true, value: {} })),
  registerAdmin: mock(() => Promise.resolve({ ok: true, value: {} })),
  deleteAdmin: mock(() => Promise.resolve({ ok: true, value: undefined })),
  listAdmins: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/modules/admin/services/wallet-management.service', () => ({
  adjustWallet: mock(() => Promise.resolve({ ok: true, value: {} })),
  getUserWallet: mock(() => Promise.resolve({ ok: true, value: {} })),
  listWalletTransactions: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  listWallets: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  getWalletDetail: mock(() => Promise.resolve({ ok: true, value: {} })),
  listAllTransactions: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/modules/admin/services/conversation-management.service', () => ({
  getOrderForConversationAccess: mock(() => Promise.resolve(null)),
  hideMessage: mock(() => Promise.resolve({ ok: true, value: undefined })),
  listConversationMessages: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  listOrderConversations: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  verifyConversationBelongsToOrder: mock(() => Promise.resolve(false)),
}));

await mock.module('../../../src/modules/admin/services/review-management.service', () => ({
  hideReview: mock(() => Promise.resolve({ ok: true, value: undefined })),
  listReviews: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  restoreReview: mock(() => Promise.resolve({ ok: true, value: undefined })),
}));

await mock.module('../../../src/modules/admin/services/image-management.service', () => ({
  listImages: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
  restoreImage: mock(() => Promise.resolve({ ok: true, value: undefined })),
  softDeleteImage: mock(() => Promise.resolve({ ok: true, value: undefined })),
}));

await mock.module('../../../src/modules/admin/services/category-management.service', () => ({
  createCategory: mock(() => Promise.resolve({ ok: true, value: {} })),
  deleteCategory: mock(() => Promise.resolve({ ok: true, value: undefined })),
  listCategories: mock(() => Promise.resolve({ ok: true, value: { categories: [] } })),
  updateCategory: mock(() => Promise.resolve({ ok: true, value: {} })),
}));

await mock.module('../../../src/modules/admin/services/banned-keyword-management.service', () => ({
  createBannedKeyword: mock(() => Promise.resolve({ ok: true, value: {} })),
  deleteBannedKeyword: mock(() => Promise.resolve({ ok: true, value: undefined })),
  listBannedKeywords: mock(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  ),
}));

await mock.module('../../../src/utils/logger', () => ({
  logger: {
    info: (): void => {
      /* no-op */
    },
    warn: (): void => {
      /* no-op */
    },
    error: (): void => {
      /* no-op */
    },
  },
  requestContext: { getStore: (): { requestId: string } => ({ requestId: 'req_test' }) },
  runWithRequestId: (_id: string, fn: () => unknown): unknown => fn(),
}));

await mock.module('../../../src/middleware/request-id', () => ({
  requestIdPlugin: new Elysia().onRequest(({ set }) => {
    set.headers['x-request-id'] = 'req_test';
  }),
}));

// ── Build app ───────────────────────────────────────────────────────────

const adminApp = (await import('../../../src/modules/admin/admin-index')).default;
const app = new Elysia({ prefix: '/api/v1' }).use(adminApp);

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
    reviewItemMock,
    offShelfItemMock,
    restoreItemMock,
    listItemsForAdminMock,
    getItemDetailForAdminMock,
    closeOrderMock,
    listOrdersForAdminMock,
  ]) {
    m.mockReset();
  }
  reviewItemMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
  offShelfItemMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
  restoreItemMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
  listItemsForAdminMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  );
  getItemDetailForAdminMock.mockImplementation(() => Promise.resolve({ ok: true, value: {} }));
  closeOrderMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
  listOrdersForAdminMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      value: { list: [], pagination: { page: 1, page_size: 20, total: 0, total_pages: 0 } },
    }),
  );
});

describe('GET /admin/items', () => {
  test('success → 200', async () => {
    const result = await call('GET', '/admin/items');
    expect(result.status).toBe(200);
    expect(result.body.code).toBe(200);
  });

  test('service error → 500', async () => {
    listItemsForAdminMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'internal_error' }),
    );
    const result = await call('GET', '/admin/items');
    expect(result.status).toBe(500);
  });
});

describe('GET /admin/items/:item_id', () => {
  test('not_found → 404', async () => {
    getItemDetailForAdminMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'not_found' }),
    );
    const result = await call('GET', '/admin/items/1');
    expect(result.status).toBe(404);
    expect(result.body.message).toBe('not_found');
  });

  test('success → 200', async () => {
    getItemDetailForAdminMock.mockImplementation(() =>
      Promise.resolve({ ok: true, value: { item_id: 1, status: 'on_sale' } }),
    );
    const result = await call('GET', '/admin/items/1');
    expect(result.status).toBe(200);
  });
});

describe('POST /admin/items/:item_id/review', () => {
  test('approve → 200', async () => {
    const result = await call('POST', '/admin/items/1/review', { action: 'approve' });
    expect(result.status).toBe(200);
  });

  test('reject → 200', async () => {
    const result = await call('POST', '/admin/items/1/review', {
      action: 'reject',
      reason: 'nope',
    });
    expect(result.status).toBe(200);
  });

  test('invalid action → 400/422', async () => {
    const result = await call('POST', '/admin/items/1/review', { action: 'invalid' });
    expect([400, 422]).toContain(result.status);
  });

  test('item not found → 404', async () => {
    reviewItemMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'not_found' }));
    const result = await call('POST', '/admin/items/1/review', { action: 'approve' });
    expect(result.status).toBe(404);
  });

  test('item already reviewed → 409', async () => {
    reviewItemMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'conflict' }));
    const result = await call('POST', '/admin/items/1/review', { action: 'approve' });
    expect(result.status).toBe(409);
  });
});

describe('POST /admin/items/:item_id/off_shelf', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/admin/items/1/off_shelf', { reason: '违规' });
    expect(result.status).toBe(200);
  });

  test('not_found → 404', async () => {
    offShelfItemMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'not_found' }));
    const result = await call('POST', '/admin/items/1/off_shelf', { reason: 'x' });
    expect(result.status).toBe(404);
  });

  test('conflict → 409', async () => {
    offShelfItemMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'conflict' }));
    const result = await call('POST', '/admin/items/1/off_shelf', { reason: 'x' });
    expect(result.status).toBe(409);
  });
});

describe('POST /admin/items/:item_id/restore', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/admin/items/1/restore');
    expect(result.status).toBe(200);
  });

  test('not_found → 404', async () => {
    restoreItemMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'not_found' }));
    const result = await call('POST', '/admin/items/1/restore');
    expect(result.status).toBe(404);
  });
});

describe('GET /admin/orders', () => {
  test('success → 200', async () => {
    const result = await call('GET', '/admin/orders');
    expect(result.status).toBe(200);
  });
});

describe('POST /admin/orders/:order_id/close', () => {
  test('success → 200', async () => {
    const result = await call('POST', '/admin/orders/1/close', { reason: '违规交易' });
    expect(result.status).toBe(200);
  });

  test('not_found → 404', async () => {
    closeOrderMock.mockImplementation(() => Promise.resolve({ ok: false, error: 'not_found' }));
    const result = await call('POST', '/admin/orders/1/close', { reason: 'x' });
    expect(result.status).toBe(404);
  });

  test('invalid_params → 400', async () => {
    closeOrderMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'invalid_params' }),
    );
    const result = await call('POST', '/admin/orders/1/close', { reason: 'x' });
    expect(result.status).toBe(400);
  });
});

describe('POST /admin/orders/:order_id/close — schema validation', () => {
  test('missing body → 400/422', async () => {
    const result = await call('POST', '/admin/orders/1/close');
    expect([400, 422]).toContain(result.status);
  });

  test('empty reason → 400/422', async () => {
    const result = await call('POST', '/admin/orders/1/close', { reason: '' });
    expect([400, 422]).toContain(result.status);
  });
});
