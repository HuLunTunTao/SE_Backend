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
