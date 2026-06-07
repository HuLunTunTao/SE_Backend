import { describe, expect, test } from 'bun:test';

process.env['APP_ENV'] = 'test';

const emailSenderModule = await import('../src/utils/email-sender');
const sendVerificationEmailWithConfigForTest = emailSenderModule.__sendVerificationEmailWithConfig;

interface CapturedCall {
  url: string;
  body: unknown;
  headers: Record<string, string>;
}

interface CapturedLog {
  level: 'info' | 'warn' | 'error';
  object: Record<string, unknown>;
  message: string;
}

const baseConfig = {
  mockEnabled: false,
  service: {
    baseUrl: 'http://127.0.0.1:3001',
    sharedSecret: 'email-service-secret',
    loginPath: '/login',
    sendVerificationPath: '/send_verfication',
    requestTimeoutMs: 100,
  },
};

describe('email sender', () => {
  test('mock mode returns success without calling fetch or logging code', async () => {
    const logs: CapturedLog[] = [];
    const fetcher = (): Promise<Response> =>
      Promise.reject(new Error('fetch should not be called in mock mode'));

    const result = await sendVerificationEmailWithConfigForTest(
      'student@cau.edu.cn',
      '123456',
      { ...baseConfig, mockEnabled: true },
      fetcher,
      buildLogger(logs),
    );

    expect(result.ok).toBe(true);
    expect(logs.some((entry) => entry.object['stage'] === 'mock_logged')).toBe(true);
    expect(JSON.stringify(logs)).toContain('student@cau.edu.cn');
    expect(JSON.stringify(logs)).not.toContain('123456');
  });

  test('real mode logs in, sends verification, and uses raw Authorization token', async () => {
    const calls: CapturedCall[] = [];
    const logs: CapturedLog[] = [];
    const fetcher = buildQueueFetcher(calls, [
      jsonResponse(200, { token: 'email-service-token' }),
      jsonResponse(200, { status: 'queued' }),
    ]);

    const result = await sendVerificationEmailWithConfigForTest(
      'student@cau.edu.cn',
      '123456',
      baseConfig,
      fetcher,
      buildLogger(logs),
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);

    const loginCall = calls.at(0);
    const sendCall = calls.at(1);
    expect(loginCall).toBeDefined();
    expect(sendCall).toBeDefined();
    if (loginCall === undefined || sendCall === undefined) {
      throw new Error('expected login and send calls');
    }

    expect(loginCall.url).toBe('http://127.0.0.1:3001/login');
    expect(loginCall.body).toEqual({ password: 'email-service-secret' });
    expect(sendCall.url).toBe('http://127.0.0.1:3001/send_verfication');
    expect(sendCall.headers['authorization']).toBe('email-service-token');
    expect(sendCall.body).toEqual({ to: 'student@cau.edu.cn', code: '123456' });
    expect(logs.some((entry) => entry.object['stage'] === 'queued')).toBe(true);
  });

  test('login failures are folded into send_failed without logging secrets', async () => {
    const calls: CapturedCall[] = [];
    const logs: CapturedLog[] = [];
    const fetcher = buildQueueFetcher(calls, [jsonResponse(401, { error: 'invalid password' })]);

    const result = await sendVerificationEmailWithConfigForTest(
      'student@cau.edu.cn',
      '123456',
      baseConfig,
      fetcher,
      buildLogger(logs),
    );

    expect(result).toEqual({ ok: false, error: 'send_failed' });
    expect(calls).toHaveLength(1);

    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).toContain('student@cau.edu.cn');
    expect(serializedLogs).toContain('login_failed');
    expect(serializedLogs).not.toContain('123456');
    expect(serializedLogs).not.toContain('email-service-token');
    expect(serializedLogs).not.toContain('email-service-secret');
  });

  test('missing login token is folded into send_failed', async () => {
    const calls: CapturedCall[] = [];
    const logs: CapturedLog[] = [];
    const fetcher = buildQueueFetcher(calls, [jsonResponse(200, { token: '' })]);

    const result = await sendVerificationEmailWithConfigForTest(
      'student@cau.edu.cn',
      '123456',
      baseConfig,
      fetcher,
      buildLogger(logs),
    );

    expect(result).toEqual({ ok: false, error: 'send_failed' });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(logs)).toContain('invalid_response');
  });

  test('send non-200 and non-queued responses are folded into send_failed', async () => {
    const nonOkResult = await runSendFailureCase(jsonResponse(500, { error: 'failed' }));
    expect(nonOkResult).toEqual({ ok: false, error: 'send_failed' });

    const nonQueuedResult = await runSendFailureCase(jsonResponse(200, { status: 'accepted' }));
    expect(nonQueuedResult).toEqual({ ok: false, error: 'send_failed' });
  });

  test('request timeout is folded into send_failed', async () => {
    const logs: CapturedLog[] = [];
    const fetcher = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });

    const result = await sendVerificationEmailWithConfigForTest(
      'student@cau.edu.cn',
      '123456',
      { ...baseConfig, service: { ...baseConfig.service, requestTimeoutMs: 1 } },
      fetcher,
      buildLogger(logs),
    );

    expect(result).toEqual({ ok: false, error: 'send_failed' });
    expect(JSON.stringify(logs)).toContain('timeout');
  });
});

async function runSendFailureCase(
  response: Response,
): Promise<{ ok: false; error: 'send_failed' }> {
  const calls: CapturedCall[] = [];
  const logs: CapturedLog[] = [];
  const fetcher = buildQueueFetcher(calls, [
    jsonResponse(200, { token: 'email-service-token' }),
    response,
  ]);

  const result = await sendVerificationEmailWithConfigForTest(
    'student@cau.edu.cn',
    '123456',
    baseConfig,
    fetcher,
    buildLogger(logs),
  );

  if (result.ok) {
    throw new Error('expected send_failed result');
  }
  return result;
}

function buildQueueFetcher(
  calls: CapturedCall[],
  responses: Response[],
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return function queueFetcher(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const bodyText = typeof init?.body === 'string' ? init.body : '{}';
    calls.push({
      url: inputToUrl(input),
      body: JSON.parse(bodyText) as unknown,
      headers: headersToRecord(init?.headers),
    });

    const response = responses.shift();
    if (response === undefined) {
      throw new Error('unexpected fetch call');
    }
    return Promise.resolve(response);
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function buildLogger(logs: CapturedLog[]): {
  info: (object: Record<string, unknown>, message: string) => void;
  warn: (object: Record<string, unknown>, message: string) => void;
  error: (object: Record<string, unknown>, message: string) => void;
} {
  return {
    info(object, message): void {
      logs.push({ level: 'info', object, message });
    },
    warn(object, message): void {
      logs.push({ level: 'warn', object, message });
    },
    error(object, message): void {
      logs.push({ level: 'error', object, message });
    },
  };
}

function headersToRecord(headers: RequestInit['headers'] | undefined): Record<string, string> {
  if (headers === undefined) {
    return {};
  }
  return Object.fromEntries(new Headers(headers).entries());
}

function inputToUrl(input: string | URL | Request): string {
  if (input instanceof Request) {
    return input.url;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input;
}
