import { Elysia, status, t } from 'elysia';

import { AUTH_JWT_CONFIG, FIRST_ADMIN } from '../config/env';
import { prisma } from '../database/db-client';
import type { AdminId } from '../utils/ids';
import { AuthJwt, authJwtPlugin, type AuthJwtAdapter, type AuthJwtPayload } from './auth-shared';
import { buildErrorResponse } from '../utils/api-response';
import { logger } from '../utils/logger';
import type { CheckInputError } from '../utils/errors';
import type { Result } from '../utils/result';
import { verifyAdminCredentials } from '../modules/admin/services/admin-account.service';

export const adminLoginBodySchema = t.Object({
  username: t.String({ minLength: 1 }),
  password: t.String({ minLength: 8 }),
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

export type AdminLoginError = CheckInputError | 'invalid_credentials' | 'internal_error';
export type AdminAuthorizationError = 'unauthorized' | 'forbidden';

export interface AdminAccount {
  adminId: AdminId;
  username: string;
}

export interface AuthenticatedAdmin {
  adminId: AdminId;
  username: string;
  jwt: string;
  token: AuthJwtPayload;
}

const bootstrapAdminAccount: AdminAccount = {
  adminId: 1 as AdminId,
  username: FIRST_ADMIN.username,
};
const revokedAdminTokens = new Map<string, number | null>();

function matchesBootstrapAdminCredentials(username: string, password: string): boolean {
  return username === FIRST_ADMIN.username && password === FIRST_ADMIN.password;
}

export async function loginAdminAndIssueToken(
  username: string,
  password: string,
  adapter: AuthJwtAdapter,
): Promise<Result<string, AdminLoginError>> {
  const credentialInputCheck = checkCredentialInput(username, password);

  if (!credentialInputCheck.ok) {
    return credentialInputCheck;
  }

  const databaseCredentialResult = await verifyAdminCredentials(username, password);

  if (databaseCredentialResult.ok) {
    return issueAdminAccessToken(adapter, {
      adminId: databaseCredentialResult.value.id,
      username: databaseCredentialResult.value.username,
    });
  }

  if (!await canUseBootstrapAdminCredentials()) {
    return { ok: false, error: 'invalid_credentials' };
  }

  if (!matchesBootstrapAdminCredentials(username, password)) {
    return { ok: false, error: 'invalid_credentials' };
  }

  return issueAdminAccessToken(adapter, bootstrapAdminAccount);
}

export function createAdminLoginPayload(jwt: string): AdminLoginData {
  return {
    jwt,
    expires_in: getAdminJwtExpiresInSeconds(),
  };
}

async function issueAdminAccessToken(
  adapter: AuthJwtAdapter,
  account: AdminAccount,
): Promise<Result<string, AdminLoginError>> {
  const authJwt = new AuthJwt(adapter);

  const token = await authJwt.issueToken({
    userId: account.adminId,
    role: 'admin',
    username: account.username,
  });

  return { ok: true, value: token };
}

export async function authorizeAdminAccess(
  authorization: string | undefined,
  adapter: AuthJwtAdapter,
): Promise<Result<AuthenticatedAdmin, AdminAuthorizationError>> {
  const authJwt = new AuthJwt(adapter);
  const tokenResult = AuthJwt.readBearerToken(authorization);

  if (!tokenResult.ok || isAdminTokenRevoked(tokenResult.value)) {
    return { ok: false, error: 'unauthorized' };
  }

  const verifyResult = await authJwt.verifyToken(tokenResult.value);

  if (!verifyResult.ok) {
    return { ok: false, error: 'unauthorized' };
  }

  if (verifyResult.value.role !== 'admin') {
    return { ok: false, error: 'forbidden' };
  }

  const subjectResult = AuthJwt.subjectAsNumber(verifyResult.value);

  if (!subjectResult.ok) {
    return { ok: false, error: 'unauthorized' };
  }

  const adminId = subjectResult.value as AdminId;

  if (await isBootstrapAdminToken(adminId, verifyResult.value.username)) {
    return {
      ok: true,
      value: {
        adminId,
        username: verifyResult.value.username,
        jwt: tokenResult.value,
        token: verifyResult.value,
      },
    };
  }

  const admin = await prisma.admin.findUnique({
    where: { id: adminId },
    select: { id: true, username: true },
  });

  if (admin?.username !== verifyResult.value.username) {
    return { ok: false, error: 'unauthorized' };
  }

  return {
    ok: true,
    value: {
      adminId: admin.id as AdminId,
      username: admin.username,
      jwt: tokenResult.value,
      token: verifyResult.value,
    },
  };
}

/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */
export const resolveAuthenticatedAdmin = async (
  { request, authJwt }: { request: Request; authJwt: AuthJwtAdapter; },
) => {
  const authorizationResult = await authorizeAdminAccess(
    request.headers.get('authorization') ?? undefined,
    authJwt,
  );

  if (authorizationResult.ok) {
    return { authenticatedAdmin: authorizationResult.value };
  }

  logger.warn({ error: authorizationResult.error }, 'Admin authorization failed');

  if (authorizationResult.error === 'forbidden') {
    return status(403, buildErrorResponse('forbidden'));
  }

  return status(401, buildErrorResponse('unauthorized'));
};
/* eslint-enable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */

/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */
export function createAdminAuthPlugin() {
  return new Elysia()
    .use(authJwtPlugin)
    .resolve({ as: 'scoped' }, resolveAuthenticatedAdmin);
}
/* eslint-enable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types */

export function logoutAdmin(
  authorizedAdmin: AuthenticatedAdmin,
): AuthenticatedAdmin {
  revokeAdminToken(authorizedAdmin.jwt, authorizedAdmin.token.exp);
  return authorizedAdmin;
}

export function getAdminJwtExpiresInSeconds(): number {
  return parseDurationToSeconds(AUTH_JWT_CONFIG.expiresIn);
}

/**
 * Validates the credential format for the admin login request.
 * @param username
 * @param password
 * let result = checkCredentialInput(username, password);
 * if (!result.ok) {
 *   // Handle input error (result.error will contain the specific error)
 * } else {
 *   // Input is valid, proceed with authentication
 * }
 */

function checkCredentialInput(username: string, password: string): Result<true, CheckInputError> {
  if (!/^[a-zA-Z0-9_]+$/u.test(username)) {
    return { ok: false, error: 'invalid_username' };
  }

  if (!/^[a-zA-Z0-9@#$]+$/u.test(password)) {
    return { ok: false, error: 'invalid_password' };
  }

  return { ok: true, value: true };
}

async function canUseBootstrapAdminCredentials(): Promise<boolean> {
  return await prisma.admin.count() === 0;
}

async function isBootstrapAdminToken(adminId: AdminId, username: string): Promise<boolean> {
  return adminId === bootstrapAdminAccount.adminId
    && username === bootstrapAdminAccount.username
    && await canUseBootstrapAdminCredentials();
}

function revokeAdminToken(token: string, expiresAt: number | undefined): void {
  cleanupRevokedAdminTokens();
  revokedAdminTokens.set(token, expiresAt ?? null);
}

function isAdminTokenRevoked(token: string): boolean {
  cleanupRevokedAdminTokens();
  return revokedAdminTokens.has(token);
}

function cleanupRevokedAdminTokens(): void {
  const now = getCurrentUnixTimestamp();

  for (const [token, expiresAt] of revokedAdminTokens.entries()) {
    if (expiresAt !== null && expiresAt <= now) {
      revokedAdminTokens.delete(token);
    }
  }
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
