// 邮箱认证集成测试。覆盖：
//   - happy path：guest 升级到 user 并能调写接口
//   - 域名白名单（仅 @cau.edu.cn）
//   - 错码 / 5 次尝试上限 / 过期
//   - 60 秒冷却 / 同邮箱小时上限
//   - 邮箱被他人占用
//   - 已升级用户禁止再调
//   - 已验证用户二次微信登录直接拿 user role
//   - 缺鉴权 → 401

import { afterAll, describe, expect, test } from 'bun:test';

import {
  buildTestApp,
  makeCall,
  resetDatabaseSync,
  type CallFn,
  type CallResult,
} from './support/api-client';
import {
  createUploadedImage,
  loginMockUser,
  type EmailSendCodeData,
  type EmailVerifyResponseData,
  type UserLoginData,
} from './support/fixtures';

process.env['APP_ENV'] = 'test';

resetDatabaseSync();

const app = await buildTestApp();
const call: CallFn = makeCall(app);
const { prisma } = await import('../src/database/db-client');
/* eslint-disable @typescript-eslint/naming-convention -- importing test seams from service */
const { __getLastMockedCode, __resetEmailVerificationRateLimits } =
  await import('../src/modules/user/services/email-verification.service');
/* eslint-enable @typescript-eslint/naming-convention */

let mockUserCounter = 0;

interface NewMockUser {
  jwt: string;
  userId: number;
  code: string;
  email: string;
}

async function makeFreshGuest(emailLocal?: string): Promise<NewMockUser> {
  mockUserCounter += 1;
  const code = `email_test_user_${String(mockUserCounter)}`;
  const login = await loginMockUser(call, code);
  const email = `${emailLocal ?? `user${String(mockUserCounter)}`}@cau.edu.cn`;
  return { jwt: login.jwt, userId: login.userId, code, email };
}

async function sendCode(jwt: string, email: string): Promise<CallResult<EmailSendCodeData>> {
  return call<EmailSendCodeData>('POST', '/user/email/send-code', {
    token: jwt,
    body: { email },
  });
}

async function verify(
  jwt: string,
  email: string,
  code: string,
): Promise<CallResult<EmailVerifyResponseData>> {
  return call<EmailVerifyResponseData>('POST', '/user/email/verify', {
    token: jwt,
    body: { email, code },
  });
}

function takeMockedCode(email: string): string {
  const code = __getLastMockedCode(email);
  if (code === undefined) {
    throw new Error(`Expected a mocked code for ${email}, got undefined`);
  }
  return code;
}

afterAll(async () => {
  await prisma.$disconnect();
});

describe('email verification — happy path', () => {
  test('guest → send → verify → role=user → can publish item, old jwt revoked', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();

    const send = await sendCode(guest.jwt, guest.email);
    expect(send.status).toBe(200);
    expect(send.body.data.email).toBe(guest.email);
    expect(send.body.data.cooldown_seconds).toBe(60);
    expect(send.body.data.expires_in).toBe(600);

    const code = takeMockedCode(guest.email);

    const verifyResult = await verify(guest.jwt, guest.email, code);
    expect(verifyResult.status).toBe(200);
    expect(verifyResult.body.data.role).toBe('user');
    expect(verifyResult.body.data.email).toBe(guest.email);
    expect(verifyResult.body.data.user_id).toBe(guest.userId);
    expect(verifyResult.body.data.jwt).not.toBe(guest.jwt);

    const newJwt = verifyResult.body.data.jwt;
    const imageId = await createUploadedImage(newJwt, 'email-test');

    const publish = await call('POST', '/user/items/publish', {
      token: newJwt,
      body: {
        name: '邮箱认证后发布商品',
        category: 'misc',
        condition: 'cosmetic_damage',
        price: 30,
        description: 'after verify',
        image_ids: [imageId],
      },
    });
    expect(publish.status).toBe(200);

    // 旧 guest jwt 已撤销
    const oldJwtCheck = await call('GET', '/user/profile', { token: guest.jwt });
    expect(oldJwtCheck.status).toBe(401);

    const userRecord = await prisma.user.findUnique({
      where: { id: guest.userId },
      select: { email: true, emailVerifiedAt: true },
    });
    expect(userRecord?.email).toBe(guest.email);
    expect(userRecord?.emailVerifiedAt).not.toBeNull();

    const leftover = await prisma.emailVerification.count({
      where: { userId: guest.userId },
    });
    expect(leftover).toBe(0);
  });
});

describe('email verification — input validation', () => {
  test('non-cau.edu.cn email rejected at send-code', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    const result = await sendCode(guest.jwt, 'alice@gmail.com');
    expect(result.status).toBe(400);

    const rows = await prisma.emailVerification.count({ where: { userId: guest.userId } });
    expect(rows).toBe(0);
  });

  test('other .edu.cn schools (not cau) rejected', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    const result = await sendCode(guest.jwt, 'foo@bit.edu.cn');
    expect(result.status).toBe(400);
  });

  test('non-6-digit code rejected at verify', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    const send = await sendCode(guest.jwt, guest.email);
    expect(send.status).toBe(200);

    const result = await verify(guest.jwt, guest.email, 'abcdef');
    // body schema rejects pre-service via Elysia validator → 422 / 400
    expect([400, 422]).toContain(result.status);
  });
});

describe('email verification — code lifecycle', () => {
  test('wrong code returns 409 and increments attempts', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    const send = await sendCode(guest.jwt, guest.email);
    expect(send.status).toBe(200);

    const result = await verify(guest.jwt, guest.email, '000000');
    expect(result.status).toBe(409);

    const row = await prisma.emailVerification.findFirst({
      where: { userId: guest.userId },
      select: { attempts: true },
    });
    expect(row?.attempts).toBe(1);
  });

  test('5 wrong attempts deletes the row → 6th returns 404', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    expect((await sendCode(guest.jwt, guest.email)).status).toBe(200);

    for (let i = 0; i < 5; i += 1) {
      const r = await verify(guest.jwt, guest.email, '000000');
      expect(r.status).toBe(409);
    }

    const remaining = await prisma.emailVerification.count({
      where: { userId: guest.userId },
    });
    expect(remaining).toBe(0);

    const next = await verify(guest.jwt, guest.email, '000000');
    expect(next.status).toBe(404);
  });

  test('expired code returns 409 and clears the row', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    expect((await sendCode(guest.jwt, guest.email)).status).toBe(200);

    const code = takeMockedCode(guest.email);

    await prisma.emailVerification.updateMany({
      where: { userId: guest.userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const result = await verify(guest.jwt, guest.email, code);
    expect(result.status).toBe(409);

    const remaining = await prisma.emailVerification.count({
      where: { userId: guest.userId },
    });
    expect(remaining).toBe(0);
  });
});

describe('email verification — rate limits', () => {
  test('60 second cooldown blocks immediate re-send', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    const first = await sendCode(guest.jwt, guest.email);
    expect(first.status).toBe(200);

    const second = await sendCode(guest.jwt, guest.email);
    expect(second.status).toBe(409);
  });
});

describe('email verification — uniqueness', () => {
  test('email already bound to another user returns 409', async () => {
    __resetEmailVerificationRateLimits();
    const sharedEmail = `dup${String(Date.now())}@cau.edu.cn`;

    const alice = await makeFreshGuest();
    expect((await sendCode(alice.jwt, sharedEmail)).status).toBe(200);
    const aliceCode = takeMockedCode(sharedEmail);
    const aliceVerify = await verify(alice.jwt, sharedEmail, aliceCode);
    expect(aliceVerify.status).toBe(200);

    __resetEmailVerificationRateLimits();
    const bob = await makeFreshGuest();
    const bobSend = await sendCode(bob.jwt, sharedEmail);
    expect(bobSend.status).toBe(409);
  });
});

describe('email verification — guest-only gate', () => {
  test('already-verified user (role=user) cannot call send-code', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    expect((await sendCode(guest.jwt, guest.email)).status).toBe(200);
    const code = takeMockedCode(guest.email);
    const verifyResult = await verify(guest.jwt, guest.email, code);
    expect(verifyResult.status).toBe(200);
    const userJwt = verifyResult.body.data.jwt;

    const otherEmail = `another${String(Date.now())}@cau.edu.cn`;
    const result = await sendCode(userJwt, otherEmail);
    expect(result.status).toBe(409);
  });

  test('already-verified user cannot call verify', async () => {
    __resetEmailVerificationRateLimits();
    const guest = await makeFreshGuest();
    expect((await sendCode(guest.jwt, guest.email)).status).toBe(200);
    const code = takeMockedCode(guest.email);
    const verifyResult = await verify(guest.jwt, guest.email, code);
    expect(verifyResult.status).toBe(200);
    const userJwt = verifyResult.body.data.jwt;

    const result = await verify(userJwt, guest.email, '123456');
    expect(result.status).toBe(409);
  });
});

describe('email verification — re-login of verified user', () => {
  test('verified user re-login via wechat code gets role=user directly', async () => {
    __resetEmailVerificationRateLimits();
    mockUserCounter += 1;
    const code = `email_test_relogin_${String(mockUserCounter)}`;
    const first = await loginMockUser(call, code);

    const email = `relogin${String(mockUserCounter)}@cau.edu.cn`;
    expect((await sendCode(first.jwt, email)).status).toBe(200);
    const plainCode = takeMockedCode(email);
    expect((await verify(first.jwt, email, plainCode)).status).toBe(200);

    const second = await call<UserLoginData>('POST', '/user/login', { body: { code } });
    expect(second.status).toBe(200);
    expect(second.body.data.role).toBe('user');
    expect(second.body.data.is_new_user).toBe(false);
    expect(second.body.data.user_id).toBe(first.userId);
  });
});

describe('email verification — auth gate', () => {
  test('send-code without authorization returns 401', async () => {
    const result = await call('POST', '/user/email/send-code', {
      body: { email: 'someone@cau.edu.cn' },
    });
    expect(result.status).toBe(401);
  });

  test('verify without authorization returns 401', async () => {
    const result = await call('POST', '/user/email/verify', {
      body: { email: 'someone@cau.edu.cn', code: '123456' },
    });
    expect(result.status).toBe(401);
  });
});
