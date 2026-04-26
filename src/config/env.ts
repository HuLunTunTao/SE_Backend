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

export const WECHAT_MINI_PROGRAM_CONFIG = {
  appId: process.env['WECHAT_APP_ID'] ?? '',
  secret: process.env['WECHAT_APP_SECRET'] ?? '',
  code2SessionUrl: process.env['WECHAT_CODE2SESSION_URL'] ?? WECHAT_CODE2SESSION_URL,
} as const;
