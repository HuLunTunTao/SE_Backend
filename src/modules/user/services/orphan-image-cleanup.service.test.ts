import { beforeEach, describe, expect, mock, test } from 'bun:test';

process.env['APP_ENV'] = 'test';

const imageFindManyMock = mock(() =>
  Promise.resolve([
    { id: 1, storageKey: 'test/referenced.png' },
    { id: 2, storageKey: 'test/orphan.png' },
  ]),
);
const imageUpdateManyMock = mock((_args: unknown) => Promise.resolve({ count: 1 }));
const grantFindManyMock = mock(() =>
  Promise.resolve([{ storageKey: 'test/expired-unconfirmed.png' }]),
);
const grantDeleteManyMock = mock((_args: unknown) => Promise.resolve({ count: 1 }));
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
    imageUploadGrant: {
      findMany: grantFindManyMock,
      deleteMany: grantDeleteManyMock,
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
  grantFindManyMock.mockClear();
  grantDeleteManyMock.mockClear();
  userCountMock.mockClear();
  messageCountMock.mockClear();
  itemCountMock.mockClear();
  deleteImageObjectsMock.mockClear();
});

describe('cleanupOrphanImages', () => {
  test('deletes only unreferenced images and marks them deleted', async () => {
    const result = await cleanupOrphanImages();

    expect(result).toEqual({ scanned: 3, deleted: 2, skipped: false });
    expect(deleteImageObjectsMock).toHaveBeenCalledWith(['test/expired-unconfirmed.png']);
    expect(deleteImageObjectsMock).toHaveBeenCalledWith(['test/orphan.png']);
    const deleteGrantArgs = grantDeleteManyMock.mock.calls[0]?.[0] as
      | { where: { storageKey: { in: string[] } } }
      | undefined;
    expect(deleteGrantArgs?.where.storageKey.in).toEqual(['test/expired-unconfirmed.png']);
    const updateArgs = imageUpdateManyMock.mock.calls[0]?.[0] as
      | { where: { storageKey: { in: string[] } } }
      | undefined;
    expect(updateArgs?.where.storageKey.in).toEqual(['test/orphan.png']);
  });
});
