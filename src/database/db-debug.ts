import { logger } from '../utils/logger';
import { prisma } from './db-client';

async function clearDatabase(): Promise<void> {
  await prisma.$transaction([
    prisma.walletTransaction.deleteMany(),
    prisma.escrowAccount.deleteMany(),
    prisma.wallet.deleteMany(),
    prisma.order.deleteMany(),
    prisma.item.deleteMany(),
    prisma.user.deleteMany(),
    prisma.admin.deleteMany(),
    prisma.punishment.deleteMany(),
    prisma.adminOperationLog.deleteMany(),
  ]);
}

await clearDatabase();
logger.info('Database cleared successfully');
