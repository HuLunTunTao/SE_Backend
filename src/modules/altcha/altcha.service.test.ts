import { beforeEach, describe, expect, test } from 'bun:test';

import { solveChallenge, type Challenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';

import type { AuthenticatedUser } from '../../middleware/auth-user';
import type { UserId } from '../../utils/ids';
import {
  resetAltchaStateForTests,
  consumeAltchaProof,
  createAltchaSession,
  issueAltchaChallenge,
  verifyAltchaPayload,
} from './altcha.service';

process.env['APP_ENV'] = 'test';

const actor: AuthenticatedUser = {
  userId: 1 as UserId,
  nickname: 'tester',
  jwt: 'fake.jwt',
  token: { sub: '1', role: 'guest', username: 'tester' },
};

beforeEach(() => {
  resetAltchaStateForTests();
});

describe('ALTCHA interactive test flow', () => {
  test('creates, solves, verifies, and consumes a one-time proof', async () => {
    const prepared = await prepareSolvedPayload(actor);
    const verified = await verifyAltchaPayload(actor, prepared.sessionId, prepared.payload);

    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.value.verified).toBe(true);
    expect(verified.value.purpose).toBe('interactive_test');

    expect(consumeAltchaProof(actor, 'interactive_test', verified.value.proof_token)).toEqual({
      ok: true,
      value: true,
    });
    expect(consumeAltchaProof(actor, 'interactive_test', verified.value.proof_token)).toEqual({
      ok: false,
      error: 'altcha_invalid',
    });
  });

  test('rejects a reused ticket and replayed payload', async () => {
    const session = createAltchaSession(actor, 'interactive_test');
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    const { ticket } = readWebviewFragment(session.value.webview_url);

    const firstChallenge = await issueAltchaChallenge(session.value.session_id, ticket);
    expect(firstChallenge.ok).toBe(true);
    expect(await issueAltchaChallenge(session.value.session_id, ticket)).toEqual({
      ok: false,
      error: 'altcha_invalid',
    });
    if (!firstChallenge.ok) return;
    const payload = await solvePayload(firstChallenge.value as Challenge);

    expect((await verifyAltchaPayload(actor, session.value.session_id, payload)).ok).toBe(true);
    expect(await verifyAltchaPayload(actor, session.value.session_id, payload)).toEqual({
      ok: false,
      error: 'altcha_replayed',
    });
  });

  test('rejects concurrent challenge and verify replay attempts', async () => {
    const session = createAltchaSession(actor, 'interactive_test');
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    const { ticket } = readWebviewFragment(session.value.webview_url);

    const challenges = await Promise.all([
      issueAltchaChallenge(session.value.session_id, ticket),
      issueAltchaChallenge(session.value.session_id, ticket),
    ]);
    expect(challenges.filter((result) => result.ok)).toHaveLength(1);
    expect(challenges.filter((result) => !result.ok)).toHaveLength(1);

    const challenge = challenges.find((result) => result.ok);
    if (!challenge?.ok) return;
    const payload = await solvePayload(challenge.value as Challenge);
    const verifications = await Promise.all([
      verifyAltchaPayload(actor, session.value.session_id, payload),
      verifyAltchaPayload(actor, session.value.session_id, payload),
    ]);
    expect(verifications.filter((result) => result.ok)).toHaveLength(1);
    expect(
      verifications.filter((result) => !result.ok && result.error === 'altcha_replayed'),
    ).toHaveLength(1);
  });

  test('rejects another user and tampered payload', async () => {
    const prepared = await prepareSolvedPayload(actor);
    const otherActor = { ...actor, userId: 2 as UserId, token: { ...actor.token, sub: '2' } };

    expect(await verifyAltchaPayload(otherActor, prepared.sessionId, prepared.payload)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(
      await verifyAltchaPayload(actor, prepared.sessionId, `${prepared.payload}broken`),
    ).toEqual({
      ok: false,
      error: 'altcha_invalid',
    });
  });

  test('rejects an expired session ticket', async () => {
    const session = createAltchaSession(actor, 'interactive_test');
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    const { ticket } = readWebviewFragment(session.value.webview_url);
    const originalNow = Date.now;

    try {
      const future = originalNow() + 301_000;
      Date.now = (): number => future;
      expect(await issueAltchaChallenge(session.value.session_id, ticket)).toEqual({
        ok: false,
        error: 'altcha_expired',
      });
    } finally {
      Date.now = originalNow;
    }
  });

  test('rate limits excessive session creation per user', () => {
    for (let index = 0; index < 10; index += 1) {
      expect(createAltchaSession(actor, 'interactive_test').ok).toBe(true);
    }
    expect(createAltchaSession(actor, 'interactive_test')).toEqual({
      ok: false,
      error: 'altcha_rate_limited',
    });
  });

  test('creates and consumes image_search proof for image search only', async () => {
    const prepared = await prepareSolvedPayload(actor, 'image_search');
    const verified = await verifyAltchaPayload(actor, prepared.sessionId, prepared.payload);

    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.value.purpose).toBe('image_search');
    expect(consumeAltchaProof(actor, 'email_verification', verified.value.proof_token)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(consumeAltchaProof(actor, 'image_search', verified.value.proof_token)).toEqual({
      ok: true,
      value: true,
    });
  });
});

async function prepareSolvedPayload(
  authenticatedUser: AuthenticatedUser,
  purpose: 'interactive_test' | 'email_verification' | 'image_search' = 'interactive_test',
): Promise<{ sessionId: string; payload: string }> {
  const session = createAltchaSession(authenticatedUser, purpose);
  if (!session.ok) throw new Error(session.error);
  const { ticket } = readWebviewFragment(session.value.webview_url);
  const challenge = await issueAltchaChallenge(session.value.session_id, ticket);
  if (!challenge.ok) throw new Error(challenge.error);
  return {
    sessionId: session.value.session_id,
    payload: await solvePayload(challenge.value as Challenge),
  };
}

async function solvePayload(challenge: Challenge): Promise<string> {
  const solution = await solveChallenge({ challenge, deriveKey });
  if (solution === null) throw new Error('failed_to_solve');
  return Buffer.from(JSON.stringify({ challenge, solution })).toString('base64');
}

function readWebviewFragment(webviewUrl: string): { ticket: string } {
  const fragment = new URLSearchParams(new URL(webviewUrl).hash.slice(1));
  const ticket = fragment.get('ticket');
  if (ticket === null) throw new Error('missing_ticket');
  return { ticket };
}
