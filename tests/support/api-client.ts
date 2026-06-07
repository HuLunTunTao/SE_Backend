// 测试公共：构造 in-process Elysia app + 通用 call helper + DB 重置工具。
//
// scripts/e2e-*.ts 与 tests/*.test.ts 通过这里复用同一份 HTTP 客户端，
// 避免每个文件重复 ApiBody / CallResult / call() 定义而漂移。

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Elysia } from 'elysia';
import { parse } from 'yaml';

export interface ApiBody<TData> {
  code: number;
  message: string;
  data: TData;
  request_id: string;
}

export interface CallResult<TData> {
  status: number;
  body: ApiBody<TData>;
  headers: Headers;
}

export type CallFn = <TData = unknown>(
  method: 'GET' | 'POST',
  path: string,
  options?: { token?: string; body?: unknown; requestId?: string },
) => Promise<CallResult<TData>>;

const baseUrl = 'http://localhost/api/v1';

/**
 * 在进程内构造与生产同构的 Elysia app（含 request_id 钩子），
 * 但不挂 openapi 插件、也不 .listen()。返回类型由 Elysia 推导，过于冗长，故关闭显式返回类型规则。
 */
/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */
export async function buildTestApp() {
  const { requestIdPlugin } = await import('../../src/middleware/request-id');
  const adminApp = (await import('../../src/modules/admin/admin-index')).default;
  const userApp = (await import('../../src/modules/user/user-index')).default;
  const imageApp = (await import('../../src/modules/image/image-index')).default;
  return new Elysia({ prefix: '/api/v1' })
    .use(requestIdPlugin)
    .use(adminApp)
    .use(userApp)
    .use(imageApp);
}
/* eslint-enable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */

export type TestApp = Awaited<ReturnType<typeof buildTestApp>>;

export function makeCall(app: TestApp): CallFn {
  return async function call<TData = unknown>(
    method: 'GET' | 'POST',
    path: string,
    options: { token?: string; body?: unknown; requestId?: string } = {},
  ): Promise<CallResult<TData>> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (options.token !== undefined) {
      headers.set('Authorization', `Bearer ${options.token}`);
    }
    if (options.requestId !== undefined) {
      headers.set('X-Request-Id', options.requestId);
    }
    const init: RequestInit = { method, headers };
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
    }
    const response = await app.handle(new Request(baseUrl + path, init));
    const text = await response.text();
    let body: ApiBody<TData>;
    try {
      body = JSON.parse(text) as ApiBody<TData>;
    } catch {
      throw new Error(
        `Non-JSON response from ${method} ${path} (status ${String(response.status)}): ${text}`,
      );
    }
    return { status: response.status, body, headers: response.headers };
  };
}

export interface DatabaseResetSafetyInput {
  appEnv: string | undefined;
  allowReset: string | undefined;
  databaseUrl: string;
}

interface TestConfigFile {
  database?: {
    url?: unknown;
  };
}

/**
 * 同步重置测试数据库 —— scripts/test 文件加载时调用一次。
 * 这是 destructive 操作，必须显式确认且只能指向命名清晰的 test 数据库。
 */
export function resetDatabaseSync(): void {
  const appEnv = process.env['APP_ENV'];
  const databaseUrl = readTestDatabaseUrl();
  assertDatabaseResetIsSafe({
    appEnv,
    allowReset: process.env['ALLOW_TEST_DB_RESET'],
    databaseUrl,
  });

  const reset = Bun.spawnSync({
    cmd: ['bun', '--bun', 'run', 'prisma', 'migrate', 'reset', '--force'],
    stdio: ['inherit', 'inherit', 'inherit'],
    env: {
      ...process.env,
      APP_ENV: appEnv,
    },
  });
  if (reset.exitCode !== 0) {
    throw new Error(`Database reset failed (exit ${String(reset.exitCode)})`);
  }
}

export function assertDatabaseResetIsSafe(input: DatabaseResetSafetyInput): void {
  const databaseName = parseDatabaseName(input.databaseUrl);
  const failures: string[] = [];

  if (input.appEnv !== 'test') {
    failures.push(`APP_ENV must be "test" (current: ${input.appEnv ?? '<unset>'})`);
  }
  if (input.allowReset !== 'true') {
    failures.push('ALLOW_TEST_DB_RESET must be "true"');
  }
  if (!isAllowedTestDatabaseName(databaseName)) {
    failures.push(
      `database name must be swe_test, end with _test, or start with test_ (current: ${databaseName})`,
    );
  }

  if (failures.length > 0) {
    throw new Error(`Refusing to reset database. ${failures.join('; ')}.`);
  }
}

export function parseDatabaseName(databaseUrl: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(databaseUrl);
  } catch {
    throw new Error('Refusing to reset database. database.url is not a valid URL.');
  }

  const databaseName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/u, ''));
  if (databaseName.length === 0) {
    throw new Error('Refusing to reset database. database name is empty.');
  }
  return databaseName;
}

function isAllowedTestDatabaseName(databaseName: string): boolean {
  return (
    databaseName === 'swe_test' ||
    databaseName.endsWith('_test') ||
    databaseName.startsWith('test_')
  );
}

function readTestDatabaseUrl(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const configPath = resolve(currentDir, '../../config/config.test.yaml');
  const parsedConfig = parse(readFileSync(configPath, 'utf8')) as TestConfigFile;
  const databaseUrl = parsedConfig.database?.url;
  if (typeof databaseUrl !== 'string' || databaseUrl.trim().length === 0) {
    throw new Error('Refusing to reset database. config/config.test.yaml database.url is missing.');
  }
  return databaseUrl;
}
