import { beforeEach, describe, expect, mock, test } from 'bun:test';

// Mock Prisma client
const messageCreateMock = mock(() => Promise.resolve({}));
const conversationFindUniqueMock = mock(
  (): Promise<{ userAId: number; userBId: number } | null> =>
    Promise.resolve({ userAId: 1, userBId: 2 }),
);
const conversationFindFirstMock = mock((): Promise<{ id: number } | null> => Promise.resolve(null));
const conversationCreateMock = mock(() => Promise.resolve({ id: 99 }));
const conversationUpdateMock = mock(() => Promise.resolve({}));

await mock.module('../../../../database/db-client', () => ({
  prisma: {
    message: { create: messageCreateMock },
    conversation: {
      findUnique: conversationFindUniqueMock,
      findFirst: conversationFindFirstMock,
      create: conversationCreateMock,
      update: conversationUpdateMock,
    },
  },
}));

const { sendSystemMessage, findOrCreateConversation } = await import('./system-message.service');

describe('sendSystemMessage', () => {
  beforeEach(() => {
    messageCreateMock.mockReset();
    conversationFindUniqueMock.mockReset();
    conversationUpdateMock.mockReset();
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ userAId: 1, userBId: 2 }),
    );
    messageCreateMock.mockImplementation(() => Promise.resolve({}));
    conversationUpdateMock.mockImplementation(() => Promise.resolve({}));
  });

  test('creates a system message and updates conversation', async () => {
    await sendSystemMessage({
      conversationId: 1,
      senderId: 1,
      systemEvent: 'order_paid',
      orderId: 42,
    });

    expect(conversationFindUniqueMock).toHaveBeenCalledWith({
      where: { id: 1 },
      select: { userAId: true, userBId: true },
    });

    expect(messageCreateMock).toHaveBeenCalledTimes(1);
    const callArg = (messageCreateMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined;
    expect(callArg?.['data']).toBeDefined();
    const data = callArg?.['data'] as Record<string, unknown>;
    expect(data['kind']).toBe('system');
    expect(data['systemEvent']).toBe('order_paid');
    expect(data['orderId']).toBe(42);

    expect(conversationUpdateMock).toHaveBeenCalledTimes(1);
  });

  test('silently ignores missing conversation', async () => {
    conversationFindUniqueMock.mockImplementation(() => Promise.resolve(null));

    await sendSystemMessage({
      conversationId: 999,
      senderId: 1,
      systemEvent: 'order_paid',
    });

    expect(messageCreateMock).not.toHaveBeenCalled();
  });

  test('increments unreadCountB when sender is userA', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ userAId: 1, userBId: 2 }),
    );

    await sendSystemMessage({
      conversationId: 1,
      senderId: 1, // = userA
      systemEvent: 'order_shipped',
    });

    const updateArg = (conversationUpdateMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined;
    const updateData = updateArg?.['data'] as Record<string, unknown>;
    expect(updateData['unreadCountB']).toEqual({ increment: 1 });
  });

  test('increments unreadCountA when sender is userB', async () => {
    conversationFindUniqueMock.mockImplementation(() =>
      Promise.resolve({ userAId: 1, userBId: 2 }),
    );

    await sendSystemMessage({
      conversationId: 1,
      senderId: 2, // = userB
      systemEvent: 'order_completed',
    });

    const updateArg = (conversationUpdateMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined;
    const updateData = updateArg?.['data'] as Record<string, unknown>;
    expect(updateData['unreadCountA']).toEqual({ increment: 1 });
  });
});

describe('findOrCreateConversation', () => {
  beforeEach(() => {
    conversationFindFirstMock.mockReset();
    conversationCreateMock.mockReset();
    conversationFindFirstMock.mockImplementation(() => Promise.resolve(null));
    conversationCreateMock.mockImplementation(() => Promise.resolve({ id: 99 }));
  });

  test('returns existing conversation id when found', async () => {
    conversationFindFirstMock.mockImplementation(() => Promise.resolve({ id: 42 }));

    const id = await findOrCreateConversation(1, 2, 10);

    expect(id).toBe(42);
    expect(conversationCreateMock).not.toHaveBeenCalled();
  });

  test('creates new conversation when not found', async () => {
    const id = await findOrCreateConversation(3, 4);

    expect(id).toBe(99);
    expect(conversationCreateMock).toHaveBeenCalledTimes(1);
  });

  test('canonicalizes pair (larger id first)', async () => {
    await findOrCreateConversation(10, 5);

    const createArg = (conversationCreateMock.mock.calls[0] as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined;
    const createData = createArg?.['data'] as Record<string, unknown>;
    expect(createData['userAId']).toBe(5);
    expect(createData['userBId']).toBe(10);
  });

  test('returns null on db error', async () => {
    conversationFindFirstMock.mockImplementation(() => {
      throw new Error('DB down');
    });

    const id = await findOrCreateConversation(1, 2);
    expect(id).toBeNull();
  });
});
