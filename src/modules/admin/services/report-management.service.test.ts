// 举报管理服务测试 —— handleReport (accept → 商品下架 report_accepted)
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { AdminId, ReportId } from '../../../utils/ids';

const reportFindUniqueTxMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));
const reportUpdateTxMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));
const itemFindUniqueTxMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve(null));
const itemUpdateTxMock = mock((_args?: unknown): Promise<unknown> => Promise.resolve({}));

const txClient = {
  report: {
    findUnique: reportFindUniqueTxMock,
    update: reportUpdateTxMock,
  },
  item: {
    findUnique: itemFindUniqueTxMock,
    update: itemUpdateTxMock,
  },
};

const transactionMock = mock(
  <T>(fn: (tx: typeof txClient) => Promise<T>): Promise<T> => fn(txClient),
);

// 非事务的 findUnique/findMany/count（用于 listReports/getReportDetail）
const reportFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const reportFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const reportCountMock = mock((): Promise<number> => Promise.resolve(0));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    $transaction: transactionMock,
    report: {
      findUnique: reportFindUniqueMock,
      findMany: reportFindManyMock,
      count: reportCountMock,
    },
  },
}));

const writeLogMock = mock((): Promise<void> => Promise.resolve());

await mock.module('./operation-log.service', () => ({
  writeLog: writeLogMock,
}));

const { handleReport } = await import('./report-management.service');

const admin: AuthenticatedAdmin = {
  adminId: 1 as AdminId,
  username: 'admin',
  jwt: 'tok',
  token: { sub: '1', role: 'admin', username: 'admin' },
};

beforeEach(() => {
  reportFindUniqueTxMock.mockReset();
  reportUpdateTxMock.mockReset();
  itemFindUniqueTxMock.mockReset();
  itemUpdateTxMock.mockReset();
  transactionMock.mockClear();
  writeLogMock.mockReset();

  reportFindUniqueTxMock.mockImplementation(() => Promise.resolve(null));
  reportUpdateTxMock.mockImplementation(() => Promise.resolve({}));
  itemFindUniqueTxMock.mockImplementation(() => Promise.resolve(null));
  itemUpdateTxMock.mockImplementation(() => Promise.resolve({}));
});

// ─── handleReport ─────────────────────────────────────────────────────

describe('handleReport', () => {
  const reportId = 1 as ReportId;

  test('report not found → not_found', async () => {
    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(writeLogMock).not.toHaveBeenCalled();
  });

  test('report already handled (accepted) → conflict', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'accepted', itemId: 100 }),
    );

    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(writeLogMock).not.toHaveBeenCalled();
  });

  test('report already handled (rejected) → conflict', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'rejected', itemId: 100 }),
    );

    const result = await handleReport(admin, reportId, { action: 'reject' });

    expect(result).toEqual({ ok: false, error: 'conflict' });
    expect(writeLogMock).not.toHaveBeenCalled();
  });

  test('accept report → off_shelf item with report_accepted reason (on_sale item)', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending', itemId: 100 }),
    );
    itemFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 100, status: 'on_sale' }),
    );
    let itemUpdateArgs: unknown;
    itemUpdateTxMock.mockImplementation((args) => {
      itemUpdateArgs = args;
      return Promise.resolve({});
    });

    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(reportUpdateTxMock).toHaveBeenCalledTimes(1);

    // 验证 item 被下架，原因和之前状态正确
    const iArgs = itemUpdateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(iArgs?.data?.['status']).toBe('off_shelf');
    expect(iArgs?.data?.['offShelfReason']).toBe('report_accepted');
    expect(iArgs?.data?.['offShelfPreviousStatus']).toBe('on_sale');
  });

  test('accept report → off_shelf item with report_accepted reason (trading item)', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending', itemId: 200 }),
    );
    itemFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 200, status: 'trading' }),
    );
    let itemUpdateArgs: unknown;
    itemUpdateTxMock.mockImplementation((args) => {
      itemUpdateArgs = args;
      return Promise.resolve({});
    });

    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: true, value: undefined });
    const iArgs = itemUpdateArgs as { where?: { id?: number }; data?: Record<string, unknown> };
    expect(iArgs?.data?.['status']).toBe('off_shelf');
    expect(iArgs?.data?.['offShelfPreviousStatus']).toBe('trading');
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('accept report on already off_shelf item → report accepted but item unchanged', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending', itemId: 300 }),
    );
    itemFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 300, status: 'off_shelf' }),
    );

    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(itemUpdateTxMock).not.toHaveBeenCalled();
    expect(reportUpdateTxMock).toHaveBeenCalledTimes(1);
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('accept report on sold item → report accepted but item unchanged', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending', itemId: 400 }),
    );
    itemFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 400, status: 'sold' }),
    );

    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(itemUpdateTxMock).not.toHaveBeenCalled();
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('reject report → only report status updated, item not touched', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending', itemId: 100 }),
    );
    let reportUpdateArgs: unknown;
    reportUpdateTxMock.mockImplementation((args) => {
      reportUpdateArgs = args;
      return Promise.resolve({});
    });

    const result = await handleReport(admin, reportId, {
      action: 'reject',
      note: '证据不足',
    });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(itemFindUniqueTxMock).not.toHaveBeenCalled();
    expect(itemUpdateTxMock).not.toHaveBeenCalled();

    const rArgs = reportUpdateArgs as { data?: Record<string, unknown> };
    expect(rArgs?.data?.['status']).toBe('rejected');
    expect(rArgs?.data?.['adminNote']).toBe('证据不足');
    expect(writeLogMock).toHaveBeenCalledTimes(1);
  });

  test('accept report on missing item → still accepts report (item may have been deleted)', async () => {
    reportFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 1, status: 'pending', itemId: 999 }),
    );

    const result = await handleReport(admin, reportId, { action: 'accept' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(itemUpdateTxMock).not.toHaveBeenCalled();
    expect(reportUpdateTxMock).toHaveBeenCalledTimes(1);
  });
});
