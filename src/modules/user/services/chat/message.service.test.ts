import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AuthenticatedUser } from '../../../../middleware/auth-user';
import type { ConversationId, UserId } from '../../../../utils/ids';

interface TxConversationFindUniqueArgs {
  where: { id: number };
  select?: unknown;
}
interface TxImageFindUniqueArgs {
  where: { id: number };
  select?: unknown;
}
interface TxMessageCreateArgs {
  data: {
    conversationId: number;
    senderId: number;
    kind: 'text' | 'image';
    content: string | null;
    imageId: number | null;
  };
  select?: unknown;
}
interface TxConversationUpdateArgs {
  where: { id: number };
  data: {
    lastMessageAt: Date;
    lastMessageId: number;
    unreadCountA?: { increment: number };
    unreadCountB?: { increment: number };
  };
}

const conversationFindUniqueTxMock = mock(
  (_args: TxConversationFindUniqueArgs): Promise<unknown> => Promise.resolve(null),
);
const imageFindUniqueTxMock = mock(
  (_args: TxImageFindUniqueArgs): Promise<unknown> => Promise.resolve(null),
);
const messageCreateTxMock = mock(
  (_args: TxMessageCreateArgs): Promise<unknown> =>
    Promise.resolve({
      id: 1,
      conversationId: 11,
      senderId: 7,
      kind: 'text',
      content: 'hi',
      imageId: null,
      image: null,
      systemEvent: null,
      orderId: null,
      createdAt: new Date('2026-05-08T00:00:00Z'),
    }),
);
const conversationUpdateTxMock = mock(
  (_args: TxConversationUpdateArgs): Promise<unknown> => Promise.resolve({ id: 11 }),
);

const conversationFindUniqueMock = mock((): Promise<unknown> => Promise.resolve(null));
const messageFindManyMock = mock((): Promise<unknown[]> => Promise.resolve([]));
const messageCountMock = mock((): Promise<number> => Promise.resolve(0));

const txClient = {
  conversation: {
    findUnique: conversationFindUniqueTxMock,
    update: conversationUpdateTxMock,
  },
  image: { findUnique: imageFindUniqueTxMock },
  message: { create: messageCreateTxMock },
};

const transactionMock = mock(
  <T>(fn: (tx: typeof txClient) => Promise<T>): Promise<T> => fn(txClient),
);

await mock.module('../../../../database/db-client', () => ({
  prisma: {
    $transaction: transactionMock,
    conversation: { findUnique: conversationFindUniqueMock },
    message: { findMany: messageFindManyMock, count: messageCountMock },
  },
}));

const ensureUserCanWriteMock = mock(
  (): Promise<{ ok: true; value: undefined } | { ok: false; error: string }> =>
    Promise.resolve({ ok: true, value: undefined }),
);

await mock.module('../user-write-guard.service', () => ({
  ensureUserCanWrite: ensureUserCanWriteMock,
}));

const { sendMessage, listMessages } = await import('./message.service');

const actor: AuthenticatedUser = {
  userId: 7 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt.token',
  token: { sub: '7', role: 'user', username: 'tester' },
};

beforeEach(() => {
  conversationFindUniqueTxMock.mockReset();
  imageFindUniqueTxMock.mockReset();
  messageCreateTxMock.mockReset();
  conversationUpdateTxMock.mockReset();
  conversationFindUniqueMock.mockReset();
  messageFindManyMock.mockReset();
  messageCountMock.mockReset();
  ensureUserCanWriteMock.mockReset();
  transactionMock.mockClear();

  conversationFindUniqueTxMock.mockImplementation(() => Promise.resolve(null));
  imageFindUniqueTxMock.mockImplementation(() => Promise.resolve(null));
  messageCreateTxMock.mockImplementation(() =>
    Promise.resolve({
      id: 555,
      conversationId: 11,
      senderId: 7,
      kind: 'text',
      content: 'hi',
      imageId: null,
      image: null,
      systemEvent: null,
      orderId: null,
      createdAt: new Date('2026-05-08T00:00:00Z'),
    }),
  );
  conversationUpdateTxMock.mockImplementation(() => Promise.resolve({ id: 11 }));
  conversationFindUniqueMock.mockImplementation(() => Promise.resolve(null));
  messageFindManyMock.mockImplementation(() => Promise.resolve([]));
  messageCountMock.mockImplementation(() => Promise.resolve(0));
  ensureUserCanWriteMock.mockImplementation(() => Promise.resolve({ ok: true, value: undefined }));
});

// ─── sendMessage ────────────────────────────────────────────────────

describe('sendMessage', () => {
  test('forbidden when ensureUserCanWrite says guest', async () => {
    ensureUserCanWriteMock.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'forbidden' }),
    );

    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: 'hi',
    });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  test('invalid_params when text content is empty after trim', async () => {
    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: '   ',
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  test('invalid_params when text exceeds MAX_TEXT_LENGTH', async () => {
    const long = 'x'.repeat(2001);
    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: long,
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('invalid_params when text kind also carries image_id', async () => {
    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: 'hi',
      image_id: 12,
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('invalid_params when image kind missing image_id', async () => {
    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'image',
    });

    expect(result).toEqual({ ok: false, error: 'invalid_params' });
  });

  test('not_found when conversation does not exist', async () => {
    conversationFindUniqueTxMock.mockImplementation(() => Promise.resolve(null));

    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: 'hi',
    });

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(messageCreateTxMock).not.toHaveBeenCalled();
  });

  test('forbidden when actor not in conversation', async () => {
    conversationFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 1, userBId: 2 }),
    );

    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: 'hi',
    });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(messageCreateTxMock).not.toHaveBeenCalled();
  });

  test('forbidden when image_id refers to another user upload', async () => {
    conversationFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 7, userBId: 9 }),
    );
    imageFindUniqueTxMock.mockImplementation(() => Promise.resolve({ id: 50, uploaderId: 999 }));

    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'image',
      image_id: 50,
    });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(messageCreateTxMock).not.toHaveBeenCalled();
  });

  test('persists text message and increments peer unread (actor is A → unreadCountB++)', async () => {
    conversationFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 7, userBId: 9 }),
    );
    let updateArgs: TxConversationUpdateArgs | undefined;
    conversationUpdateTxMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({ id: 11 });
    });

    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'text',
      content: '你好',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe('text');
      expect(result.value.content).toBe('hi'); // mocked value
      expect(result.value.image_url).toBeNull();
    }
    expect(updateArgs?.data.unreadCountB).toEqual({ increment: 1 });
    expect(updateArgs?.data.unreadCountA).toBeUndefined();
  });

  test('persists image message and increments unreadCountA when actor is side B', async () => {
    conversationFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 9, userBId: 7 }),
    );
    imageFindUniqueTxMock.mockImplementation(() =>
      Promise.resolve({ id: 50, uploaderId: actor.userId, deletedAt: null }),
    );
    messageCreateTxMock.mockImplementation(() =>
      Promise.resolve({
        id: 901,
        conversationId: 11,
        senderId: 7,
        kind: 'image',
        content: null,
        imageId: 50,
        image: { url: 'https://cos.example.com/chat-50.jpg', deletedAt: null },
        systemEvent: null,
        orderId: null,
        createdAt: new Date('2026-05-08T00:00:00Z'),
      }),
    );
    let updateArgs: TxConversationUpdateArgs | undefined;
    conversationUpdateTxMock.mockImplementation((args) => {
      updateArgs = args;
      return Promise.resolve({ id: 11 });
    });

    const result = await sendMessage(actor, 11 as ConversationId, {
      kind: 'image',
      image_id: 50,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe('image');
      expect(result.value.content).toBeNull();
      expect(result.value.image_url).toBe('https://cos.example.com/chat-50.jpg');
    }
    expect(updateArgs?.data.unreadCountA).toEqual({ increment: 1 });
  });
});

// ─── listMessages ───────────────────────────────────────────────────

describe('listMessages', () => {
  test('not_found when conversation missing', async () => {
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    const result = await listMessages(actor, 11 as ConversationId, { page: 1, pageSize: 20 });

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(messageFindManyMock).not.toHaveBeenCalled();
  });

  test('forbidden when actor not in conversation', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 1, userBId: 2 }),
    );

    const result = await listMessages(actor, 11 as ConversationId, { page: 1, pageSize: 20 });

    expect(result).toEqual({ ok: false, error: 'forbidden' });
    expect(messageFindManyMock).not.toHaveBeenCalled();
  });

  test('returns paginated dtos sorted DESC and converts image rows', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 7, userBId: 9 }),
    );
    messageFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          id: 2,
          conversationId: 11,
          senderId: 7,
          kind: 'image',
          content: null,
          imageId: 50,
          image: { url: 'https://cos.example.com/chat-50.jpg', deletedAt: null },
          systemEvent: null,
          orderId: null,
          createdAt: new Date('2026-05-08T01:00:00Z'),
        },
        {
          id: 1,
          conversationId: 11,
          senderId: 9,
          kind: 'text',
          content: '你好',
          imageId: null,
          image: null,
          systemEvent: null,
          orderId: null,
          createdAt: new Date('2026-05-08T00:00:00Z'),
        },
      ]),
    );
    messageCountMock.mockImplementation(() => Promise.resolve(2));

    const result = await listMessages(actor, 11 as ConversationId, { page: 1, pageSize: 20 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list).toHaveLength(2);
      expect(result.value.list[0]?.kind).toBe('image');
      expect(result.value.list[0]?.image_url).toBe('https://cos.example.com/chat-50.jpg');
      expect(result.value.list[0]?.content).toBeNull();
      expect(result.value.list[1]?.kind).toBe('text');
      expect(result.value.list[1]?.content).toBe('你好');
      expect(result.value.pagination.total).toBe(2);
    }
  });

  test('returns null URL for a soft-deleted image', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ id: 11, userAId: 7, userBId: 9 }),
    );
    messageFindManyMock.mockImplementation(() =>
      Promise.resolve([
        {
          id: 2,
          conversationId: 11,
          senderId: 7,
          kind: 'image',
          content: null,
          imageId: 50,
          image: { url: 'https://cos.example.com/chat-50.jpg', deletedAt: new Date() },
          systemEvent: null,
          orderId: null,
          createdAt: new Date('2026-05-08T01:00:00Z'),
        },
      ]),
    );
    messageCountMock.mockImplementation(() => Promise.resolve(1));

    const result = await listMessages(actor, 11 as ConversationId, { page: 1, pageSize: 20 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.list[0]?.image_url).toBeNull();
    }
  });
});
