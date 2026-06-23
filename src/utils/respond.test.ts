// respond() / respondEmpty() — 验证错误映射优先级和成功响应格式。

import { describe, expect, mock, test } from 'bun:test';
import type { Result } from './result';

// mock requestContext for getRequestId
await mock.module('./logger', () => ({
  logger: {
    info: (): void => {
      /* 测试桩:无需记录日志 */
    },
    warn: (): void => {
      /* 测试桩:无需记录日志 */
    },
    error: (): void => {
      /* 测试桩:无需记录日志 */
    },
  },
  requestContext: { getStore: (): { requestId: string } => ({ requestId: 'req_test' }) },
  runWithRequestId: <T>(_requestId: string, fn: () => T): T => fn(),
}));

const { respond, respondEmpty } = await import('./respond');

/** Elysia status() wraps the body in .response; extract it for assertions. */
interface ResponseBody {
  code: number;
  message: string;
  data: unknown;
  request_id: string;
}
function bodyOf(resp: unknown): ResponseBody {
  if (typeof resp === 'object' && resp !== null && 'response' in resp) {
    return (resp as { response: ResponseBody }).response;
  }
  return resp as ResponseBody;
}

describe('respond', () => {
  // ── success ──────────────────────────────────────────────────────────

  test('ok result → 200 with data', () => {
    const result: Result<{ id: number }, string> = { ok: true, value: { id: 1 } };
    const b = bodyOf(respond(result));
    expect(b).toEqual({ code: 200, message: 'ok', data: { id: 1 }, request_id: 'req_test' });
  });

  test('ok result → 200 with custom message (string)', () => {
    const result: Result<{ id: number }, string> = { ok: true, value: { id: 1 } };
    const b = bodyOf(respond(result, '下单成功'));
    expect(b.code).toBe(200);
    expect(b.message).toBe('下单成功');
  });

  test('ok result → 200 with options.message', () => {
    const result: Result<{ id: number }, string> = { ok: true, value: { id: 1 } };
    const b = bodyOf(respond(result, { message: '支付成功' }));
    expect(b.code).toBe(200);
    expect(b.message).toBe('支付成功');
  });

  // ── error: apiErrorDefinitions lookup ─────────────────────────────────

  test('"invalid_params" → 400', () => {
    const b = bodyOf(respond({ ok: false, error: 'invalid_params' }));
    expect(b.code).toBe(400);
    expect(b.message).toBe('invalid_params');
  });

  test('"unauthorized" → 401', () => {
    const b = bodyOf(respond({ ok: false, error: 'unauthorized' }));
    expect(b.code).toBe(401);
  });

  test('"forbidden" → 403', () => {
    const b = bodyOf(respond({ ok: false, error: 'forbidden' }));
    expect(b.code).toBe(403);
  });

  test('"not_found" → 404', () => {
    const b = bodyOf(respond({ ok: false, error: 'not_found' }));
    expect(b.code).toBe(404);
  });

  test('"conflict" → 409', () => {
    const b = bodyOf(respond({ ok: false, error: 'conflict' }));
    expect(b.code).toBe(409);
  });

  test('"internal_error" → 500', () => {
    const b = bodyOf(respond({ ok: false, error: 'internal_error' }));
    expect(b.code).toBe(500);
  });

  // ── error: email-specific codes ───────────────────────────────────────

  test('"email_already_verified" → 409', () => {
    const b = bodyOf(respond({ ok: false, error: 'email_already_verified' }));
    expect(b.code).toBe(409);
    expect(b.message).toBe('email_already_verified');
  });

  test('"email_rate_limited" → 409', () => {
    const b = bodyOf(respond({ ok: false, error: 'email_rate_limited' }));
    expect(b.code).toBe(409);
  });

  // ── error: overrides ──────────────────────────────────────────────────

  test('override takes priority over apiErrorDefinitions', () => {
    const b = bodyOf(respond({ ok: false, error: 'not_found' }, { overrides: { not_found: 400 } }));
    expect(b.code).toBe(400);
    // override 只改 HTTP 状态码，message 必须保留原始错误字符串，不能回退成 400 默认值。
    expect(b.message).toBe('not_found');
  });

  test('custom error with override → correct status', () => {
    const b = bodyOf(
      respond({ ok: false, error: 'wallet_not_found' }, { overrides: { wallet_not_found: 409 } }),
    );
    expect(b.code).toBe(409);
    expect(b.message).toBe('wallet_not_found');
  });

  test('override preserves the original error message (regression: insufficient_balance ≠ conflict)', () => {
    // 回归用例：余额不足曾被错误地返回成 message='conflict'，导致前端误判为订单状态冲突。
    const b = bodyOf(
      respond(
        { ok: false, error: 'insufficient_balance' },
        { overrides: { insufficient_balance: 409 } },
      ),
    );
    expect(b.code).toBe(409);
    expect(b.message).toBe('insufficient_balance');
  });

  test('override with an error not registered in apiErrorDefinitions does not throw', () => {
    // override 分支不得走 apiErrorDefinitions 查表，否则对未注册的 error 会读 undefined 抛错。
    // 用一个故意未注册的 error 字符串验证健壮性（保留原始 message，按 override 返回状态码）。
    const b = bodyOf(
      respond(
        { ok: false, error: 'totally_unregistered_error' },
        { overrides: { totally_unregistered_error: 502 } },
      ),
    );
    expect(b.code).toBe(502);
    expect(b.message).toBe('totally_unregistered_error');
  });

  test('custom error without override → 500 fallback', () => {
    const b = bodyOf(respond({ ok: false, error: 'some_unknown_error' }));
    expect(b.code).toBe(500);
    expect(b.message).toBe('internal_error');
  });

  test('multiple overrides', () => {
    const overrides = { wallet_not_found: 409, wallet_unavailable: 409, insufficient_balance: 409 };
    const walletUnavailable = bodyOf(
      respond({ ok: false, error: 'wallet_unavailable' }, { overrides }),
    );
    expect(walletUnavailable.code).toBe(409);
    expect(walletUnavailable.message).toBe('wallet_unavailable');
    const insufficient = bodyOf(
      respond({ ok: false, error: 'insufficient_balance' }, { overrides }),
    );
    expect(insufficient.code).toBe(409);
    expect(insufficient.message).toBe('insufficient_balance');
  });
});

describe('respondEmpty', () => {
  test('ok result → 200 with empty data', () => {
    const b = bodyOf(respondEmpty({ ok: true, value: undefined }));
    expect(b).toEqual({ code: 200, message: 'ok', data: {}, request_id: 'req_test' });
  });

  test('ok result → 200 with custom message', () => {
    const b = bodyOf(respondEmpty({ ok: true, value: undefined }, '操作成功'));
    expect(b.message).toBe('操作成功');
    expect(b.data).toEqual({});
  });

  test('error → mapped correctly', () => {
    const b = bodyOf(respondEmpty({ ok: false, error: 'forbidden' }));
    expect(b.code).toBe(403);
  });
});
