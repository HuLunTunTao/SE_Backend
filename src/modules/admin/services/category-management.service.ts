// 管理员分类管理 service —— CRUD
import type { AuthenticatedAdmin } from '../../../middleware/auth-admin';
import type { Result } from '../../../utils/result';
import type { CategoryId } from '../../../utils/ids';
import { prisma } from '../../../database/db-client';
import { writeLog } from './operation-log.service';
import type { CategoryDto } from '../dto';

export async function listCategories(): Promise<
  Result<{ categories: CategoryDto[] }, 'internal_error'>
> {
  try {
    const categories = await prisma.category.findMany({
      orderBy: { sortOrder: 'asc' },
      select: { id: true, name: true, parentId: true, sortOrder: true },
    });

    return {
      ok: true,
      value: {
        categories: categories.map((c) => ({
          category_id: c.id,
          name: c.name,
          parent_id: c.parentId,
          sort_order: c.sortOrder,
        })),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export interface CreateCategoryInput {
  name: string;
  parent_id?: number | null;
  sort_order?: number;
}

export async function createCategory(
  actor: AuthenticatedAdmin,
  input: CreateCategoryInput,
): Promise<Result<CategoryDto, 'conflict' | 'not_found' | 'internal_error'>> {
  try {
    if (input.parent_id !== undefined && input.parent_id !== null) {
      const parent = await prisma.category.findUnique({
        where: { id: input.parent_id as CategoryId },
        select: { id: true },
      });
      if (parent === null) return { ok: false, error: 'not_found' };
    }

    const existing = await prisma.category.findUnique({
      where: { name: input.name },
      select: { id: true },
    });
    if (existing !== null) return { ok: false, error: 'conflict' };

    const created = await prisma.category.create({
      data: {
        name: input.name,
        parentId: input.parent_id ?? null,
        sortOrder: input.sort_order ?? 0,
      },
      select: { id: true, name: true, parentId: true, sortOrder: true },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'category_create',
      targetType: 'category',
      targetId: created.id,
      meta: { name: input.name },
    });

    return {
      ok: true,
      value: {
        category_id: created.id,
        name: created.name,
        parent_id: created.parentId,
        sort_order: created.sortOrder,
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export interface UpdateCategoryInput {
  name?: string;
  parent_id?: number | null;
  sort_order?: number;
}

export async function updateCategory(
  actor: AuthenticatedAdmin,
  categoryId: CategoryId,
  input: UpdateCategoryInput,
): Promise<Result<CategoryDto, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const category = await prisma.category.findUnique({
      where: { id: categoryId },
      select: { id: true },
    });
    if (category === null) return { ok: false, error: 'not_found' };

    if (input.name !== undefined) {
      const dup = await prisma.category.findUnique({
        where: { name: input.name },
        select: { id: true },
      });
      if (dup !== null && dup.id !== categoryId) {
        return { ok: false, error: 'conflict' };
      }
    }

    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data['name'] = input.name;
    if (input.parent_id !== undefined) data['parentId'] = input.parent_id;
    if (input.sort_order !== undefined) data['sortOrder'] = input.sort_order;

    const updated = await prisma.category.update({
      where: { id: categoryId },
      data,
      select: { id: true, name: true, parentId: true, sortOrder: true },
    });

    await writeLog({
      adminId: actor.adminId,
      action: 'category_update',
      targetType: 'category',
      targetId: categoryId,
      meta: { changes: { ...input } },
    });

    return {
      ok: true,
      value: {
        category_id: updated.id,
        name: updated.name,
        parent_id: updated.parentId,
        sort_order: updated.sortOrder,
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

export async function deleteCategory(
  actor: AuthenticatedAdmin,
  categoryId: CategoryId,
): Promise<Result<void, 'not_found' | 'conflict' | 'internal_error'>> {
  try {
    const category = await prisma.category.findUnique({
      where: { id: categoryId },
      select: { id: true, name: true, _count: { select: { children: true } } },
    });
    if (category === null) return { ok: false, error: 'not_found' };
    if (category._count.children > 0) return { ok: false, error: 'conflict' };

    // 检查是否有商品使用此分类名
    const itemCount = await prisma.item.count({
      where: { category: category.name },
    });
    if (itemCount > 0) return { ok: false, error: 'conflict' };

    await prisma.category.delete({ where: { id: categoryId } });

    await writeLog({
      adminId: actor.adminId,
      action: 'category_delete',
      targetType: 'category',
      targetId: categoryId,
    });

    return { ok: true, value: undefined };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
