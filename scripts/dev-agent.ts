/**
 * 开发测试访问模拟 Agent。
 *
 * 以指定 userId 调用 dev-login 获取 JWT，然后用该 JWT 访问目标 API。
 *
 * 用法：
 *   bun run scripts/dev-agent.ts --userId=1 --path=/api/v1/user/wallet
 *   bun run scripts/dev-agent.ts --userId=2 --path=/api/v1/user/profile --method=GET
 *
 * 限制：
 *   - 仅在 APP_ENV !== 'production' 时可用
 *   - 不与真实微信身份链路耦合
 *   - JWT 仅在内存中使用，不写入文件
 */

import { APP_ENV, DEV_AUTH_CONFIG } from '../src/config/env';
import { logger } from '../src/utils/logger';

interface AgentArgs {
  userId: number;
  path: string;
  method: string;
  baseUrl: string;
  silent: boolean;
}

function parseArgs(): AgentArgs {
  const rawArgs = process.argv.slice(2);
  const parsed: Record<string, string> = {};
  for (const arg of rawArgs) {
    const match = /^--(?<key>[a-zA-Z]+)=(?<value>.+)$/u.exec(arg);
    if (match?.groups) {
      parsed[match.groups['key'] ?? ''] = match.groups['value'] ?? '';
    }
  }

  const userId = Number(parsed['userId']);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error('Missing or invalid --userId (must be a positive integer).');
  }

  const path = parsed['path'];
  if (path === undefined || path.trim().length === 0 || !path.startsWith('/')) {
    throw new Error('Missing or invalid --path (must start with "/").');
  }

  return {
    userId,
    path: path.trim(),
    method: parsed['method']?.toUpperCase() === 'GET' ? 'GET' : 'POST',
    baseUrl: parsed['baseUrl'] ?? 'http://127.0.0.1:3000/api/v1',
    silent: parsed['silent'] === 'true',
  };
}

async function run(): Promise<void> {
  if (APP_ENV === 'production') {
    throw new Error('dev-agent is not allowed in production environment.');
  }
  if (!DEV_AUTH_CONFIG.enabled) {
    throw new Error('devAuth.enabled is false — dev-agent requires devAuth to be enabled.');
  }

  const args = parseArgs();

  // 1. 调用 dev-login 获取 JWT
  const loginUrl = `${args.baseUrl}/user/dev-login`;
  const loginResponse = await fetch(loginUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: args.userId }),
  });

  if (!loginResponse.ok) {
    const errorBody = await loginResponse.text();
    throw new Error(`Dev-login failed (${loginResponse.status}): ${errorBody}`);
  }

  let loginPayload: { data?: { jwt?: string } };
  try {
    loginPayload = (await loginResponse.json()) as { data?: { jwt?: string } };
  } catch {
    const text = await loginResponse.text();
    throw new Error(
      `Dev-login returned non-JSON response (${loginResponse.status}): ${text.slice(0, 200)}`,
    );
  }
  const jwt = loginPayload.data?.jwt;
  if (jwt === undefined || jwt.length === 0) {
    throw new Error(`Dev-login response missing jwt: ${JSON.stringify(loginPayload)}`);
  }

  if (!args.silent) {
    logger.info({ userId: args.userId }, 'Dev-agent obtained JWT via dev-login');
  }

  // 2. 用 JWT 调用目标 API
  const targetUrl = `${args.baseUrl}${args.path}`;
  const response = await fetch(targetUrl, {
    method: args.method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${jwt}`,
    },
  });

  const body = await response.text();

  if (!args.silent) {
    logger.info(
      {
        userId: args.userId,
        method: args.method,
        path: args.path,
        status: response.status,
      },
      'Dev-agent API call completed',
    );
  }

  // 输出结果
  try {
    const parsed = JSON.parse(body) as unknown;
    process.stdout.write(`${JSON.stringify(parsed, null, 2)}\n`);
  } catch {
    process.stdout.write(`${body}\n`);
  }
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.error({ err }, message);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
