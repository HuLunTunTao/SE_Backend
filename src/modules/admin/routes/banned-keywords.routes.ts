import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  createBannedKeyword,
  deleteBannedKeyword,
  listBannedKeywords,
} from '../services/banned-keyword-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { BannedKeywordId } from '../../../utils/ids';

export const adminBannedKeywordsRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/banned_keywords',
    async ({ query }) => {
      const pageQuery = toPageQuery(query);
      const result = await listBannedKeywords({
        ...pageQuery,
        ...(query.keyword !== undefined && query.keyword !== '' ? { keyword: query.keyword } : {}),
      });
      if (!result.ok) return respond(result);
      logger.info('Admin list banned keywords endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .post(
    '/banned_keywords',
    async ({ authenticatedAdmin, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await createBannedKeyword(authenticatedAdmin, body);
      if (!result.ok) return respond(result);
      logger.info('Admin create banned keyword endpoint hit');
      return respond(result);
    },
    {
      body: t.Object({ keyword: t.String({ minLength: 1 }) }),
    },
  )
  .post(
    '/banned_keywords/:keyword_id/delete',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const keywordId = params.keyword_id as BannedKeywordId;
      const result = await deleteBannedKeyword(authenticatedAdmin, keywordId);
      if (!result.ok) return respond(result);
      logger.info({ keywordId }, 'Admin delete banned keyword endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ keyword_id: t.Numeric({ minimum: 1 }) }),
    },
  );
