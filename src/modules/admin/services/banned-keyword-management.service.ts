// 管理员违禁词管理 service —— CRUD（独立于编译时常量 prohibited-words.ts）
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { BannedKeywordId } from '../../../utils/ids';
import {
  buildPagination,
  normalizePageQuery,
  toPrismaPagination,
  type PageQuery,
} from '../../../utils/pagination';
import type { Pagination } from '../../../utils/api-response';
import { prisma } from '../../../database/db-client';
import { reloadCache } from '../../../services/banned-word-checker.service';
import { writeLog } from './operation-log.service';
import type { BannedKeywordDto } from '../dto';

interface Paginated<T> {
  list: T[];
  pagination: Pagination;
}

export interface ListBannedKeywordsQuery extends PageQuery {
  keyword?: string;
}

export async function listBannedKeywords(
  q: ListBannedKeywordsQuery,
): Promise<Result<Paginated<BannedKeywordDto>, 'internal_error'>> {
  const page = normalizePageQuery(q);
  const where: Record<string, unknown> = {};
  if (q.keyword !== undefined && q.keyword.trim().length > 0) {
    where['keyword'] = { contains: q.keyword.trim() };
  }

  try {
    const [total, keywords] = await Promise.all([
      prisma.bannedKeyword.count({ where }),
      prisma.bannedKeyword.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toPrismaPagination(page),
        select: { id: true, keyword: true, createdAt: true },
      }),
    ]);

    return {
      ok: true,
      value: {
        list: keywords.map((k) => ({
          keyword_id: k.id,
          keyword: k.keyword,
          created_at: Math.floor(k.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(page, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function createBannedKeyword(
  actor: AuthenticatedAdmin,
  input: { keyword: string },
): Promise<Result<BannedKeywordDto, 'conflict' | 'internal_error'>> {
  try {
    const existing = await prisma.bannedKeyword.findUnique({
      where: { keyword: input.keyword },
      select: { id: true },
    });
    if (existing !== null) return { ok: false, error: 'conflict' };

    const created = await prisma.bannedKeyword.create({
      data: { keyword: input.keyword },
      select: { id: true, keyword: true, createdAt: true },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'banned_keyword_create',
      targetType: 'banned_keyword',
      targetId: created.id,
      meta: { keyword: input.keyword },
    });

    reloadCache();

    return {
      ok: true,
      value: {
        keyword_id: created.id,
        keyword: created.keyword,
        created_at: Math.floor(created.createdAt.getTime() / 1000),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function deleteBannedKeyword(
  actor: AuthenticatedAdmin,
  keywordId: BannedKeywordId,
): Promise<Result<void, 'not_found' | 'internal_error'>> {
  try {
    const keyword = await prisma.bannedKeyword.findUnique({
      where: { id: keywordId },
      select: { id: true, keyword: true },
    });
    if (keyword === null) return { ok: false, error: 'not_found' };

    await prisma.bannedKeyword.delete({ where: { id: keywordId } });

    await writeLog({
      adminId: actor.adminId,
      action: 'banned_keyword_delete',
      targetType: 'banned_keyword',
      targetId: keywordId,
      meta: { keyword: keyword.keyword },
    });

    reloadCache();

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
