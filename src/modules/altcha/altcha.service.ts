import { createHash, randomBytes, randomInt } from 'node:crypto';

import { createChallenge, verifySolution, type Payload } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';

import { ALTCHA_CONFIG } from '../../config/env';
import type { AuthenticatedUser } from '../../middleware/auth-user';
import type { UserId } from '../../utils/ids';
import type { Result } from '../../utils/result';
import { nowUnixSeconds } from '../../utils/time';

export type AltchaPurpose = 'interactive_test' | 'email_verification' | 'image_search';
export type AltchaError =
  | 'altcha_disabled'
  | 'altcha_expired'
  | 'altcha_invalid'
  | 'altcha_rate_limited'
  | 'altcha_replayed'
  | 'forbidden'
  | 'internal_error';

interface AltchaSession {
  sessionId: string;
  userId: UserId;
  purpose: AltchaPurpose;
  ticketHash: string;
  challengeNonce: string | null;
  expiresAt: number;
}

interface AltchaProof {
  userId: UserId;
  purpose: AltchaPurpose;
  expiresAt: number;
}

export interface AltchaSessionData {
  session_id: string;
  webview_url: string;
  expires_in: number;
}

export interface AltchaVerifyData {
  verified: true;
  purpose: AltchaPurpose;
  proof_token: string;
  proof_expires_in: number;
  client_solve_time_ms: number | null;
  server_verify_time_ms: number;
}

const sessions = new Map<string, AltchaSession>();
const usedNonces = new Map<string, number>();
const pendingNonces = new Set<string>();
const proofs = new Map<string, AltchaProof>();
const sessionCreatesByUser = new Map<UserId, number[]>();

export function createAltchaSession(
  actor: AuthenticatedUser,
  purpose: AltchaPurpose,
): Result<AltchaSessionData, AltchaError> {
  if (!ALTCHA_CONFIG.enabled) return { ok: false, error: 'altcha_disabled' };

  const now = nowUnixSeconds();
  cleanup(now);
  const bucket = (sessionCreatesByUser.get(actor.userId) ?? []).filter((value) => now - value < 60);
  if (bucket.length >= ALTCHA_CONFIG.perUserMinuteLimit) {
    return { ok: false, error: 'altcha_rate_limited' };
  }

  const sessionId = createToken();
  const ticket = createToken();
  const session: AltchaSession = {
    sessionId,
    userId: actor.userId,
    purpose,
    ticketHash: hashToken(ticket),
    challengeNonce: null,
    expiresAt: now + ALTCHA_CONFIG.sessionTtlSeconds,
  };
  sessions.set(sessionId, session);
  sessionCreatesByUser.set(actor.userId, [...bucket, now]);
  enforceCapacity(sessions);
  enforceCapacity(sessionCreatesByUser);

  const fragment = new URLSearchParams({ session_id: sessionId, ticket }).toString();
  return {
    ok: true,
    value: {
      session_id: sessionId,
      webview_url: `${ALTCHA_CONFIG.webviewBaseUrl}#${fragment}`,
      expires_in: ALTCHA_CONFIG.sessionTtlSeconds,
    },
  };
}

export async function issueAltchaChallenge(
  sessionId: string,
  ticket: string,
): Promise<Result<unknown, AltchaError>> {
  if (!ALTCHA_CONFIG.enabled) return { ok: false, error: 'altcha_disabled' };

  const now = nowUnixSeconds();
  cleanup(now);
  const session = sessions.get(sessionId);
  if (session === undefined || session.expiresAt <= now) {
    return { ok: false, error: 'altcha_expired' };
  }
  if (session.ticketHash.length === 0 || session.ticketHash !== hashToken(ticket)) {
    return { ok: false, error: 'altcha_invalid' };
  }
  session.ticketHash = '';

  const challenge = await createChallenge({
    algorithm: 'PBKDF2/SHA-256',
    cost: ALTCHA_CONFIG.cost,
    counter: randomInt(ALTCHA_CONFIG.counterMin, ALTCHA_CONFIG.counterMax + 1),
    deriveKey,
    expiresAt: session.expiresAt,
    hmacSignatureSecret: ALTCHA_CONFIG.hmacSignatureSecret,
    hmacKeySignatureSecret: ALTCHA_CONFIG.hmacKeySignatureSecret,
    data: {
      session_id: session.sessionId,
      purpose: session.purpose,
      user_id: session.userId,
    },
  });

  session.challengeNonce = challenge.parameters.nonce;
  return { ok: true, value: challenge };
}

export async function verifyAltchaPayload(
  actor: AuthenticatedUser,
  sessionId: string,
  encodedPayload: string,
): Promise<Result<AltchaVerifyData, AltchaError>> {
  if (!ALTCHA_CONFIG.enabled) return { ok: false, error: 'altcha_disabled' };

  const now = nowUnixSeconds();
  cleanup(now);
  const payload = parsePayload(encodedPayload);
  if (payload === null) return { ok: false, error: 'altcha_invalid' };
  const nonce = payload.challenge.parameters.nonce;
  const session = sessions.get(sessionId);
  if (session === undefined || session.expiresAt <= now) {
    if (usedNonces.has(nonce) || pendingNonces.has(nonce)) {
      return { ok: false, error: 'altcha_replayed' };
    }
    return { ok: false, error: 'altcha_expired' };
  }
  if (session.userId !== actor.userId) return { ok: false, error: 'forbidden' };

  const data = payload.challenge.parameters.data;
  if (
    session.challengeNonce !== nonce ||
    data?.['session_id'] !== session.sessionId ||
    data?.['purpose'] !== session.purpose ||
    data?.['user_id'] !== session.userId
  ) {
    return { ok: false, error: 'altcha_invalid' };
  }
  if (usedNonces.has(nonce) || pendingNonces.has(nonce)) {
    return { ok: false, error: 'altcha_replayed' };
  }

  pendingNonces.add(nonce);
  const verification = await verifySolution({
    challenge: payload.challenge,
    solution: payload.solution,
    deriveKey,
    hmacSignatureSecret: ALTCHA_CONFIG.hmacSignatureSecret,
    hmacKeySignatureSecret: ALTCHA_CONFIG.hmacKeySignatureSecret,
  }).finally(() => pendingNonces.delete(nonce));
  if (verification.expired) return { ok: false, error: 'altcha_expired' };
  if (!verification.verified) return { ok: false, error: 'altcha_invalid' };

  usedNonces.set(nonce, session.expiresAt);
  sessions.delete(sessionId);
  const proofToken = createToken();
  proofs.set(hashToken(proofToken), {
    userId: actor.userId,
    purpose: session.purpose,
    expiresAt: now + ALTCHA_CONFIG.proofTtlSeconds,
  });
  enforceCapacity(usedNonces);
  enforceCapacity(proofs);

  return {
    ok: true,
    value: {
      verified: true,
      purpose: session.purpose,
      proof_token: proofToken,
      proof_expires_in: ALTCHA_CONFIG.proofTtlSeconds,
      client_solve_time_ms: payload.solution.time ?? null,
      server_verify_time_ms: verification.time,
    },
  };
}

export function consumeAltchaProof(
  actor: AuthenticatedUser,
  purpose: AltchaPurpose,
  proofToken: string,
): Result<true, AltchaError> {
  const now = nowUnixSeconds();
  cleanup(now);
  const proofHash = hashToken(proofToken);
  const proof = proofs.get(proofHash);
  if (proof === undefined) return { ok: false, error: 'altcha_invalid' };
  if (proof.expiresAt <= now) return { ok: false, error: 'altcha_expired' };
  if (proof.userId !== actor.userId || proof.purpose !== purpose) {
    return { ok: false, error: 'forbidden' };
  }
  proofs.delete(proofHash);
  return { ok: true, value: true };
}

function parsePayload(encodedPayload: string): Payload | null {
  try {
    const decoded = Buffer.from(encodedPayload, 'base64');
    if (decoded.toString('base64') !== encodedPayload) return null;
    const parsed = JSON.parse(decoded.toString('utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Partial<Payload>;
    if (
      typeof candidate.challenge !== 'object' ||
      candidate.challenge === null ||
      typeof candidate.solution !== 'object' ||
      candidate.solution === null
    ) {
      return null;
    }
    return candidate as Payload;
  } catch {
    return null;
  }
}

function createToken(): string {
  return randomBytes(24).toString('base64url');
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function enforceCapacity<TKey, TValue>(map: Map<TKey, TValue>): void {
  while (map.size > ALTCHA_CONFIG.maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) return;
    map.delete(oldestKey);
  }
}

function cleanup(now: number): void {
  for (const [key, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(key);
  }
  for (const [key, expiresAt] of usedNonces) {
    if (expiresAt <= now) usedNonces.delete(key);
  }
  for (const [key, proof] of proofs) {
    if (proof.expiresAt <= now) proofs.delete(key);
  }
  for (const [userId, timestamps] of sessionCreatesByUser) {
    const activeTimestamps = timestamps.filter((value) => now - value < 60);
    if (activeTimestamps.length === 0) sessionCreatesByUser.delete(userId);
    else sessionCreatesByUser.set(userId, activeTimestamps);
  }
}

export function resetAltchaStateForTests(): void {
  sessions.clear();
  usedNonces.clear();
  pendingNonces.clear();
  proofs.clear();
  sessionCreatesByUser.clear();
}
