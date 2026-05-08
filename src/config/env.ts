// This admin will be valid only in first login, and will be used to create the first admin account. After that, this admin account will be deleted, and the first admin account will be used to create other admin accounts.
// ONLY FOR FIRST LOGIN.
const ADMIN_USERNAME = 'admin';
const ADMIN_ACCOUNT_PASSWORD = 'password123';
const AUTH_JWT_SECRET = 'replace-this-secret-before-production';
const AUTH_JWT_EXPIRES_IN = '2h';
const AUTH_JWT_ISSUER = 'swe-admin-api';
const AUTH_JWT_AUDIENCE = 'swe-admin-client';
const WECHAT_CODE2SESSION_URL = 'https://api.weixin.qq.com/sns/jscode2session';

export const FIRST_ADMIN = {
  username: ADMIN_USERNAME,
  password: ADMIN_ACCOUNT_PASSWORD,
};

export const AUTH_JWT_CONFIG = {
  secret: AUTH_JWT_SECRET,
  expiresIn: AUTH_JWT_EXPIRES_IN,
  issuer: AUTH_JWT_ISSUER,
  audience: AUTH_JWT_AUDIENCE,
} as const;

export const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgresql://user:password@localhost:5432/mydatabase';

function parseBooleanEnv(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const WECHAT_MINI_PROGRAM_CONFIG = {
  appId: process.env['WECHAT_APP_ID'] ?? '',
  secret: process.env['WECHAT_APP_SECRET'] ?? '',
  code2SessionUrl: process.env['WECHAT_CODE2SESSION_URL'] ?? WECHAT_CODE2SESSION_URL,
  // 开启后跳过真实微信调用，把 code 直接当 openId 使用 —— 仅用于本地调试/e2e 脚本。
  mockEnabled: parseBooleanEnv(process.env['WECHAT_MOCK_ENABLED']),
} as const;

export const EMAIL_SENDER_CONFIG = {
  // 开启后跳过真实邮件投递，验证码只写日志 —— 仅用于本地调试/e2e 脚本。
  mockEnabled: parseBooleanEnv(process.env['EMAIL_MOCK_ENABLED']),
} as const;

export const IMAGE_STORAGE_CONFIG = {
  // 单图最大字节数。BYTEA 字段对 PG 没有硬限，但走 Bun 进程内存读写，必须有上限。
  maxBytes: parseIntEnv(process.env['IMAGE_MAX_BYTES'], 2 * 1024 * 1024),
  // mime 白名单。前端传上来的 file.type 必须命中其一，否则 400。
  allowedMimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const,
  // GET /image/:id 的 Cache-Control 时长。同一 id 内容不可变（哈希式 URL 模式），可放心长缓存。
  cacheMaxAgeSeconds: 60 * 60 * 24 * 365,
} as const;
