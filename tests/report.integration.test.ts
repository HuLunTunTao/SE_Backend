// 商品举报集成测试。覆盖：
//   - happy path：买家提交举报 → admin 在 pending 列表里看到 → accept 后 item 翻 off_shelf
//   - reject → item 不变，report 状态进入 rejected
//   - 同 reporter+item 重复 pending 举报 → 409
//   - guest（未邮箱认证）举报 → 403
//   - 卖家举报自己的商品 → 403
//   - 不存在 / 不可见的 item → 404
//   - 已处理的举报不可再处理 → 409
//   - operation_log 写入 report_handle / target_type=report

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { buildTestApp, makeCall, resetDatabaseSync, type CallFn } from './support/api-client';
import {
  bootstrapPersistedAdmin,
  createUploadedImage,
  loginAndVerifyMockUser,
  loginMockUser,
  publishAndApproveItem,
  type ItemPublishedData,
} from './support/fixtures';

process.env['APP_ENV'] = 'test';

resetDatabaseSync();

const app = await buildTestApp();
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');

interface ReportSubmittedData {
  report_id: number;
  item_id: number;
  status: 'pending';
  created_at: number;
}

interface ReportListItem {
  report_id: number;
  item_id: number;
  reporter_id: number;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
}

interface ReportListData {
  list: ReportListItem[];
}

interface ReportDetailData {
  report_id: number;
  item_id: number;
  reporter_id: number;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
  handled_by_admin_id: number | null;
  handled_at: number | null;
  admin_note: string | null;
}

interface ItemDetailData {
  item_id: number;
  status: string;
}

interface OperationLogItem {
  log_id: number;
  operation: string;
  target_type: string;
  target_id: number;
}

interface OperationLogListData {
  list: OperationLogItem[];
}

let adminJwt = '';
let sellerJwt = '';
let itemCounter = 0;

async function makeBuyer(): Promise<{ jwt: string; userId: number }> {
  itemCounter += 1;
  const buyer = await loginAndVerifyMockUser(call, `report_buyer_${String(itemCounter)}`);
  return { jwt: buyer.jwt, userId: buyer.userId };
}

async function publishApprovedItem(): Promise<number> {
  itemCounter += 1;
  return await publishAndApproveItem(call, {
    sellerJwt,
    adminJwt,
    nameSuffix: `report_${String(itemCounter)}`,
  });
}

beforeAll(async () => {
  ({ jwt: adminJwt } = await bootstrapPersistedAdmin(call));

  const seller = await loginAndVerifyMockUser(call, 'report_seller');
  sellerJwt = seller.jwt;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('user submit report — happy path', () => {
  test('verified buyer can report → admin sees pending → accept → item goes off_shelf', async () => {
    const itemId = await publishApprovedItem();
    const buyer = await makeBuyer();

    const submit = await call<ReportSubmittedData>('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '商品描述与实物严重不符' },
    });
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe('pending');
    expect(submit.body.data.item_id).toBe(itemId);
    const reportId = submit.body.data.report_id;

    const list = await call<ReportListData>(
      'GET',
      '/admin/reports?status=pending&page=1&page_size=20',
      { token: adminJwt },
    );
    expect(list.status).toBe(200);
    const matched = list.body.data.list.find((entry) => entry.report_id === reportId);
    expect(matched).toBeDefined();
    expect(matched?.status).toBe('pending');
    expect(matched?.reporter_id).toBe(buyer.userId);

    const detailBefore = await call<ReportDetailData>('GET', `/admin/reports/${String(reportId)}`, {
      token: adminJwt,
    });
    expect(detailBefore.status).toBe(200);
    expect(detailBefore.body.data.handled_by_admin_id).toBeNull();
    expect(detailBefore.body.data.handled_at).toBeNull();

    const handle = await call('POST', `/admin/reports/${String(reportId)}/handle`, {
      token: adminJwt,
      body: { action: 'accept', note: '违规商品已处理' },
    });
    expect(handle.status).toBe(200);

    const itemDetail = await call<ItemDetailData>('GET', `/admin/items/${String(itemId)}`, {
      token: adminJwt,
    });
    expect(itemDetail.status).toBe(200);
    expect(itemDetail.body.data.status).toBe('off_shelf');

    const detailAfter = await call<ReportDetailData>('GET', `/admin/reports/${String(reportId)}`, {
      token: adminJwt,
    });
    expect(detailAfter.body.data.status).toBe('accepted');
    expect(detailAfter.body.data.handled_by_admin_id).toBeGreaterThan(0);
    expect(detailAfter.body.data.handled_at).toBeGreaterThan(0);
    expect(detailAfter.body.data.admin_note).toBe('违规商品已处理');

    const logs = await call<OperationLogListData>(
      'GET',
      '/admin/operation_logs?action=report_handle&target_type=report&page=1&page_size=20',
      { token: adminJwt },
    );
    expect(logs.status).toBe(200);
    const matchingLog = logs.body.data.list.find(
      (entry) => entry.target_type === 'report' && entry.target_id === reportId,
    );
    expect(matchingLog).toBeDefined();
    expect(matchingLog?.operation).toBe('report_handle');
  });

  test('reject report leaves item on_sale', async () => {
    const itemId = await publishApprovedItem();
    const buyer = await makeBuyer();

    const submit = await call<ReportSubmittedData>('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '可能是虚假交易' },
    });
    expect(submit.status).toBe(200);
    const reportId = submit.body.data.report_id;

    const handle = await call('POST', `/admin/reports/${String(reportId)}/handle`, {
      token: adminJwt,
      body: { action: 'reject' },
    });
    expect(handle.status).toBe(200);

    const itemDetail = await call<ItemDetailData>('GET', `/admin/items/${String(itemId)}`, {
      token: adminJwt,
    });
    expect(itemDetail.body.data.status).toBe('on_sale');

    const reportDetail = await call<ReportDetailData>('GET', `/admin/reports/${String(reportId)}`, {
      token: adminJwt,
    });
    expect(reportDetail.body.data.status).toBe('rejected');
  });
});

describe('user submit report — validation', () => {
  test('repeated pending report by same reporter+item → 409', async () => {
    const itemId = await publishApprovedItem();
    const buyer = await makeBuyer();

    const first = await call('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '第一次举报' },
    });
    expect(first.status).toBe(200);

    const second = await call('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '又来一次' },
    });
    expect(second.status).toBe(409);
  });

  test('guest (unverified) cannot report → 403', async () => {
    const itemId = await publishApprovedItem();
    itemCounter += 1;
    const guest = await loginMockUser(call, `report_guest_${String(itemCounter)}`);

    const resp = await call('POST', `/user/items/${String(itemId)}/report`, {
      token: guest.jwt,
      body: { reason: '游客企图举报' },
    });
    expect(resp.status).toBe(403);
  });

  test('seller cannot report own item → 403', async () => {
    const itemId = await publishApprovedItem();

    const resp = await call('POST', `/user/items/${String(itemId)}/report`, {
      token: sellerJwt,
      body: { reason: '卖家举报自己' },
    });
    expect(resp.status).toBe(403);
  });

  test('GET non-existent item id → 404', async () => {
    const buyer = await makeBuyer();
    const resp = await call('POST', '/user/items/999999/report', {
      token: buyer.jwt,
      body: { reason: '不存在的商品' },
    });
    expect(resp.status).toBe(404);
  });

  test('item still in pending_review (not buyer-visible) → 404', async () => {
    itemCounter += 1;
    const imageId = await createUploadedImage(sellerJwt, `pending-${String(itemCounter)}`);
    const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
      token: sellerJwt,
      body: {
        name: `pending_${String(itemCounter)}`,
        category: 'misc',
        condition: 'cosmetic_damage',
        price: 50,
        description: '尚未审核',
        image_ids: [imageId],
      },
    });
    expect(publish.status).toBe(200);
    const itemId = publish.body.data.item_id;

    const buyer = await makeBuyer();
    const resp = await call('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '应该看不到' },
    });
    expect(resp.status).toBe(404);
  });

  test('empty reason → 400/422', async () => {
    const itemId = await publishApprovedItem();
    const buyer = await makeBuyer();

    const resp = await call('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '' },
    });
    expect([400, 422]).toContain(resp.status);
  });
});

describe('admin handle report — state machine', () => {
  test('handling an already-accepted report again → 409', async () => {
    const itemId = await publishApprovedItem();
    const buyer = await makeBuyer();

    const submit = await call<ReportSubmittedData>('POST', `/user/items/${String(itemId)}/report`, {
      token: buyer.jwt,
      body: { reason: '违规商品' },
    });
    expect(submit.status).toBe(200);
    const reportId = submit.body.data.report_id;

    const first = await call('POST', `/admin/reports/${String(reportId)}/handle`, {
      token: adminJwt,
      body: { action: 'accept' },
    });
    expect(first.status).toBe(200);

    const second = await call('POST', `/admin/reports/${String(reportId)}/handle`, {
      token: adminJwt,
      body: { action: 'reject' },
    });
    expect(second.status).toBe(409);
  });

  test('handling non-existent report → 404', async () => {
    const resp = await call('POST', '/admin/reports/999999/handle', {
      token: adminJwt,
      body: { action: 'reject' },
    });
    expect(resp.status).toBe(404);
  });

  test('non-admin cannot list reports → 403', async () => {
    const buyer = await makeBuyer();
    const resp = await call('GET', '/admin/reports', { token: buyer.jwt });
    expect(resp.status).toBe(403);
  });
});
