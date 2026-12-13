import { describe, expect, test } from 'bun:test';
import { Elysia, t } from 'elysia';

import './elysia-numeric';

function numericApp() {
  return new Elysia().get(
    '/items/:item_id',
    ({ params }) => ({ item_id: params.item_id, type: typeof params.item_id }),
    { params: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  );
}

describe('safe t.Numeric on Bun', () => {
  test('decodes a path id to a number', async () => {
    const response = await numericApp().handle(new Request('http://local/items/310'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ item_id: 310, type: 'number' });
  });

  test('rejects an id below the minimum', async () => {
    const response = await numericApp().handle(new Request('http://local/items/0'));
    expect(response.status).toBe(422);
  });

  test('rejects a non-numeric id', async () => {
    const response = await numericApp().handle(new Request('http://local/items/abc'));
    expect(response.status).toBe(422);
  });
});
