import { Elysia, t } from 'elysia';

import { browseItems, getItemDetailForBuyer } from '../services/item-browse.service';
import { buildApiResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ItemId } from '../../../utils/ids';
import type { ItemCondition, ItemTradeLocation } from '../dto';
import { itemConditionSchema } from '../schemas';
import { createOptionalUserAuthPlugin } from '../../../middleware/auth-user';

const itemBrowseSortSchema = t.Union([
  t.Literal('newest'),
  t.Literal('price_asc'),
  t.Literal('price_desc'),
]);

const itemTradeLocationValues = [
  'east_campus',
  'west_campus',
  'online',
  'peili',
  'yantai',
  'sanya',
  'other',
] as const;

function parseTradeLocations(value: string | undefined): ItemTradeLocation[] | undefined {
  if (value === undefined) return undefined;
  const locations = value
    .split(',')
    .map((e) => e.trim())
    .filter((e): e is ItemTradeLocation =>
      itemTradeLocationValues.includes(e as ItemTradeLocation),
    );
  return locations.length === 0 ? undefined : locations;
}

export const userPublicRoutes = new Elysia()
  .use(createOptionalUserAuthPlugin())
  .get(
    '/items',
    async ({ authenticatedUser, query }) => {
      const tradeLocations = parseTradeLocations(query.trade_location);
      const q = {
        ...toPageQuery(query),
        ...(query.category === undefined ? {} : { category: query.category }),
        ...(query.condition === undefined ? {} : { condition: query.condition as ItemCondition }),
        ...(query.min_price === undefined ? {} : { minPrice: query.min_price }),
        ...(query.max_price === undefined ? {} : { maxPrice: query.max_price }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
        ...(query.sort === undefined ? {} : { sort: query.sort }),
        ...(tradeLocations === undefined ? {} : { tradeLocations }),
      };
      const feedValue = (query.feed as 'recommend' | 'plain' | undefined) ?? 'recommend';
      const result =
        authenticatedUser !== undefined
          ? await browseItems(q, { actor: authenticatedUser, feed: feedValue })
          : await browseItems(q, { feed: feedValue });
      if (!result.ok) return respond(result);
      logger.info('Public browse items endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        category: t.Optional(t.String()),
        condition: t.Optional(itemConditionSchema),
        min_price: t.Optional(t.String()),
        max_price: t.Optional(t.String()),
        keyword: t.Optional(t.String()),
        sort: t.Optional(itemBrowseSortSchema),
        trade_location: t.Optional(t.String()),
        feed: t.Optional(t.Union([t.Literal('recommend'), t.Literal('plain')])),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items/:item_id',
    async ({ params }) => {
      const itemId = params.item_id as ItemId;
      const result = await getItemDetailForBuyer(itemId);
      if (!result.ok) return respond(result);
      logger.info({ itemId }, 'Public get item detail endpoint hit');
      return respond(result);
    },
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get('/items/templates', () => {
    return buildApiResponse({
      categories: [
        { value: '教材', key: 'textbooks', label: '教材书籍' },
        { value: '数码', key: 'electronics', label: '数码产品' },
        { value: '日用', key: 'dorm', label: '宿舍用品' },
        { value: '办公', key: 'office', label: '办公用品' },
        { value: '运动', key: 'sports', label: '运动户外' },
        { value: '其他', key: 'other', label: '其他/自由填写' },
      ],
    });
  });
