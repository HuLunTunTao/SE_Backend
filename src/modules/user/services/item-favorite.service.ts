import { prisma } from '../../../database/db-client';
import type { Prisma } from '../../../database/schema/client';
import type { AuthenticatedUser } from '../../../middleware/auth-user';
import type { Pagination } from '../../../utils/api-response';
import { serializeAmount } from '../../../utils/amount';
import type { ItemId } from '../../../utils/ids';
import { logger } from '../../../utils/logger';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Result } from '../../../utils/result';
import { toUnixSeconds } from '../../../utils/time';
import type { FavoriteItemDto, FavoriteStatusFilter, ItemStatus } from '../dto';
import { getImageUrlMap } from './image.service';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListFavoritesQuery extends PageQuery {
  status?: FavoriteStatusFilter;
}

const FAVORITABLE_STATUSES = ['on_sale', 'reserved', 'trading', 'sold'] as const;

export async function getFavoriteStatus(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<Result<{ is_favorited: boolean }, 'internal_error'>> {
  try {
    const favorite = await prisma.itemFavorite.findUnique({
      where: { userId_itemId: { userId: actor.userId, itemId } },
      select: { id: true },
    });
    return { ok: true, value: { is_favorited: favorite !== null } };
  } catch (err) {
    logger.error({ err, userId: actor.userId, itemId }, 'Failed to get item favorite status');
    return { ok: false, error: 'internal_error' };
  }
}

export async function favoriteItem(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<
  Result<
    { item_id: number; is_favorited: true },
    'not_found' | 'invalid_params' | 'forbidden' | 'internal_error'
  >
> {
  const writeAccess = await ensureFavoriteCanBeChanged(actor);
  if (!writeAccess.ok) return writeAccess;

  try {
    const item = await prisma.item.findUnique({
      where: { id: itemId },
      select: { id: true, sellerId: true, status: true },
    });
    if (
      item === null ||
      !FAVORITABLE_STATUSES.includes(item.status as (typeof FAVORITABLE_STATUSES)[number])
    ) {
      return { ok: false, error: 'not_found' };
    }
    if (item.sellerId === actor.userId) return { ok: false, error: 'invalid_params' };

    await prisma.itemFavorite.upsert({
      where: { userId_itemId: { userId: actor.userId, itemId } },
      create: { userId: actor.userId, itemId },
      update: {},
    });
    return { ok: true, value: { item_id: itemId, is_favorited: true } };
  } catch (err) {
    logger.error({ err, userId: actor.userId, itemId }, 'Failed to favorite item');
    return { ok: false, error: 'internal_error' };
  }
}

export async function unfavoriteItem(
  actor: AuthenticatedUser,
  itemId: ItemId,
): Promise<
  Result<{ item_id: number; is_favorited: false }, 'not_found' | 'forbidden' | 'internal_error'>
> {
  const writeAccess = await ensureFavoriteCanBeChanged(actor);
  if (!writeAccess.ok) return writeAccess;

  try {
    await prisma.itemFavorite.deleteMany({ where: { userId: actor.userId, itemId } });
    return { ok: true, value: { item_id: itemId, is_favorited: false } };
  } catch (err) {
    logger.error({ err, userId: actor.userId, itemId }, 'Failed to unfavorite item');
    return { ok: false, error: 'internal_error' };
  }
}

export async function batchRemoveFavorites(
  actor: AuthenticatedUser,
  itemIds: ItemId[],
): Promise<
  Result<{ removed_count: number }, 'invalid_params' | 'not_found' | 'forbidden' | 'internal_error'>
> {
  if (itemIds.length === 0) return { ok: false, error: 'invalid_params' };
  const writeAccess = await ensureFavoriteCanBeChanged(actor);
  if (!writeAccess.ok) return writeAccess;

  try {
    const result = await prisma.itemFavorite.deleteMany({
      where: { userId: actor.userId, itemId: { in: [...new Set(itemIds)] } },
    });
    return { ok: true, value: { removed_count: result.count } };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to batch remove favorites');
    return { ok: false, error: 'internal_error' };
  }
}

export async function listFavorites(
  actor: AuthenticatedUser,
  query: ListFavoritesQuery,
): Promise<Result<Paginated<FavoriteItemDto>, 'internal_error'>> {
  const page = normalizePageQuery(query);
  const where: Prisma.ItemFavoriteWhereInput = {
    userId: actor.userId,
    ...(query.status === undefined || query.status === 'all'
      ? {}
      : { item: { status: { in: [...toFavoriteItemStatuses(query.status)] } } }),
  };

  try {
    const [total, favorites] = await Promise.all([
      prisma.itemFavorite.count({ where }),
      prisma.itemFavorite.findMany({
        where,
        ...toPrismaPagination(page),
        orderBy: { createdAt: 'desc' },
        select: {
          createdAt: true,
          item: {
            select: {
              id: true,
              name: true,
              price: true,
              imageIds: true,
              status: true,
              sellerId: true,
              seller: { select: { nickname: true } },
            },
          },
        },
      }),
    ]);
    const coverUrlMap = await getImageUrlMap(
      favorites.flatMap((favorite) => favorite.item.imageIds.slice(0, 1)),
    );

    return {
      ok: true,
      value: {
        list: favorites.map((favorite) => ({
          item_id: favorite.item.id,
          name: favorite.item.name,
          price: serializeAmount(favorite.item.price),
          cover_image: coverUrlMap.get(favorite.item.imageIds[0] ?? -1) ?? null,
          status: favorite.item.status,
          seller_id: favorite.item.sellerId,
          seller_nickname: favorite.item.seller.nickname,
          favorited_at: toUnixSeconds(favorite.createdAt),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to list favorites');
    return { ok: false, error: 'internal_error' };
  }
}

function toFavoriteItemStatuses(
  status: Exclude<FavoriteStatusFilter, 'all'>,
): readonly ItemStatus[] {
  if (status === 'trading') return ['reserved', 'trading'] as const;
  if (status === 'off_shelf') return ['off_shelf', 'rejected', 'pending_review'] as const;
  return [status] as const;
}

async function ensureFavoriteCanBeChanged(
  actor: AuthenticatedUser,
): Promise<Result<void, 'not_found' | 'forbidden' | 'internal_error'>> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: actor.userId },
      select: { status: true, bannedUntil: true },
    });
    if (user === null) return { ok: false, error: 'not_found' };
    if (user.status === 'banned' && (user.bannedUntil === null || user.bannedUntil > new Date())) {
      return { ok: false, error: 'forbidden' };
    }
    return { ok: true, value: undefined };
  } catch (err) {
    logger.error({ err, userId: actor.userId }, 'Failed to check favorite write access');
    return { ok: false, error: 'internal_error' };
  }
}
