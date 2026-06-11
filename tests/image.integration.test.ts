// 图片对象存储集成测试。覆盖：
//   - happy path：签发 policy → 模拟 COS 直传 → confirm → GET 302 到公开 URL
//   - 不允许的 mime → 400
//   - 超大 → 400
//   - GET 不存在 id → 404
//   - 游客身份不能获取上传授权

import { afterAll, describe, expect, test } from 'bun:test';

import { buildTestApp, makeCall, resetDatabaseSync, type CallFn } from './support/api-client';
import {
  loginMockUser,
  type EmailVerifyResponseData,
  type EmailSendCodeData,
} from './support/fixtures';

process.env['APP_ENV'] = 'test';

resetDatabaseSync();

const app = await buildTestApp();
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');
const { putTestUploadedObject } =
  await import('../src/modules/user/services/image-storage.service');
/* eslint-disable @typescript-eslint/naming-convention -- importing test seams from email service */
const { __getLastMockedCode, __resetEmailVerificationRateLimits } =
  await import('../src/modules/user/services/email-verification.service');
/* eslint-enable @typescript-eslint/naming-convention */

let userCounter = 0;

interface UploadResponseData {
  image_id: number;
  url: string;
  mime: string;
  size: number;
}

interface UploadPolicyResponseData {
  upload_url: string;
  method: 'POST';
  storage_key: string;
  form_fields: Record<string, string>;
  expires_at: string;
}

async function makeVerifiedUser(): Promise<{ jwt: string; userId: number }> {
  __resetEmailVerificationRateLimits();
  userCounter += 1;
  const code = `image_test_user_${String(userCounter)}`;
  const guest = await loginMockUser(call, code);

  const email = `imguser${String(userCounter)}@cau.edu.cn`;
  const sendResp = await call<EmailSendCodeData>('POST', '/user/email/send-code', {
    token: guest.jwt,
    body: { email },
  });
  expect(sendResp.status).toBe(200);
  const plain = __getLastMockedCode(email);
  if (plain === undefined) {
    throw new Error('mock code missing for ' + email);
  }
  const verifyResp = await call<EmailVerifyResponseData>('POST', '/user/email/verify', {
    token: guest.jwt,
    body: { email, code: plain },
  });
  expect(verifyResp.status).toBe(200);

  return { jwt: verifyResp.body.data.jwt, userId: guest.userId };
}

async function createPolicy(
  jwt: string | undefined,
  mime: string,
  size: number,
  purpose?: 'default' | 'appeal_evidence' | 'profile_avatar',
): Promise<{ status: number; body: { code: number; data: UploadPolicyResponseData } }> {
  return await call<UploadPolicyResponseData>('POST', '/image/upload-policy', {
    ...(jwt === undefined ? {} : { token: jwt }),
    body: { mime, size, ...(purpose === undefined ? {} : { purpose }) },
  });
}

async function createPolicyAndPutObject(input: {
  jwt: string;
  mime: string;
  bytes: Uint8Array;
  objectMime?: string;
  etag?: string;
  purpose?: 'default' | 'appeal_evidence' | 'profile_avatar';
}): Promise<UploadPolicyResponseData> {
  const policyResp = await createPolicy(
    input.jwt,
    input.mime,
    input.bytes.byteLength,
    input.purpose,
  );
  expect(policyResp.status).toBe(200);
  putTestUploadedObject({
    storageKey: policyResp.body.data.storage_key,
    bytes: input.bytes,
    mime: input.objectMime ?? input.mime,
    etag: input.etag ?? '"test-etag"',
  });
  return policyResp.body.data;
}

async function confirmImage(
  jwt: string,
  storageKey: string,
  etag?: string,
  purpose?: 'default' | 'appeal_evidence' | 'profile_avatar',
): Promise<{ status: number; body: { code: number; data: UploadResponseData } }> {
  return await call<UploadResponseData>('POST', '/image/confirm', {
    token: jwt,
    body: {
      storage_key: storageKey,
      ...(etag === undefined ? {} : { etag }),
      ...(purpose === undefined ? {} : { purpose }),
    },
  });
}

afterAll(async () => {
  await prisma.$disconnect();
});

describe('image upload — happy path', () => {
  test('verified user signs, confirms → GET /image/:id redirects to public COS URL', async () => {
    const user = await makeVerifiedUser();
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

    const policyResp = await createPolicy(user.jwt, 'image/png', payload.byteLength);
    expect(policyResp.status).toBe(200);
    expect(policyResp.body.data.method).toBe('POST');
    expect(policyResp.body.data.storage_key).toContain('swe-project/test-images/');
    expect(policyResp.body.data.form_fields['Content-Type']).toBe('image/png');
    const decodedPolicy = JSON.parse(
      Buffer.from(policyResp.body.data.form_fields['policy'] ?? '', 'base64').toString('utf8'),
    ) as { conditions: unknown[] };
    expect(JSON.stringify(decodedPolicy.conditions)).toContain('content-length-range');
    expect(policyResp.body.data.form_fields['q-sign-time']).toBeDefined();
    expect(policyResp.body.data.form_fields['q-key-time']).toBeDefined();
    expect(JSON.stringify(decodedPolicy.conditions)).toContain('q-sign-time');

    putTestUploadedObject({
      storageKey: policyResp.body.data.storage_key,
      bytes: payload,
      mime: 'image/png',
      etag: '"happy-etag"',
    });

    const uploadResp = await call<UploadResponseData>('POST', '/image/confirm', {
      token: user.jwt,
      body: { storage_key: policyResp.body.data.storage_key, etag: '"happy-etag"' },
    });
    expect(uploadResp.status).toBe(200);
    const uploadBody = uploadResp.body;
    expect(uploadBody.code).toBe(200);
    expect(uploadBody.data.mime).toBe('image/png');
    expect(uploadBody.data.size).toBe(payload.byteLength);
    expect(uploadBody.data.url).toContain('swe-project/test-images/');

    const getResp = await app.handle(
      new Request(`http://localhost/api/v1/image/${String(uploadBody.data.image_id)}`),
    );
    expect(getResp.status).toBe(302);
    expect(getResp.headers.get('location')).toBe(uploadBody.data.url);
    const cacheControl = getResp.headers.get('cache-control') ?? '';
    expect(cacheControl).toContain('immutable');

    const row = await prisma.image.findUnique({ where: { id: uploadBody.data.image_id } });
    expect(row?.storageKey).toContain('swe-project/test-images/');
    expect(row?.url).toBe(uploadBody.data.url);
    expect(row?.deletedAt).toBeNull();
    const grant = await prisma.imageUploadGrant.findUnique({
      where: { storageKey: policyResp.body.data.storage_key },
    });
    expect(grant?.confirmedAt).toBeInstanceOf(Date);
  });
});

describe('image upload — validation', () => {
  test('disallowed mime → 422 / 400', async () => {
    const user = await makeVerifiedUser();
    const resp = await createPolicy(user.jwt, 'application/pdf', 3);
    expect([400, 422]).toContain(resp.status);
  });

  test('payload exceeding configured 1KB image max size → 422 / 400', async () => {
    const user = await makeVerifiedUser();
    const resp = await createPolicy(user.jwt, 'image/png', 2048);
    expect([400, 422]).toContain(resp.status);
  });

  test('GET non-existent image id → 404', async () => {
    const resp = await app.handle(new Request('http://localhost/api/v1/image/999999'));
    expect(resp.status).toBe(404);
  });

  test('unauthenticated upload → 401', async () => {
    const resp = await createPolicy(undefined, 'image/png', 3);
    expect(resp.status).toBe(401);
  });

  test('guest (unverified) upload → 403', async () => {
    userCounter += 1;
    const guest = await loginMockUser(call, `image_test_guest_${String(userCounter)}`);
    const resp = await createPolicy(guest.jwt, 'image/png', 3);
    expect(resp.status).toBe(403);
  });

  test('guest can upload, confirm and bind a profile avatar', async () => {
    userCounter += 1;
    const guest = await loginMockUser(call, `image_avatar_guest_${String(userCounter)}`);
    const policy = await createPolicyAndPutObject({
      jwt: guest.jwt,
      mime: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
      purpose: 'profile_avatar',
    });

    const confirmed = await confirmImage(
      guest.jwt,
      policy.storage_key,
      undefined,
      'profile_avatar',
    );
    expect(confirmed.status).toBe(200);

    const update = await call<{ avatar: string | null }>('POST', '/user/profile/update', {
      token: guest.jwt,
      body: { avatar_image_id: confirmed.body.data.image_id },
    });
    expect(update.status).toBe(200);
    expect(update.body.data.avatar).toBe(confirmed.body.data.url);
  });

  test('profile update rejects an image uploaded for the default purpose', async () => {
    const user = await makeVerifiedUser();
    const policy = await createPolicyAndPutObject({
      jwt: user.jwt,
      mime: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    const confirmed = await confirmImage(user.jwt, policy.storage_key);
    expect(confirmed.status).toBe(200);

    const update = await call('POST', '/user/profile/update', {
      token: user.jwt,
      body: { avatar_image_id: confirmed.body.data.image_id },
    });
    expect(update.status).toBe(400);
  });

  test('confirm rejects unsigned storage key', async () => {
    const user = await makeVerifiedUser();
    const resp = await confirmImage(user.jwt, 'swe-project/test-images/unsigned.png');
    expect(resp.status).toBe(404);
  });

  test('repeat confirm is idempotent and returns the existing image', async () => {
    const user = await makeVerifiedUser();
    const policy = await createPolicyAndPutObject({
      jwt: user.jwt,
      mime: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
      etag: '"repeat-etag"',
    });

    const first = await confirmImage(user.jwt, policy.storage_key, '"repeat-etag"');
    expect(first.status).toBe(200);
    const second = await confirmImage(user.jwt, policy.storage_key, '"repeat-etag"');
    expect(second.status).toBe(200);
    expect(second.body.data.image_id).toBe(first.body.data.image_id);
  });

  test('confirm rejects mismatched etag', async () => {
    const user = await makeVerifiedUser();
    const policy = await createPolicyAndPutObject({
      jwt: user.jwt,
      mime: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
      etag: '"actual-etag"',
    });

    const resp = await confirmImage(user.jwt, policy.storage_key, '"wrong-etag"');
    expect(resp.status).toBe(400);
  });

  test('confirm rejects object mime that differs from the grant', async () => {
    const user = await makeVerifiedUser();
    const policy = await createPolicyAndPutObject({
      jwt: user.jwt,
      mime: 'image/png',
      objectMime: 'image/jpeg',
      bytes: new Uint8Array([1, 2, 3, 4]),
    });

    const resp = await confirmImage(user.jwt, policy.storage_key);
    expect(resp.status).toBe(400);
  });

  test('confirm rejects object exceeding configured maxBytes', async () => {
    const user = await makeVerifiedUser();
    const policyResp = await createPolicy(user.jwt, 'image/png', 16);
    expect(policyResp.status).toBe(200);
    const big = new Uint8Array(2048);
    putTestUploadedObject({
      storageKey: policyResp.body.data.storage_key,
      bytes: big,
      mime: 'image/png',
    });

    const resp = await confirmImage(user.jwt, policyResp.body.data.storage_key);
    expect(resp.status).toBe(400);
  });

  test('confirm rejects expired grant', async () => {
    const user = await makeVerifiedUser();
    const policy = await createPolicyAndPutObject({
      jwt: user.jwt,
      mime: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    await prisma.imageUploadGrant.update({
      where: { storageKey: policy.storage_key },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const resp = await confirmImage(user.jwt, policy.storage_key);
    expect(resp.status).toBe(404);
  });
});
