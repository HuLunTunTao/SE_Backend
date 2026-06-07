// 邮件投递抽象。mock 模式仅写后端日志；非 mock 模式调用 Go 邮件微服务。
//
// 安全边界：日志按需求记录完整邮箱和发送状态，但禁止记录验证码、邮件服务 token/secret。

import { EMAIL_SENDER_CONFIG } from '../config/env';
import { logger } from './logger';
import type { Result } from './result';

export type SendEmailError = 'send_failed';

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface EmailServiceConfig {
  baseUrl: string;
  sharedSecret: string;
  loginPath: string;
  sendVerificationPath: string;
  requestTimeoutMs: number;
}

interface EmailSenderConfig {
  mockEnabled: boolean;
  service: EmailServiceConfig;
}

interface EmailSenderLogger {
  info: (object: Record<string, unknown>, message: string) => void;
  warn: (object: Record<string, unknown>, message: string) => void;
  error: (object: Record<string, unknown>, message: string) => void;
}

interface LoginResponseBody {
  token: string;
}

interface SendResponseBody {
  status: string;
}

type EmailSendStage =
  | 'mock_logged'
  | 'login_started'
  | 'login_failed'
  | 'token_received'
  | 'send_started'
  | 'queued'
  | 'send_failed';

export async function sendVerificationEmail(
  email: string,
  code: string,
): Promise<Result<void, SendEmailError>> {
  return sendVerificationEmailWithConfig(email, code, EMAIL_SENDER_CONFIG, fetch, logger);
}

export async function sendVerificationEmailWithConfig(
  email: string,
  code: string,
  config: EmailSenderConfig,
  fetcher: Fetcher,
  log: EmailSenderLogger,
): Promise<Result<void, SendEmailError>> {
  const startedAtMs = Date.now();

  if (config.mockEnabled) {
    log.warn(
      {
        email,
        stage: 'mock_logged' satisfies EmailSendStage,
        result: 'mocked',
        duration_ms: elapsedMs(startedAtMs),
      },
      'Email mock mode active; verification code was not sent',
    );
    return { ok: true, value: undefined };
  }

  const loginUrl = buildServiceUrl(config.service.baseUrl, config.service.loginPath);
  log.info(
    { email, stage: 'login_started' satisfies EmailSendStage, result: 'started' },
    'Email service login started',
  );

  const loginResult = await postJson<LoginResponseBody>(
    fetcher,
    loginUrl,
    { password: config.service.sharedSecret },
    {},
    config.service.requestTimeoutMs,
  );

  if (!loginResult.ok) {
    log.error(
      {
        email,
        stage: 'login_failed' satisfies EmailSendStage,
        result: 'failed',
        error_category: loginResult.error.category,
        http_status: loginResult.error.httpStatus,
        duration_ms: elapsedMs(startedAtMs),
      },
      'Email service login failed',
    );
    return { ok: false, error: 'send_failed' };
  }

  if (!isLoginResponseBody(loginResult.value.body)) {
    log.error(
      {
        email,
        stage: 'login_failed' satisfies EmailSendStage,
        result: 'failed',
        error_category: 'invalid_response',
        http_status: loginResult.value.httpStatus,
        duration_ms: elapsedMs(startedAtMs),
      },
      'Email service login response is invalid',
    );
    return { ok: false, error: 'send_failed' };
  }

  log.info(
    {
      email,
      stage: 'token_received' satisfies EmailSendStage,
      result: 'ok',
      http_status: loginResult.value.httpStatus,
      duration_ms: elapsedMs(startedAtMs),
    },
    'Email service token received',
  );

  const sendUrl = buildServiceUrl(config.service.baseUrl, config.service.sendVerificationPath);
  log.info(
    { email, stage: 'send_started' satisfies EmailSendStage, result: 'started' },
    'Email verification delivery started',
  );

  const sendResult = await postJson<SendResponseBody>(
    fetcher,
    sendUrl,
    { to: email, code },
    { Authorization: loginResult.value.body.token },
    config.service.requestTimeoutMs,
  );

  if (!sendResult.ok) {
    log.error(
      {
        email,
        stage: 'send_failed' satisfies EmailSendStage,
        result: 'failed',
        error_category: sendResult.error.category,
        http_status: sendResult.error.httpStatus,
        duration_ms: elapsedMs(startedAtMs),
      },
      'Email verification delivery failed',
    );
    return { ok: false, error: 'send_failed' };
  }

  if (!isSendResponseBody(sendResult.value.body)) {
    log.error(
      {
        email,
        stage: 'send_failed' satisfies EmailSendStage,
        result: 'failed',
        error_category: 'invalid_response',
        http_status: sendResult.value.httpStatus,
        duration_ms: elapsedMs(startedAtMs),
      },
      'Email verification delivery response is invalid',
    );
    return { ok: false, error: 'send_failed' };
  }

  log.info(
    {
      email,
      stage: 'queued' satisfies EmailSendStage,
      result: 'ok',
      http_status: sendResult.value.httpStatus,
      duration_ms: elapsedMs(startedAtMs),
    },
    'Email verification delivery queued',
  );
  return { ok: true, value: undefined };
}

interface HttpSuccess<TBody> {
  httpStatus: number;
  body: TBody;
}

interface HttpFailure {
  category: 'http_error' | 'invalid_json' | 'network_error' | 'timeout';
  httpStatus?: number;
}

async function postJson<TBody>(
  fetcher: Fetcher,
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Result<HttpSuccess<TBody>, HttpFailure>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, error: { category: 'http_error', httpStatus: response.status } };
    }

    try {
      return {
        ok: true,
        value: { httpStatus: response.status, body: (await response.json()) as TBody },
      };
    } catch {
      return { ok: false, error: { category: 'invalid_json', httpStatus: response.status } };
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, error: { category: 'timeout' } };
    }
    return { ok: false, error: { category: 'network_error' } };
  } finally {
    clearTimeout(timeout);
  }
}

function isLoginResponseBody(value: unknown): value is LoginResponseBody {
  return isRecord(value) && typeof value['token'] === 'string' && value['token'].length > 0;
}

function isSendResponseBody(value: unknown): value is SendResponseBody {
  return isRecord(value) && value['status'] === 'queued';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildServiceUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, '')}${path}`;
}

function elapsedMs(startedAtMs: number): number {
  return Date.now() - startedAtMs;
}

/* eslint-disable @typescript-eslint/naming-convention -- test seam */
export const __sendVerificationEmailWithConfig = sendVerificationEmailWithConfig;
/* eslint-enable @typescript-eslint/naming-convention */
