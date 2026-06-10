import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  createCategory,
  deleteCategory,
  listCategories,
  updateCategory,
} from '../services/category-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import type { CategoryId } from '../../../utils/ids';

export const adminCategoriesRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get('/categories', async () => {
    const result = await listCategories();
    if (!result.ok) return respond(result);
    logger.info('Admin list categories endpoint hit');
    return respond(result);
  })
  .post(
    '/categories',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await createCategory(authenticatedAdmin, body);
      if (!result.ok) return respond(result);
      logger.info('Admin create category endpoint hit');
      return respond(result);
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        parent_id: t.Optional(t.Union([t.Numeric({ minimum: 1 }), t.Null()])),
        sort_order: t.Optional(t.Number()),
      }),
    },
  )
  .put(
    '/categories/:category_id',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const categoryId = params.category_id as CategoryId;
      const result = await updateCategory(authenticatedAdmin, categoryId, body);
      if (!result.ok) return respond(result);
      logger.info({ categoryId }, 'Admin update category endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ category_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1 })),
        parent_id: t.Optional(t.Union([t.Numeric({ minimum: 1 }), t.Null()])),
        sort_order: t.Optional(t.Number()),
      }),
    },
  )
  .delete(
    '/categories/:category_id',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const categoryId = params.category_id as CategoryId;
      const result = await deleteCategory(authenticatedAdmin, categoryId);
      if (!result.ok) return respond(result);
      logger.info({ categoryId }, 'Admin delete category endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ category_id: t.Numeric({ minimum: 1 }) }),
    },
  );
