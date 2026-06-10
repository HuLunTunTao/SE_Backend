import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { Result } from '../../../utils/result';
import type { SellerStatsDto } from '../dto';
import { prisma } from '../../../database/db-client';
import { logger } from '../../../utils/logger';
import { serializeAmount } from '../../../utils/amount';

// 注意：GMV 走 Order → Item.price（Order 表无 price 列）。
// 若 Item.price 在售出后被编辑，历史 GMV 会随之变化；本期不做价格快照。

export async function getSellerStatistics(
  actor: AuthenticatedUser,
): Promise<Result<SellerStatsDto, 'internal_error'>> {
  const sellerId = actor.userId;

  try {
    const [onSaleCount, offShelfCount, completedOrderCount, completedOrders, inProgressOrderCount] =
      await Promise.all([
        prisma.item.count({ where: { sellerId, status: 'on_sale' } }),
        prisma.item.count({ where: { sellerId, status: 'off_shelf' } }),
        prisma.order.count({ where: { sellerId, status: 'completed' } }),
        prisma.order.findMany({
          where: { sellerId, status: 'completed' },
          select: { item: { select: { price: true } } },
        }),
        prisma.order.count({
          where: { sellerId, status: { in: ['pending_payment', 'escrowed'] } },
        }),
      ]);

    const totalGmv = completedOrders.reduce((sum, order) => sum + order.item.price, 0);

    return {
      ok: true,
      value: {
        on_sale_count: onSaleCount,
        off_shelf_count: offShelfCount,
        completed_order_count: completedOrderCount,
        total_gmv: serializeAmount(totalGmv),
        in_progress_order_count: inProgressOrderCount,
      },
    };
  } catch (err) {
    logger.error({ err, sellerId }, 'getSellerStatistics failed');
    return { ok: false, error: 'internal_error' };
  }
}
