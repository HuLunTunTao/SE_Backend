import { t } from 'elysia';

export const userStatusSchema = t.Enum({
  active: 'active',
  banned: 'banned',
});