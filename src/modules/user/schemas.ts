import { t } from 'elysia';

// 复用 Elysia schema，避免 items.routes.ts 和 public.routes.ts 各自定义
export const itemConditionSchema = t.Union([
  t.Literal('brand_new'),
  t.Literal('like_new'),
  t.Literal('lightly_used'),
  t.Literal('visibly_used'),
  t.Literal('defective'),
]);
