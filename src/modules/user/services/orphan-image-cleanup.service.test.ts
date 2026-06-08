import { beforeEach, describe, expect, mock, test } from 'bun:test';

process.env['APP_ENV'] = 'test';

const imageFindManyMock = mock(() =>
  Promise.resolve([
    { id: 1, storageKey: 'test/referenced.png' },
    { id: 2, storageKey: 'test/orphan.png' },
  ]),
);
const imageUpdateManyMock = mock((_args: unknown) => Promise.resolve({ count: 1 }));
const userCountMock = mock((args: { where: { avatarImageId: number } }) =>
  Promise.resolve(args.where.avatarImageId === 1 ? 1 : 0),
);
const messageCountMock = mock(() => Promise.resolve(0));
const itemCountMock = mock(() => Promise.resolve(0));

await mock.module('../../../database/db-client', () => ({
  prisma: {
    image: {
      findMany: imageFindManyMock,
      updateMany: imageUpdateManyMock,
    },
    user: { count: userCountMock },
    message: { count: messageCountMock },
    item: { count: itemCountMock },
  },
}));

const deleteImageObjectsMock = mock((storageKeys: string[]) =>
  Promise.resolve(new Set(storageKeys)),
);

await mock.module('./image-storage.service', () => ({
  deleteImageObjects: deleteImageObjectsMock,
}));

const { cleanupOrphanImages } = await import('./orphan-image-cleanup.service');

beforeEach(() => {
  imageFindManyMock.mockClear();
  imageUpdateManyMock.mockClear();
  userCountMock.mockClear();
  messageCountMock.mockClear();
  itemCountMock.mockClear();
  deleteImageObjectsMock.mockClear();
});

describe('cleanupOrphanImages', () => {
  test('deletes only unreferenced images and marks them deleted', async () => {
    const result = await cleanupOrphanImages();

    expect(result).toEqual({ scanned: 2, deleted: 1, skipped: false });
    expect(deleteImageObjectsMock).toHaveBeenCalledWith(['test/orphan.png']);
    const updateArgs = imageUpdateManyMock.mock.calls[0]?.[0] as
      | { where: { storageKey: { in: string[] } } }
      | undefined;
    expect(updateArgs?.where.storageKey.in).toEqual(['test/orphan.png']);
  });
});
