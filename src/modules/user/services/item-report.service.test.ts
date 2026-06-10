import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { ItemId, UserId } from '../../../utils/ids';

const itemFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const reportFindFirstMock = mock((): Promise<unknown> => Promise.resolve(null));
const reportCreateMock = mock(
  (): Promise<{ id: number; itemId: number; status: string; createdAt: Date }> =>
    Promise.resolve({ id: 1, itemId: 100, status: 'pending', createdAt: new Date('2026-01-01') }),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    item: { findUnique: itemFindUniqueMock },
    report: { findFirst: reportFindFirstMock, create: reportCreateMock },
  },
}));

const ensureUserCanWriteMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('./user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

const { submitItemReport } = await import('./item-report.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'buyer',
  jwt: 'tok',
  token: { sub: '1', role: 'user', username: 'buyer' },
};
const guestActor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'guest',
  jwt: 'tok',
  token: { sub: '1', role: 'guest', username: 'guest' },
};
const itemId = 100 as ItemId;

beforeEach(() => {
  for (const m of [
    itemFindUniqueMock,
    reportFindFirstMock,
    reportCreateMock,
    ensureUserCanWriteMock,
  ]) {
    m.mockReset();
  }
  itemFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  reportFindFirstMock.mockImplementation(() => Promise.resolve(null));
  reportCreateMock.mockImplementation(() =>
    Promise.resolve({ id: 1, itemId: 100, status: 'pending', createdAt: new Date('2026-01-01') }),
  );
  ensureUserCanWriteMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
});

describe('submitItemReport', () => {
  test('guest → forbidden', async () => {
    ensureUserCanWriteMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'forbidden' }),
    );
    const result = await submitItemReport(guestActor, itemId, { reason: '违规' });
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('empty reason → invalid_params', async () => {
    const result = await submitItemReport(actor, itemId, { reason: '   ' });
    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('reason too long → invalid_params', async () => {
    const result = await submitItemReport(actor, itemId, { reason: 'x'.repeat(501) });
    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('item not found → not_found', async () => {
    const result = await submitItemReport(actor, itemId, { reason: '违规商品' });
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('item is pending_review → not_found (not buyer-visible)', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 2, status: 'pending_review' }),
    );
    const result = await submitItemReport(actor, itemId, { reason: '违规' });
    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('self-report → forbidden', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 1, status: 'on_sale' }),
    );
    const result = await submitItemReport(actor, itemId, { reason: '违规' });
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('duplicate pending report → conflict', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 2, status: 'on_sale' }),
    );
    reportFindFirstMock.mockImplementation(() => Promise.resolve({ id: 5 }));
    const result = await submitItemReport(actor, itemId, { reason: '再次举报' });
    expect(result).toEqual({ ok: false, error: 'conflict' });
  });

  test('success → creates report, returns DTO', async () => {
    itemFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 100, sellerId: 2, status: 'on_sale' }),
    );
    const result = await submitItemReport(actor, itemId, { reason: '描述不符' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.report_id).toBe(1);
      expect(result.value.status).toBe('pending');
      expect(result.value.item_id).toBe(100);
    }
    expect(reportCreateMock).toHaveBeenCalledTimes(1);
  });

  test('returns internal_error when Prisma throws', async () => {
    itemFindUniqueMock.mockImplementation(() => Promise.reject(new Error('db down')));
    const result = await submitItemReport(actor, itemId, { reason: '违规' });
    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
