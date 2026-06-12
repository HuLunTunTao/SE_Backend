import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { UserId } from '../../../utils/ids';

process.env['APP_ENV'] = 'test';

const userUpdateMock = mock((_args: unknown) =>
  Promise.resolve({
    id: 1,
    nickname: 'tester',
    avatar: null,
    avatarImage: null,
    contact: null,
  }),
);
const userFindUniqueMock = mock((_args: unknown) =>
  Promise.resolve({
    id: 1,
    nickname: 'tester',
    avatar: null,
    avatarImage: null,
    contact: null,
    email: null,
    emailVerifiedAt: null,
    status: 'active',
    bannedReason: null,
    bannedUntil: null,
    createdAt: new Date('2025-01-01'),
    lastLoginAt: new Date('2025-06-01'),
  }),
);

await mock.module('../../../database/db-client', () => ({
  prisma: {
    user: {
      findUnique: userFindUniqueMock,
      update: userUpdateMock,
    },
  },
}));

const ensureUserCanWriteMock = mock(
  (): Promise<{ ok: true; value: undefined }> => Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('./user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

const validateOwnedProfileAvatarImageIdMock = mock((): Promise<boolean> => Promise.resolve(true));
const getImageUrlMapMock = mock(
  (): Promise<Map<number, string>> =>
    Promise.resolve(new Map([[9, 'https://cos.example.com/avatar.png']])),
);

await mock.module('./image.service', () => ({
  validateOwnedProfileAvatarImageId: validateOwnedProfileAvatarImageIdMock,
  getImageUrlMap: getImageUrlMapMock,
}));

const { updateUserProfile } = await import('./user-account.service');

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '1', role: 'user', username: 'tester' },
};

beforeEach(() => {
  userUpdateMock.mockClear();
  userFindUniqueMock.mockClear();
  ensureUserCanWriteMock.mockClear();
  validateOwnedProfileAvatarImageIdMock.mockClear();
  getImageUrlMapMock.mockClear();
  validateOwnedProfileAvatarImageIdMock.mockImplementation(() => Promise.resolve(true));
  getImageUrlMapMock.mockImplementation(() =>
    Promise.resolve(new Map([[9, 'https://cos.example.com/avatar.png']])),
  );
});

describe('updateUserProfile avatar image ownership', () => {
  test('allows guest to update basic profile fields without write guard', async () => {
    const guestActor: AuthenticatedUser = {
      ...actor,
      token: { ...actor.token, role: 'guest' },
    };

    const result = await updateUserProfile(guestActor, {
      nickname: 'new name',
      contact: 'contact',
    });

    expect(result.ok).toBe(true);
    // findUnique called twice: once by ensureProfileCanBeUpdated, once by getUserProfile
    expect(userFindUniqueMock).toHaveBeenCalledTimes(2);
    expect(ensureUserCanWriteMock).not.toHaveBeenCalled();
    expect(userUpdateMock).toHaveBeenCalledTimes(1);
  });

  test('rejects avatar_image_id that is not owned by current user', async () => {
    validateOwnedProfileAvatarImageIdMock.mockImplementation(() => Promise.resolve(false));

    const result = await updateUserProfile(actor, { avatar_image_id: 9 });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(userUpdateMock).not.toHaveBeenCalled();
  });

  test('connects owned avatar image and caches its URL', async () => {
    const result = await updateUserProfile(actor, { avatar_image_id: 9 });

    expect(result.ok).toBe(true);
    expect(userUpdateMock).toHaveBeenCalledTimes(1);
    const updateArgs = userUpdateMock.mock.calls[0]?.[0] as
      | { data: { avatar?: string | null } }
      | undefined;
    expect(updateArgs?.data.avatar).toBe('https://cos.example.com/avatar.png');
  });

  test('allows guest to bind an owned profile avatar image', async () => {
    const guestActor: AuthenticatedUser = {
      ...actor,
      token: { ...actor.token, role: 'guest' },
    };

    const result = await updateUserProfile(guestActor, { avatar_image_id: 9 });

    expect(result.ok).toBe(true);
    expect(ensureUserCanWriteMock).not.toHaveBeenCalled();
    expect(userUpdateMock).toHaveBeenCalledTimes(1);
  });
});
