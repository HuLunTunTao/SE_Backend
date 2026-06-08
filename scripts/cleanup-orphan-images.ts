import { prisma } from '../src/database/db-client';
import { logger } from '../src/utils/logger';
import { cleanupOrphanImages } from '../src/modules/user/services/orphan-image-cleanup.service';

try {
  const result = await cleanupOrphanImages();
  logger.info(result, 'Manual orphan image cleanup finished');
} finally {
  await prisma.$disconnect();
}
