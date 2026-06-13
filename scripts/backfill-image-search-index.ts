import { IMAGE_SEARCH_CONFIG } from '../src/config/env';
import { prisma } from '../src/database/db-client';
import { logger } from '../src/utils/logger';

interface ItemForBackfill {
  id: number;
  imageIds: number[];
}

async function main(): Promise<void> {
  if (!IMAGE_SEARCH_CONFIG.enabled) {
    logger.info('imageSearch.enabled=false, skip backfill');
    return;
  }

  const items = await prisma.item.findMany({
    where: { status: 'on_sale', imageIds: { isEmpty: false } },
    select: { id: true, imageIds: true },
    orderBy: { id: 'asc' },
  });

  let created = 0;
  let skipped = 0;
  for (const item of items as ItemForBackfill[]) {
    const imageId = item.imageIds[0];
    if (imageId === undefined) {
      skipped += 1;
      continue;
    }
    const existing = await prisma.$queryRaw<{ id: number }[]>`
      SELECT "id"
      FROM "ItemImageEmbedding"
      WHERE
        "itemId" = ${item.id}
        AND "modelProfile" = ${IMAGE_SEARCH_CONFIG.modelProfile}
        AND "modelSha256" = ${IMAGE_SEARCH_CONFIG.modelSha256}
      LIMIT 1
    `;
    if (existing.length > 0) {
      skipped += 1;
      continue;
    }

    await prisma.$executeRaw`
      INSERT INTO "ImageSearchTask" (
        "taskType",
        "status",
        "imageId",
        "itemId",
        "modelProfile",
        "modelSha256",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        'index_item',
        'pending',
        ${imageId},
        ${item.id},
        ${IMAGE_SEARCH_CONFIG.modelProfile},
        ${IMAGE_SEARCH_CONFIG.modelSha256},
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
    `;
    created += 1;
  }

  logger.info({ queued: created, skipped }, 'Image search backfill completed');
}

main()
  .catch((err) => {
    logger.error({ err }, 'Image search backfill failed');
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
