// 测试公共 fixtures：bootstrap 真管理员 / mock 登录用户 / 发布并审核商品。
// 调用方负责先 resetDatabaseSync 并构造好 app + call。

import type { CallFn } from './api-client';

export interface AdminLoginData {
  jwt: string;
  expires_in: number;
}

export interface UserLoginData {
  jwt: string;
  expires_in: number;
  user_id: number;
  is_new_user: boolean;
  role?: 'guest' | 'user';
}

export interface EmailSendCodeData {
  email: string;
  cooldown_seconds: number;
  expires_in: number;
}

export interface EmailVerifyResponseData {
  jwt: string;
  expires_in: number;
  user_id: number;
  role: 'user';
  email: string;
  email_verified_at: number;
}

export interface ItemPublishedData {
  item_id: number;
  status: string;
  created_at: number;
}

export interface OrderCreatedData {
  order_id: number;
  item_id: number;
  buyer_id: number;
  seller_id: number;
  status: string;
  price_at_order: number;
  created_at: number;
}

export interface OrderTransitionData {
  order_id: number;
  status: string;
  item_id: number;
  item_status: string;
}

export interface OrderPaymentData {
  order_id: number;
  status: string;
  paid_at: number;
  payment_txn_id: string;
  wallet_balance: number;
  escrow_amount: number;
}

export interface OrderDetailData {
  order_id: number;
  status: string;
  paid_at: number | null;
  payment_txn_id: string | null;
  refunded_at: number | null;
  closed_reason: string | null;
}

export interface PublishItemInput {
  name?: string;
  category?: string;
  condition?: string;
  price?: number;
  description?: string;
  image_ids?: number[];
}

interface BootstrapAdminOptions {
  bootstrapUsername?: string;
  bootstrapPassword?: string;
  realUsername?: string;
  realPassword?: string;
}

/**
 * 完整跑一遍 admin 引导流程：
 *   bootstrap 登录 → POST /admin/bootstrap 持久化真管理员 → 用真账号重新登录
 * 返回真管理员的 JWT。
 *
 * 默认账号：bootstrap=admin/password123, real=rootadmin/rootpassword123
 */
export async function bootstrapPersistedAdmin(
  call: CallFn,
  options: BootstrapAdminOptions = {},
): Promise<{ jwt: string; username: string }> {
  const bootstrapUsername = options.bootstrapUsername ?? 'admin';
  const bootstrapPassword = options.bootstrapPassword ?? 'password123';
  const realUsername = options.realUsername ?? 'rootadmin';
  const realPassword = options.realPassword ?? 'rootpassword123';

  const bootstrapLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: bootstrapUsername, password: bootstrapPassword },
  });
  if (bootstrapLogin.status !== 200) {
    throw new Error(`bootstrap admin login failed: status ${String(bootstrapLogin.status)}`);
  }

  const persist = await call('POST', '/admin/bootstrap', {
    token: bootstrapLogin.body.data.jwt,
    body: { username: realUsername, password: realPassword },
  });
  if (persist.status !== 200) {
    throw new Error(`/admin/bootstrap failed: status ${String(persist.status)}`);
  }

  const realLogin = await call<AdminLoginData>('POST', '/admin/login', {
    body: { username: realUsername, password: realPassword },
  });
  if (realLogin.status !== 200) {
    throw new Error(`persisted admin login failed: status ${String(realLogin.status)}`);
  }

  return { jwt: realLogin.body.data.jwt, username: realUsername };
}

/**
 * Mock-mode 用户登录。要求 APP_ENV=test 或当前 YAML 开启 wechat.mockEnabled=true。
 */
export async function loginMockUser(
  call: CallFn,
  code: string,
): Promise<{ jwt: string; userId: number }> {
  const result = await call<UserLoginData>('POST', '/user/login', { body: { code } });
  if (result.status !== 200) {
    throw new Error(`mock user login (${code}) failed: status ${String(result.status)}`);
  }
  return { jwt: result.body.data.jwt, userId: result.body.data.user_id };
}

/**
 * 登录 + 邮箱认证一条龙。要求 APP_ENV=test 或当前 YAML 开启 wechat/email mock。
 * 返回的 jwt 角色为 'user'，可直接调写接口（发布商品 / 下单 / 改资料 / 上传图片等）。
 */
export async function loginAndVerifyMockUser(
  call: CallFn,
  code: string,
  email?: string,
): Promise<{ jwt: string; userId: number; email: string }> {
  const guest = await loginMockUser(call, code);
  const targetEmail = email ?? `${code.toLowerCase().replace(/[^a-z0-9]/gu, '')}@cau.edu.cn`;

  const sendResp = await call<EmailSendCodeData>('POST', '/user/email/send-code', {
    token: guest.jwt,
    body: { email: targetEmail },
  });
  if (sendResp.status !== 200) {
    throw new Error(`send-code (${targetEmail}) failed: status ${String(sendResp.status)}`);
  }

  /* eslint-disable @typescript-eslint/naming-convention -- importing test seam */
  const { __getLastMockedCode } =
    await import('../../src/modules/user/services/email-verification.service');
  /* eslint-enable @typescript-eslint/naming-convention */

  const plainCode = __getLastMockedCode(targetEmail);
  if (plainCode === undefined) {
    throw new Error(`mock code missing for ${targetEmail} (is email.mockEnabled=true?)`);
  }

  const verifyResp = await call<EmailVerifyResponseData>('POST', '/user/email/verify', {
    token: guest.jwt,
    body: { email: targetEmail, code: plainCode },
  });
  if (verifyResp.status !== 200) {
    throw new Error(`email verify (${targetEmail}) failed: status ${String(verifyResp.status)}`);
  }

  return { jwt: verifyResp.body.data.jwt, userId: guest.userId, email: targetEmail };
}

/**
 * 卖家发布一件商品 + 管理员审核通过；返回 item_id。
 */
export async function publishAndApproveItem(
  call: CallFn,
  options: {
    sellerJwt: string;
    adminJwt: string;
    item?: PublishItemInput;
    nameSuffix?: string;
  },
): Promise<number> {
  const item = options.item ?? {};
  const suffix = options.nameSuffix ?? '';
  const imageIds = item.image_ids ?? [await createUploadedImage(options.sellerJwt, suffix)];
  const publish = await call<ItemPublishedData>('POST', '/user/items/publish', {
    token: options.sellerJwt,
    body: {
      name: item.name ?? `测试商品${suffix}`,
      category: item.category ?? 'misc',
      condition: item.condition ?? 'cosmetic_damage',
      price: item.price ?? 20,
      description: item.description ?? '集成测试商品',
      image_ids: imageIds,
    },
  });
  if (publish.status !== 200) {
    throw new Error(`publish item failed: status ${String(publish.status)}`);
  }
  const itemId = publish.body.data.item_id;

  const review = await call('POST', `/admin/items/${String(itemId)}/review`, {
    token: options.adminJwt,
    body: { action: 'approve' },
  });
  if (review.status !== 200) {
    throw new Error(`approve item failed: status ${String(review.status)}`);
  }

  return itemId;
}

export async function createUploadedImage(jwt: string, suffix = ''): Promise<number> {
  const { prisma } = await import('../../src/database/db-client');
  const uploaderId = readJwtSubject(jwt);
  const storageKey = `swe-project/test-images/fixtures/user-${String(uploaderId)}/${suffix || 'image'}-${Date.now().toString()}-${Math.random().toString(16).slice(2)}.png`;
  const created = await prisma.image.create({
    data: {
      uploaderId,
      mime: 'image/png',
      size: 8,
      storageKey,
      url: `https://test-bucket-1250000000.cos.ap-guangzhou.myqcloud.com/${storageKey}`,
      etag: '"fixture"',
    },
    select: { id: true },
  });
  return created.id;
}

function readJwtSubject(jwt: string): number {
  const payload = jwt.split('.')[1];
  if (payload === undefined) {
    throw new Error('invalid test jwt');
  }
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    sub?: unknown;
  };
  const userId = Number(decoded.sub);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error('invalid test jwt subject');
  }
  return userId;
}
