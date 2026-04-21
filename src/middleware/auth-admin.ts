import { t } from 'elysia';

import { AUTH_JWT_CONFIG, FIRST_ADMIN } from '../config/env';
import { AuthJwt, type AuthJwtAdapter, type AuthJwtPayload } from './auth-shared';
import type { CheckInputError } from '../utils/errors';
import type { Result } from '../utils/result';

export const adminLoginBodySchema = t.Object({
  username: t.String({ minLength: 1 }),
  password: t.String({ minLength: 1 }),
});

export const adminLoginDataSchema = t.Object({
  jwt: t.String({ minLength: 1 }),
  expires_in: t.Integer({ minimum: 1 }),
});

export const adminProfileDataSchema = t.Object({
  admin_id: t.Integer({ minimum: 1 }),
  username: t.String({ minLength: 1 }),
  created_at: t.Integer({ minimum: 0 }),
  last_login_at: t.Union([t.Integer({ minimum: 0 }), t.Null()]),
});

export type AdminLoginBody = typeof adminLoginBodySchema.static;
export type AdminLoginData = typeof adminLoginDataSchema.static;
export type AdminProfileData = typeof adminProfileDataSchema.static;

export type AdminLoginError = CheckInputError | 'invalid_credentials';
export type AdminAuthorizationError = 'unauthorized' | 'forbidden';

export interface AdminAccount {
  adminId: number;
  username: string;
  password: string;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface AuthenticatedAdmin {
  adminId: number;
  username: string;
  token: AuthJwtPayload;
}

const firstAdminAccount: AdminAccount = {
  adminId: 1,
  username: FIRST_ADMIN.username,
  password: FIRST_ADMIN.password,
  createdAt: getCurrentUnixTimestamp(),
  lastLoginAt: null,
};

export function authenticateAdminLogin(
  username: string,
  password: string,
): Result<AdminAccount, AdminLoginError> {
  const inputCheck = checkFrontEndInput(username, password);

  if (!inputCheck.ok) {
    return inputCheck;
  }

  if (username !== firstAdminAccount.username || password !== firstAdminAccount.password) {
    return { ok: false, error: 'invalid_credentials' };
  }

  firstAdminAccount.lastLoginAt = getCurrentUnixTimestamp();

  return { ok: true, value: firstAdminAccount };
}

export async function issueAdminJwt(adapter: AuthJwtAdapter, account: AdminAccount): Promise<string> {
  const authJwt = new AuthJwt(adapter);

  return await authJwt.issueToken({
    userId: account.adminId,
    role: 'admin',
    username: account.username,
  });
}

export async function authorizeAdminAccess(
  authorization: string | undefined,
  adapter: AuthJwtAdapter,
): Promise<Result<AuthenticatedAdmin, AdminAuthorizationError>> {
  const authJwt = new AuthJwt(adapter);
  const verifyResult = await authJwt.verifyAuthorizationHeader(authorization);

  if (!verifyResult.ok) {
    return { ok: false, error: 'unauthorized' };
  }

  if (verifyResult.value.role !== 'admin') {
    return { ok: false, error: 'forbidden' };
  }

  const subjectResult = AuthJwt.subjectAsNumber(verifyResult.value);

  if (!subjectResult.ok || subjectResult.value !== firstAdminAccount.adminId) {
    return { ok: false, error: 'unauthorized' };
  }

  if (verifyResult.value.username !== firstAdminAccount.username) {
    return { ok: false, error: 'unauthorized' };
  }

  return {
    ok: true,
    value: {
      adminId: firstAdminAccount.adminId,
      username: firstAdminAccount.username,
      token: verifyResult.value,
    },
  };
}

export function getAdminProfile(): AdminProfileData {
  return {
    admin_id: firstAdminAccount.adminId,
    username: firstAdminAccount.username,
    created_at: firstAdminAccount.createdAt,
    last_login_at: firstAdminAccount.lastLoginAt,
  };
}

export function getAdminJwtExpiresInSeconds(): number {
  return parseDurationToSeconds(AUTH_JWT_CONFIG.expiresIn);
}

/**
 * Checks the frontend input for the admin login.
 * @param username 
 * @param password 
 * let result = checkFrontInput(username, password);
 * if (!result.ok) {
 *   // Handle input error (result.error will contain the specific error)
 * } else {
 *   // Input is valid, proceed with authentication
 * }
 */

function checkFrontEndInput(
  username: string,
  password: string,
): Result<true, CheckInputError> {
  if (!/^[a-zA-Z0-9_]+$/u.test(username)) {
    return { ok: false, error: 'invalid_username' };
  }

  if (!/^[a-zA-Z0-9@#$]+$/u.test(password)) {
    return { ok: false, error: 'invalid_password' };
  }

  return { ok: true, value: true };
}

function parseDurationToSeconds(value: string | number): number {
  if (typeof value === 'number') {
    return value;
  }

  const normalizedValue = value.trim();
  const directValue = Number(normalizedValue);

  if (Number.isFinite(directValue) && directValue > 0) {
    return directValue;
  }

  const durationMatch = /^(?<amount>\d+)(?<unit>[smhd])$/iu.exec(normalizedValue);

  if (!durationMatch?.groups) {
    throw new Error(`Unsupported JWT expiration format: ${value}`);
  }

  const amount = Number(durationMatch.groups['amount']);
  const unit = durationMatch.groups['unit']?.toLowerCase();

  if (unit === undefined) {
    throw new Error(`Unsupported JWT expiration unit: ${value}`);
  }

  switch (unit) {
    case 's':
      return amount;
    case 'm':
      return amount * 60;
    case 'h':
      return amount * 60 * 60;
    case 'd':
      return amount * 60 * 60 * 24;
    default:
      throw new Error(`Unsupported JWT expiration unit: ${unit}`);
  }
}

function getCurrentUnixTimestamp(): number {
  return Math.floor(Date.now() / 1000);
}
