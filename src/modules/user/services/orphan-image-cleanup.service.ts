import { prisma } from '../../../database/db-client';
import { APP_ENV, IMAGE_STORAGE_CONFIG } from '../../../config/env';
import { logger } from '../../../utils/logger';
import { deleteImageObjects } from './image-storage.service';

export interface OrphanImageCleanupResult {
  scanned: number;
  deleted: number;
  skipped: boolean;
}

let cleanupRunning = false;

export async function cleanupOrphanImages(): Promise<OrphanImageCleanupResult> {
  if (cleanupRunning) {
    return { scanned: 0, deleted: 0, skipped: true };
  }
  cleanupRunning = true;

  try {
    const config = IMAGE_STORAGE_CONFIG.storage.cos;
    const cutoff = new Date(Date.now() - config.orphanRetentionHours * 60 * 60 * 1000);
    const now = new Date();

    const expiredGrants = await prisma.imageUploadGrant.findMany({
      where: {
        confirmedAt: null,
        expiresAt: { lt: now },
      },
      orderBy: { createdAt: 'asc' },
      take: config.orphanCleanupBatchSize,
      select: {
        storageKey: true,
      },
    });
    const expiredGrantStorageKeys = expiredGrants.map((grant) => grant.storageKey);
    const deletedGrantStorageKeys = await deleteImageObjects(expiredGrantStorageKeys);
    if (deletedGrantStorageKeys.size > 0) {
      await prisma.imageUploadGrant.deleteMany({
        where: {
          storageKey: { in: [...deletedGrantStorageKeys] },
          confirmedAt: null,
        },
      });
    }

    const candidates = await prisma.image.findMany({
      where: {
        deletedAt: null,
        createdAt: { lt: cutoff },
      },
      orderBy: { createdAt: 'asc' },
      take: config.orphanCleanupBatchSize,
      select: {
        id: true,
        storageKey: true,
      },
    });

    const orphanStorageKeys: string[] = [];
    for (const candidate of candidates) {
      if (await isImageReferenced(candidate.id)) {
        continue;
      }
      orphanStorageKeys.push(candidate.storageKey);
    }

    const deletedStorageKeys = await deleteImageObjects(orphanStorageKeys);
    if (deletedStorageKeys.size > 0) {
      await prisma.image.updateMany({
        where: { storageKey: { in: [...deletedStorageKeys] }, deletedAt: null },
        data: { deletedAt: new Date() },
      });
    }

    return {
      scanned: expiredGrants.length + candidates.length,
      deleted: deletedGrantStorageKeys.size + deletedStorageKeys.size,
      skipped: false,
    };
  } finally {
    cleanupRunning = false;
  }
}

export function startOrphanImageCleanupScheduler(): void {
  if (APP_ENV === 'test') {
    return;
  }

  const intervalMs = IMAGE_STORAGE_CONFIG.storage.cos.orphanCleanupIntervalHours * 60 * 60 * 1000;
  setInterval(() => {
    void cleanupOrphanImages()
      .then((result) => {
        logger.info(result, 'Orphan image cleanup finished');
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'Orphan image cleanup failed');
      });
  }, intervalMs);
}

async function isImageReferenced(imageId: number): Promise<boolean> {
  const [avatarUserCount, messageCount, itemCount, appealCount, reportCount, orderEvidenceCount] =
    await Promise.all([
      prisma.user.count({ where: { avatarImageId: imageId } }),
      prisma.message.count({ where: { imageId } }),
      prisma.item.count({ where: { imageIds: { has: imageId } } }),
      prisma.verificationAppeal.count({ where: { evidenceImageIds: { has: imageId } } }),
      prisma.report.count({ where: { evidenceImageIds: { has: imageId } } }),
      prisma.order.count({
        where: {
          OR: [
            { shippingEvidenceImageIds: { has: imageId } },
            { disputeEvidenceImageIds: { has: imageId } },
          ],
        },
      }),
    ]);

  return (
    avatarUserCount > 0 ||
    messageCount > 0 ||
    itemCount > 0 ||
    appealCount > 0 ||
    reportCount > 0 ||
    orderEvidenceCount > 0
  );
}
