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

await mock.module('../../../database/db-client', () => ({
  prisma: {
    user: {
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

const validateOwnedImageIdsMock = mock((): Promise<boolean> => Promise.resolve(true));
const getImageUrlMapMock = mock(
  (): Promise<Map<number, string>> =>
    Promise.resolve(new Map([[9, 'https://cos.example.com/avatar.png']])),
);

await mock.module('./image.service', () => ({
  validateOwnedImageIds: validateOwnedImageIdsMock,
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
  ensureUserCanWriteMock.mockClear();
  validateOwnedImageIdsMock.mockClear();
  getImageUrlMapMock.mockClear();
  validateOwnedImageIdsMock.mockImplementation(() => Promise.resolve(true));
  getImageUrlMapMock.mockImplementation(() =>
    Promise.resolve(new Map([[9, 'https://cos.example.com/avatar.png']])),
  );
});

describe('updateUserProfile avatar image ownership', () => {
  test('rejects avatar_image_id that is not owned by current user', async () => {
    validateOwnedImageIdsMock.mockImplementation(() => Promise.resolve(false));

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
});
