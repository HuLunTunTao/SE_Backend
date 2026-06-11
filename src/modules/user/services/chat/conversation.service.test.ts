import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../../middleware/auth-user';
import type { ConversationId, UserId } from '../../../../utils/ids';

process.env['APP_ENV'] = 'test';

const userFindUniqueMock = mock((): Promise<{ id: number } | null> => Promise.resolve(null));
const itemFindUniqueMock = mock((): Promise<{ id: number } | null> => Promise.resolve(null));
const conversationFindFirstMock = mock((): Promise<{ id: number } | null> => Promise.resolve(null));
const conversationFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const conversationFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const conversationCountMock = mock((): Promise<number> => Promise.resolve(0));
const conversationCreateMock = mock((): Promise<{ id: number }> => Promise.resolve({ id: 1 }));
const conversationUpdateMock = mock((): Promise<unknown> => Promise.resolve({ id: 1 }));

await mock.module('../../../../database/db-client', () => ({
  prisma: {
    user: { findUnique: userFindUniqueMock },
    item: { findUnique: itemFindUniqueMock },
    conversation: {
      findFirst: conversationFindFirstMock,
      findUnique: conversationFindUniqueMock,
      findMany: conversationFindManyMock,
      count: conversationCountMock,
      create: conversationCreateMock,
      update: conversationUpdateMock,
    },
  },
}));

const ensureUserCanWriteMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('../user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

await mock.module('../image.service', () => ({
  getImageUrlMap: (imageIds: number[]): Promise<Map<number, string>> =>
    Promise.resolve(
      new Map(imageIds.map((imageId) => [imageId, `/api/v1/image/${String(imageId)}`])),
    ),
  getImageUrls: (imageIds: number[]): Promise<string[]> =>
    Promise.resolve(imageIds.map((imageId) => `/api/v1/image/${String(imageId)}`)),
}));

const { startConversation, listConversations, getConversation, markRead } =
  await import('./conversation.service');

const actor: AuthenticatedUser = {
  userId: 7 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '7', role: 'user', username: 'tester' },
};

const peerSummaryRow = {
  id: 11,
  userAId: 7,
  userBId: 9,
  itemId: 100,
  lastMessageAt: new Date('2026-05-01T00:00:00Z'),
  lastMessageId: null,
  unreadCountA: 2,
  unreadCountB: 0,
  userA: { id: 7, nickname: 'tester', avatar: null },
  userB: { id: 9, nickname: 'peer', avatar: null },
  item: { id: 100, name: '自行车', price: '399.00', imageIds: [1] },
  messages: [
    {
      id: 555,
      kind: 'text' as const,
      content: '你好',
      imageId: null,
      image: null,
      systemEvent: null,
      orderId: null,
      senderId: 9,
      createdAt: new Date('2026-05-01T00:00:00Z'),
    },
  ],
};

beforeEach(() => {
  userFindUniqueMock.mockReset();
  itemFindUniqueMock.mockReset();
  conversationFindFirstMock.mockReset();
  conversationFindUniqueMock.mockReset();
  conversationFindManyMock.mockReset();
  conversationCountMock.mockReset();
  conversationCreateMock.mockReset();
  conversationUpdateMock.mockReset();
  ensureUserCanWriteMock.mockReset();

  userFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  itemFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  conversationFindFirstMock.mockImplementation(() => Promise.resolve(null));
  conversationFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  conversationFindManyMock.mockImplementation(() => Promise.resolve([]));
  conversationCountMock.mockImplementation(() => Promise.resolve(0));
  conversationCreateMock.mockImplementation(() => Promise.resolve({ id: 1 }));
  conversationUpdateMock.mockImplementation(() => Promise.resolve({ id: 1 }));
  ensureUserCanWriteMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
});

describe('startConversation', () => {
  test('rejects when ensureUserCanWrite says forbidden (guest)', async () => {
    ensureUserCanWriteMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'forbidden' }),
    );

    const result = await startConversation(actor, { peer_user_id: 9 });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(userFindUniqueMock).not.toHaveBeenCalled();
  });

  test('rejects when peer_user_id equals self → invalid_params', async () => {
    const result = await startConversation(actor, { peer_user_id: actor.userId });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(userFindUniqueMock).not.toHaveBeenCalled();
  });

  test('rejects when peer does not exist → not_found', async () => {
    userFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await startConversation(actor, { peer_user_id: 9 });

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(conversationCreateMock).not.toHaveBeenCalled();
  });

  test('rejects when item_id is given but item is missing → not_found', async () => {
    userFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 9 }));
    itemFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await startConversation(actor, { peer_user_id: 9, item_id: 100 });

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(conversationCreateMock).not.toHaveBeenCalled();
  });

  test('returns existing conversation when (pair, item) already exists', async () => {
    userFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 9 }));
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100 }));
    conversationFindFirstMock.mockImplementation(() => Promise.resolve({ id: 11 }));
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(peerSummaryRow));

    const result = await startConversation(actor, { peer_user_id: 9, item_id: 100 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.conversation_id).toBe(11);
      expect(result.value.peer.user_id).toBe(9);
      expect(result.value.item?.item_id).toBe(100);
      expect(result.value.unread_count).toBe(2); // actor 是 A → unreadCountA = 2
    }
    expect(conversationCreateMock).not.toHaveBeenCalled();
  });

  test('creates new conversation when no row matches the (pair, item)', async () => {
    userFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 9 }));
    itemFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 100 }));
    conversationFindFirstMock.mockImplementation(() => Promise.resolve(null));
    conversationCreateMock.mockImplementation(() => Promise.resolve({ id: 11 }));
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(peerSummaryRow));

    const result = await startConversation(actor, { peer_user_id: 9, item_id: 100 });

    expect(result.ok).toBe(true);
    expect(conversationCreateMock).toHaveBeenCalledTimes(1);
  });

  test('canonicalizes pair so userAId < userBId regardless of who initiated', async () => {
    // actor.userId = 7, peer = 3 → 应当以 userAId=3, userBId=7 写入
    userFindUniqueMock.mockImplementation(() => Promise.resolve({ id: 3 }));
    conversationFindFirstMock.mockImplementation(() => Promise.resolve(null));

    let createArgs:
      | { data?: { userAId?: number; userBId?: number; itemId?: number | null } }
      | undefined;
    conversationCreateMock.mockImplementation(((args: typeof createArgs) => {
      createArgs = args;
      return Promise.resolve({ id: 12 });
    }) as never);
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({
        ...peerSummaryRow,
        id: 12,
        userAId: 3,
        userBId: 7,
        itemId: null,
        item: null,
      }),
    );

    const result = await startConversation(actor, { peer_user_id: 3 });

    expect(result.ok).toBe(true);
    expect(createArgs?.data?.userAId).toBe(3);
    expect(createArgs?.data?.userBId).toBe(7);
    expect(createArgs?.data?.itemId).toBeNull();
  });
});

describe('listConversations', () => {
  test('returns paginated summaries with current-user unread count', async () => {
    conversationFindManyMock.mockImplementation(() => Promise.resolve([peerSummaryRow]));
    conversationCountMock.mockImplementation(() => Promise.resolve(1));

    const result = await listConversations(actor, { page: 1, pageSize: 20 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toHaveLength(1);
      expect(result.value.list[0]?.unread_count).toBe(2);
      expect(result.value.list[0]?.last_message?.content).toBe('你好');
      expect(result.value.pagination.total).toBe(1);
    }
  });

  test('returns the full COS URL for the latest image message', async () => {
    conversationFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          ...peerSummaryRow,
          messages: [
            {
              id: 556,
              kind: 'image',
              content: null,
              imageId: 50,
              image: { url: 'https://cos.example.com/chat-50.jpg', deletedAt: null },
              systemEvent: null,
              orderId: null,
              senderId: 9,
              createdAt: new Date('2026-05-01T00:00:00Z'),
            },
          ],
        },
      ]),
    );
    conversationCountMock.mockImplementation(() => Promise.resolve(1));

    const result = await listConversations(actor, { page: 1, pageSize: 20 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list[0]?.last_message?.image_url).toBe(
        'https://cos.example.com/chat-50.jpg',
      );
    }
  });

  test('returns internal_error when prisma throws', async () => {
    conversationFindManyMock.mockImplementation(() => Promise.reject(new Error('db down')));

    const result = await listConversations(actor, { page: 1, pageSize: 20 });

    expect(result).toEqual({ ok: false, error: 'internal_error' });
  });
});

describe('getConversation', () => {
  test('returns not_found when row missing', async () => {
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await getConversation(actor, 99 as ConversationId);

    expect(result).toEqual({ ok: false, error: 'not_found' });
  });

  test('returns forbidden when actor is neither A nor B', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ ...peerSummaryRow, userAId: 1, userBId: 2 }),
    );

    const result = await getConversation(actor, 11 as ConversationId);

    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  test('returns summary when actor is participant', async () => {
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(peerSummaryRow));

    const result = await getConversation(actor, 11 as ConversationId);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.conversation_id).toBe(11);
      expect(result.value.peer.user_id).toBe(9);
    }
  });
});

describe('markRead', () => {
  test('not_found when conversation missing', async () => {
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await markRead(actor, 99 as ConversationId);

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(conversationUpdateMock).not.toHaveBeenCalled();
  });

  test('forbidden when actor not in conversation', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 1, userBId: 2 }),
    );

    const result = await markRead(actor, 11 as ConversationId);

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(conversationUpdateMock).not.toHaveBeenCalled();
  });

  test('clears unreadA + sets userALastReadAt when actor is side A', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 7, userBId: 9 }),
    );
    let updateData:
      | {
          unreadCountA?: number;
          unreadCountB?: number;
          userALastReadAt?: Date;
          userBLastReadAt?: Date;
        }
      | undefined;
    conversationUpdateMock.mockImplementation(((args: { data?: typeof updateData }) => {
      updateData = args.data;
      return Promise.resolve({ id: 11 });
    }) as never);

    const result = await markRead(actor, 11 as ConversationId);

    expect(result.ok).toBe(true);
    expect(updateData?.unreadCountA).toBe(0);
    expect(updateData?.userALastReadAt).toBeInstanceOf(Date);
    expect(updateData?.unreadCountB).toBeUndefined();
  });

  test('clears unreadB when actor is side B', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 9, userBId: 7 }),
    );
    let updateData: { unreadCountA?: number; unreadCountB?: number } | undefined;
    conversationUpdateMock.mockImplementation(((args: { data?: typeof updateData }) => {
      updateData = args.data;
      return Promise.resolve({ id: 11 });
    }) as never);

    const result = await markRead(actor, 11 as ConversationId);

    expect(result.ok).toBe(true);
    expect(updateData?.unreadCountB).toBe(0);
    expect(updateData?.unreadCountA).toBeUndefined();
  });
});
