/**
 * Profile 端点契约测试。
 *
 * 验证 getUserProfile / updateUserProfile 返回的 DTO
 * 包含前端 UserProfile 类型期望的全部字段。
 *
 * 不连接数据库：通过 mock.module 替换 Prisma。
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AuthenticatedUser } from '../../src/middleware/auth-user';
import type { UserId } from '../../src/utils/ids';
import { USER_PROFILE_SHAPE, missingFields } from './shapes';

// ── Mock Prisma ──────────────────────────────────────────────────────

const mockUser = {
  id: 1,
  nickname: 'tester',
  avatar: null,
  avatarImage: null,
  contact: null,
  email: 'test@cau.edu.cn',
  emailVerifiedAt: new Date('2025-06-01'),
  status: 'active' as const,
  bannedReason: null,
  bannedUntil: null,
  createdAt: new Date('2025-01-01'),
  lastLoginAt: new Date('2025-06-01'),
};

const userFindUniqueMock = mock(
  (): Promise<
    | (Omit<typeof mockUser, 'status' | 'bannedReason' | 'bannedUntil'> & {
        status: 'active' | 'banned';
        bannedReason: string | null;
        bannedUntil: Date | null;
      })
    | null
  > => Promise.resolve(mockUser),
);
const userUpdateMock = mock((_args: unknown) => Promise.resolve(mockUser));

await mock.module('../../src/database/db-client', () => ({
  prisma: {
    user: {
      findUnique: userFindUniqueMock,
      update: userUpdateMock,
    },
  },
}));

// Mock write guard
await mock.module('../../src/modules/user/services/user-write-guard.service', () => ({
  ensureUserCanWrite: mock(
    (): Promise<{ ok: true; value: undefined }> => Promise.resolve({ ok: true, value: undefined }),
  ),
}));

// Mock image service (needed by updateUserProfile)
await mock.module('../../src/modules/user/services/image.service', () => ({
  validateOwnedProfileAvatarImageId: mock((): Promise<boolean> => Promise.resolve(true)),
  getImageUrlMap: mock(
    (): Promise<Map<number, string>> =>
      Promise.resolve(new Map([[9, 'https://cos.example.com/avatar.png']])),
  ),
}));

const { getUserProfile, updateUserProfile } =
  await import('../../src/modules/user/services/user-account.service');

// ── Test Actor ──────────────────────────────────────────────────────

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '1', role: 'user', username: 'tester' },
};

beforeEach(() => {
  userFindUniqueMock.mockClear();
  userUpdateMock.mockClear();
  // Reset to default (active, not banned)
  userFindUniqueMock.mockImplementation(() => Promise.resolve(mockUser));
});

// ── Tests ───────────────────────────────────────────────────────────

describe('Profile 契约：GET /user/profile', () => {
  test('响应包含前端 UserProfile 全部字段', async () => {
    const result = await getUserProfile(actor.userId);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    const missing = missingFields(
      result.value as unknown as Record<string, unknown>,
      USER_PROFILE_SHAPE,
    );
    expect(missing).toEqual([]);
  });

  test('banned 用户返回 banned_reason 和 banned_until', async () => {
    userFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        ...mockUser,
        status: 'banned',
        bannedReason: '违规发布',
        bannedUntil: new Date('2025-12-31'),
      }),
    );

    const result = await getUserProfile(actor.userId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.banned_reason).toBe('违规发布');
    expect(result.value.banned_until).toBeGreaterThan(0);
  });

  test('非 banned 用户 banned_reason 为 null', async () => {
    const result = await getUserProfile(actor.userId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.banned_reason).toBeNull();
  });

  test('email 和 email_verified 字段存在', async () => {
    const result = await getUserProfile(actor.userId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.email).toBe('test@cau.edu.cn');
    expect(result.value.email_verified).toBe(true);
  });
});

describe('Profile 契约：POST /user/profile/update', () => {
  test('更新昵称后返回完整 UserProfileDto（包含 status/created_at 等）', async () => {
    const result = await updateUserProfile(actor, {
      nickname: 'new name',
      contact: 'wx-new',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    // 关键断言：更新响应必须包含前端 UserProfile 全部字段
    const missing = missingFields(
      result.value as unknown as Record<string, unknown>,
      USER_PROFILE_SHAPE,
    );
    expect(missing).toEqual([]);
  });

  test('更新头像后返回完整 UserProfileDto', async () => {
    const result = await updateUserProfile(actor, { avatar_image_id: 9 });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    const missing = missingFields(
      result.value as unknown as Record<string, unknown>,
      USER_PROFILE_SHAPE,
    );
    expect(missing).toEqual([]);
  });
});
