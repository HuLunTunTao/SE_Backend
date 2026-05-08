// 图片对象存储集成测试。覆盖：
//   - happy path：上传 PNG → 取回原始字节、Content-Type、ETag
//   - 304 If-None-Match
//   - 不允许的 mime → 400
//   - 超大 → 400
//   - GET 不存在 id → 404
//   - 游客身份不能上传

import { afterAll, describe, expect, test } from 'bun:test';

import { buildTestApp, makeCall, resetDatabaseSync, type CallFn } from './support/api-client';
import {
  loginMockUser,
  type EmailVerifyResponseData,
  type EmailSendCodeData,
} from './support/fixtures';

process.env['WECHAT_MOCK_ENABLED'] = 'true';
process.env['EMAIL_MOCK_ENABLED'] = 'true';
// 测试里把上限缩到 1KB，方便构造越界用例
process.env['IMAGE_MAX_BYTES'] = '1024';

resetDatabaseSync();

const app = await buildTestApp();
type TestApp = typeof app;
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');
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

async function uploadFile(
  testApp: TestApp,
  jwt: string | undefined,
  bytes: Uint8Array,
  mime: string,
  filename = 'test.bin',
): Promise<Response> {
  const form = new FormData();
  const blob = new Blob([bytes], { type: mime });
  form.append('file', blob, filename);
  const headers = new Headers();
  if (jwt !== undefined) {
    headers.set('Authorization', `Bearer ${jwt}`);
  }
  return testApp.handle(
    new Request('http://localhost/api/v1/image/upload', {
      method: 'POST',
      headers,
      body: form,
    }),
  );
}

afterAll(async () => {
  await prisma.$disconnect();
});

describe('image upload — happy path', () => {
  test('verified user uploads → GET /image/:id streams back the same bytes with cache headers', async () => {
    const user = await makeVerifiedUser();
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

    const uploadResp = await uploadFile(app, user.jwt, payload, 'image/png', 'a.png');
    expect(uploadResp.status).toBe(200);
    const uploadBody = (await uploadResp.json()) as { code: number; data: UploadResponseData };
    expect(uploadBody.code).toBe(200);
    expect(uploadBody.data.mime).toBe('image/png');
    expect(uploadBody.data.size).toBe(payload.byteLength);
    expect(uploadBody.data.url).toBe(`/api/v1/image/${String(uploadBody.data.image_id)}`);

    const getResp = await app.handle(new Request(`http://localhost${uploadBody.data.url}`));
    expect(getResp.status).toBe(200);
    expect(getResp.headers.get('content-type')).toBe('image/png');
    expect(getResp.headers.get('content-length')).toBe(String(payload.byteLength));
    expect(getResp.headers.get('etag')).toBe(`"img-${String(uploadBody.data.image_id)}"`);
    const cacheControl = getResp.headers.get('cache-control') ?? '';
    expect(cacheControl).toContain('immutable');

    const buffer = new Uint8Array(await getResp.arrayBuffer());
    expect(buffer.length).toBe(payload.length);
    for (let i = 0; i < payload.length; i += 1) {
      expect(buffer[i]).toBe(payload[i]);
    }
  });

  test('repeat GET with matching If-None-Match returns 304', async () => {
    const user = await makeVerifiedUser();
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff]);

    const uploadResp = await uploadFile(app, user.jwt, payload, 'image/png', 'b.png');
    const uploadBody = (await uploadResp.json()) as { data: UploadResponseData };

    const getResp = await app.handle(
      new Request(`http://localhost${uploadBody.data.url}`, {
        headers: { 'if-none-match': `"img-${String(uploadBody.data.image_id)}"` },
      }),
    );
    expect(getResp.status).toBe(304);
    expect((await getResp.arrayBuffer()).byteLength).toBe(0);
  });
});

describe('image upload — validation', () => {
  test('disallowed mime → 422 / 400', async () => {
    const user = await makeVerifiedUser();
    const resp = await uploadFile(
      app,
      user.jwt,
      new Uint8Array([1, 2, 3]),
      'application/pdf',
      'x.pdf',
    );
    expect([400, 422]).toContain(resp.status);
  });

  test('payload exceeding IMAGE_MAX_BYTES (1KB) → 422 / 400', async () => {
    const user = await makeVerifiedUser();
    const big = new Uint8Array(2048);
    big.fill(0xab);
    const resp = await uploadFile(app, user.jwt, big, 'image/png', 'big.png');
    expect([400, 422]).toContain(resp.status);
  });

  test('GET non-existent image id → 404', async () => {
    const resp = await app.handle(new Request('http://localhost/api/v1/image/999999'));
    expect(resp.status).toBe(404);
  });

  test('unauthenticated upload → 401', async () => {
    const resp = await uploadFile(app, undefined, new Uint8Array([1, 2, 3]), 'image/png', 'a.png');
    expect(resp.status).toBe(401);
  });

  test('guest (unverified) upload → 403', async () => {
    userCounter += 1;
    const guest = await loginMockUser(call, `image_test_guest_${String(userCounter)}`);
    const resp = await uploadFile(app, guest.jwt, new Uint8Array([1, 2, 3]), 'image/png', 'a.png');
    expect(resp.status).toBe(403);
  });
});
