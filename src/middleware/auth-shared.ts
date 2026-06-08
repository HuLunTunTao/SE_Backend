import { jwt } from '@elysiajs/jwt';
import argon2 from 'argon2';
import { t } from 'elysia';

import { AUTH_JWT_CONFIG } from '../config/env';
import type { UserRole } from '../utils/ids';
import type { Result } from '../utils/result';
import type { AuthJwtError } from '../utils/errors';

export async function hashPassword(password: string): Promise<string> {
  return await argon2.hash(password);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return await argon2.verify(hash, password);
}

export const authJwtPluginName = 'authJwt' as const;

export const authJwtPayloadSchema = t.Object({
  sub: t.String({ minLength: 1 }),
  role: t.Union([t.Literal('admin'), t.Literal('user'), t.Literal('guest')]),
  username: t.String({ minLength: 1 }),
  auth_method: t.Optional(t.String({ minLength: 1 })),
  iss: t.Optional(t.String({ minLength: 1 })),
  aud: t.Optional(t.Union([t.String({ minLength: 1 }), t.Array(t.String({ minLength: 1 }))])),
  nbf: t.Optional(t.Number()),
  exp: t.Optional(t.Number()),
  iat: t.Optional(t.Number()),
});

export type AuthJwtPayload = typeof authJwtPayloadSchema.static;

export interface AuthJwtIdentity {
  userId: number | string;
  role: UserRole;
  username: string;
  authMethod?: string;
}

export interface AuthJwtIssueOptions {
  expiresIn?: string | number;
  issuer?: string;
  audience?: string | string[];
  notBefore?: string | number;
}

export interface AuthJwtAdapter {
  sign(payload: {
    sub: string;
    role: UserRole;
    username: string;
    auth_method?: string;
    iss?: string;
    aud?: string | string[];
    nbf?: string | number;
    exp?: string | number;
    iat?: boolean;
  }): Promise<string>;
  verify(token?: string): Promise<AuthJwtPayload | false>;
}

export class AuthJwt {
  static readonly pluginName = authJwtPluginName;
  static readonly payloadSchema = authJwtPayloadSchema;

  constructor(private readonly adapter: AuthJwtAdapter) {}

  async issueToken(identity: AuthJwtIdentity, options: AuthJwtIssueOptions = {}): Promise<string> {
    const signPayload: Parameters<AuthJwtAdapter['sign']>[0] = {
      ...AuthJwt.toPayload(identity),
      iss: options.issuer ?? AUTH_JWT_CONFIG.issuer,
      aud: options.audience ?? AUTH_JWT_CONFIG.audience,
      exp: options.expiresIn ?? AUTH_JWT_CONFIG.expiresIn,
      iat: true,
    };

    if (options.notBefore !== undefined) {
      signPayload.nbf = options.notBefore;
    }

    return await this.adapter.sign(signPayload);
  }

  async verifyToken(token: string | undefined): Promise<Result<AuthJwtPayload, AuthJwtError>> {
    if (token === undefined || token.length === 0) {
      return { ok: false, error: 'missing_token' };
    }

    const payload = await this.adapter.verify(token);

    if (!payload) {
      return { ok: false, error: 'invalid_token' };
    }

    return { ok: true, value: payload };
  }

  async verifyAuthorizationHeader(
    authorization: string | undefined,
  ): Promise<Result<AuthJwtPayload, AuthJwtError>> {
    const tokenResult = AuthJwt.readBearerToken(authorization);

    if (!tokenResult.ok) {
      return tokenResult;
    }

    return await this.verifyToken(tokenResult.value);
  }

  static toPayload(
    identity: AuthJwtIdentity,
  ): Pick<AuthJwtPayload, 'sub' | 'role' | 'username'> & { auth_method?: string } {
    return {
      sub: String(identity.userId),
      role: identity.role,
      username: identity.username,
      ...(identity.authMethod === undefined ? {} : { auth_method: identity.authMethod }),
    };
  }

  static readBearerToken(authorization: string | undefined): Result<string, AuthJwtError> {
    if (authorization === undefined || authorization.trim().length === 0) {
      return { ok: false, error: 'missing_token' };
    }

    const segments = authorization.trim().split(/\s+/u);
    const [scheme, token] = segments;

    if (!/^Bearer$/iu.test(scheme ?? '') || token === undefined || segments.length !== 2) {
      return { ok: false, error: 'invalid_authorization_header' };
    }

    return { ok: true, value: token };
  }

  static subjectAsNumber(payload: Pick<AuthJwtPayload, 'sub'>): Result<number, AuthJwtError> {
    const parsedSubject = Number(payload.sub);

    if (!Number.isSafeInteger(parsedSubject) || parsedSubject <= 0) {
      return { ok: false, error: 'invalid_subject' };
    }

    return { ok: true, value: parsedSubject };
  }
}

export const authJwtPlugin = jwt({
  name: authJwtPluginName,
  secret: AUTH_JWT_CONFIG.secret,
  schema: authJwtPayloadSchema,
  iss: AUTH_JWT_CONFIG.issuer,
  aud: AUTH_JWT_CONFIG.audience,
  exp: AUTH_JWT_CONFIG.expiresIn,
  iat: true,
});
