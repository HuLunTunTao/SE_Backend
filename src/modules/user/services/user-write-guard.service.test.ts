import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

const userFindUniqueMock = mock(
  (): Promise<{ status: string; bannedUntil: Date | null } | null> =>
    Promise.resolve({ status: 'active', bannedUntil: null }),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    user: { findUnique: userFindUniqueMock },
  },
}));

const { ensureUserCanWrite } = await import('./user-write-guard.service');

const guestActor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'guest',
  jwt: 'fake.jwt.guest',
  token: { sub: '1', role: 'guest', username: 'guest' },
};

const userActor: AuthenticatedUser = {
  userId: 2 as UserId,
  nickname: 'user',
  jwt: 'fake.jwt.user',
  token: { sub: '2', role: 'user', username: 'user' },
};

beforeEach(() => {
  userFindUniqueMock.mockClear();
  userFindUniqueMock.mockImplementation(() =>
    Promise.resolve({ status: 'active', bannedUntil: null }),
  );
});

describe('ensureUserCanWrite', () => {
  test('guest role → forbidden without touching DB', async () => {
    const result = await ensureUserCanWrite(guestActor);

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(userFindUniqueMock).not.toHaveBeenCalled();
  });

  test('user not found in DB → not_found', async () => {
    userFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await ensureUserCanWrite(userActor);

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  test('active user → passes', async () => {
    const result = await ensureUserCanWrite(userActor);

    expect(result).toEqual({ ok: true, value: undefined });
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  test('banned user with unexpired ban → forbidden', async () => {
    userFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        status: 'banned',
        bannedUntil: new Date(Date.now() + 86_400_000), // 1 day in future
      }),
    );

    const result = await ensureUserCanWrite(userActor);

    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('permanently banned user (bannedUntil=null) → forbidden', async () => {
    userFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ status: 'banned', bannedUntil: null }),
    );

    const result = await ensureUserCanWrite(userActor);

    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('banned user with expired ban → passes', async () => {
    userFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        status: 'banned',
        bannedUntil: new Date(Date.now() - 86_400_000), // 1 day in past
      }),
    );

    const result = await ensureUserCanWrite(userActor);

    expect(result).toEqual({ ok: true, value: undefined });
  });

  test('Prisma throws → internal_error', async () => {
    userFindUniqueMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await ensureUserCanWrite(userActor);

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});
