/* eslint-disable no-console -- CLI 种子脚本,需向操作者输出执行进度到 stdout */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

import { SignJWT } from 'jose';

import { prisma } from '../src/database/db-client';
import { AUTH_JWT_CONFIG } from '../src/config/env';
import { DEMO_WALLET_INITIAL_BALANCE } from '../src/config/demo-wallet';

interface AccountSeed {
  accountId: string;
  password: string;
  openId: string;
  nickname: string;
  email: string;
}

interface ItemSeed {
  name: string;
  category: string;
  condition: 'brand_new' | 'cosmetic_damage' | 'partial_function_loss' | 'not_working' | 'other';
  price: number;
  description: string;
  tradeLocations: string[];
  imageKeyword: string;
  sellerAccountId: string;
}

interface UserSession {
  userId: number;
  nickname: string;
  jwt: string;
}

interface ApiResponse<T> {
  code: number;
  message: string;
  data: T;
  request_id: string;
}

interface UploadPolicyData {
  upload_url: string;
  storage_key: string;
  form_fields: Record<string, string>;
}

interface ConfirmImageData {
  image_id: number;
  url: string;
  mime: string;
  size: number;
}

interface PublishItemData {
  item_id: number;
  status: string;
  created_at: number;
}

const apiBaseUrl = process.env['MO0_API_BASE_URL'] ?? 'https://swe.hltt.online/api/v1';
const replaceExistingImages = process.env['MO0_REPLACE_IMAGES'] === 'true';
const accountsPath =
  process.env['MO0_ACCOUNTS_CSV'] ?? resolve(import.meta.dir, '../../local/mo0_mock_accounts.csv');

const items: ItemSeed[] = [
  {
    name: 'mo0_数据库系统教材',
    category: '教材',
    condition: 'cosmetic_damage',
    price: 28,
    description: '课程用书，内页完整，有少量划线，适合复习和作业参考。',
    tradeLocations: ['east_campus', 'online'],
    imageKeyword: 'textbook book',
    sellerAccountId: 'mo0_seller01',
  },
  {
    name: 'mo0_高等数学辅导书',
    category: '教材',
    condition: 'cosmetic_damage',
    price: 18,
    description: '题目较全，封面轻微磨损，适合期末刷题。',
    tradeLocations: ['west_campus', 'online'],
    imageKeyword: 'mathematics book',
    sellerAccountId: 'mo0_seller01',
  },
  {
    name: 'mo0_计算机网络教材',
    category: '教材',
    condition: 'cosmetic_damage',
    price: 25,
    description: '实验课和理论课都可用，书脊完整。',
    tradeLocations: ['east_campus'],
    imageKeyword: 'computer networks',
    sellerAccountId: 'mo0_seller01',
  },
  {
    name: 'mo0_蓝牙耳机',
    category: '数码',
    condition: 'cosmetic_damage',
    price: 69,
    description: '续航正常，外壳有轻微使用痕迹，配充电盒。',
    tradeLocations: ['east_campus', 'west_campus'],
    imageKeyword: 'earbuds',
    sellerAccountId: 'mo0_seller01',
  },
  {
    name: 'mo0_机械键盘',
    category: '数码',
    condition: 'cosmetic_damage',
    price: 88,
    description: '按键正常，适合宿舍和实验室使用。',
    tradeLocations: ['west_campus'],
    imageKeyword: 'mechanical keyboard',
    sellerAccountId: 'mo0_seller01',
  },
  {
    name: 'mo0_便携显示器',
    category: '数码',
    condition: 'partial_function_loss',
    price: 199,
    description: '屏幕显示正常，外接线材需自备，适合双屏学习。',
    tradeLocations: ['east_campus', 'online'],
    imageKeyword: 'portable display',
    sellerAccountId: 'mo0_seller02',
  },
  {
    name: 'mo0_宿舍台灯',
    category: '生活用品',
    condition: 'cosmetic_damage',
    price: 32,
    description: '三档亮度，灯臂可调，适合床边或书桌。',
    tradeLocations: ['west_campus'],
    imageKeyword: 'desk lamp',
    sellerAccountId: 'mo0_seller02',
  },
  {
    name: 'mo0_折叠收纳箱',
    category: '生活用品',
    condition: 'cosmetic_damage',
    price: 16,
    description: '可折叠，容量适中，搬宿舍方便。',
    tradeLocations: ['east_campus'],
    imageKeyword: 'storage box',
    sellerAccountId: 'mo0_seller02',
  },
  {
    name: 'mo0_热水壶',
    category: '生活用品',
    condition: 'cosmetic_damage',
    price: 35,
    description: '烧水正常，已清洗，适合宿舍备用。',
    tradeLocations: ['west_campus'],
    imageKeyword: 'electric kettle',
    sellerAccountId: 'mo0_seller02',
  },
  {
    name: 'mo0_瑜伽垫',
    category: '运动',
    condition: 'cosmetic_damage',
    price: 20,
    description: '厚度适中，适合宿舍健身或社团活动。',
    tradeLocations: ['east_campus', 'west_campus'],
    imageKeyword: 'yoga mat',
    sellerAccountId: 'mo0_seller02',
  },
  {
    name: 'mo0_羽毛球拍',
    category: '运动',
    condition: 'cosmetic_damage',
    price: 45,
    description: '拍框完好，手胶可自行更换，适合入门练习。',
    tradeLocations: ['east_campus'],
    imageKeyword: 'badminton racket',
    sellerAccountId: 'mo0_seller03',
  },
  {
    name: 'mo0_双肩书包',
    category: '生活用品',
    condition: 'cosmetic_damage',
    price: 55,
    description: '容量大，可放电脑，拉链正常。',
    tradeLocations: ['west_campus', 'online'],
    imageKeyword: 'backpack',
    sellerAccountId: 'mo0_seller03',
  },
  {
    name: 'mo0_马克杯',
    category: '生活用品',
    condition: 'brand_new',
    price: 12,
    description: '未使用，适合自习室或宿舍。',
    tradeLocations: ['east_campus'],
    imageKeyword: 'mug',
    sellerAccountId: 'mo0_seller03',
  },
  {
    name: 'mo0_绘图板',
    category: '数码',
    condition: 'cosmetic_damage',
    price: 120,
    description: '基础绘图和网课批注可用，笔压正常。',
    tradeLocations: ['online', 'west_campus'],
    imageKeyword: 'drawing tablet',
    sellerAccountId: 'mo0_seller03',
  },
  {
    name: 'mo0_自行车车篮',
    category: '出行',
    condition: 'cosmetic_damage',
    price: 22,
    description: '固定件齐全，适合校园通勤车。',
    tradeLocations: ['east_campus'],
    imageKeyword: 'bicycle basket',
    sellerAccountId: 'mo0_seller03',
  },
];

function parseAccounts(csv: string): AccountSeed[] {
  const [headerLine, ...lines] = csv.trim().split('\n');
  if (headerLine === undefined) {
    throw new Error('Account CSV is empty.');
  }
  const header = headerLine.split(',');
  const indexOf = (field: string): number => {
    const index = header.indexOf(field);
    if (index < 0) {
      throw new Error(`Account CSV is missing ${field}.`);
    }
    return index;
  };
  const accountIdIndex = indexOf('account_id');
  const passwordIndex = indexOf('password');
  const openIdIndex = indexOf('open_id');
  const nicknameIndex = indexOf('nickname');
  const emailIndex = indexOf('email');

  return lines.map((line) => {
    const columns = line.split(',');
    const accountId = columns[accountIdIndex];
    const password = columns[passwordIndex];
    const openId = columns[openIdIndex];
    const nickname = columns[nicknameIndex];
    const email = columns[emailIndex];
    if (!accountId || !password || !openId || !nickname || !email) {
      throw new Error(`Invalid account row: ${line}`);
    }
    return { accountId, password, openId, nickname, email };
  });
}

async function issueUserJwt(user: { id: number; nickname: string }): Promise<string> {
  const secret = new TextEncoder().encode(AUTH_JWT_CONFIG.secret);
  return await new SignJWT({
    sub: String(user.id),
    role: 'user',
    username: user.nickname,
    auth_method: 'mo0_seed',
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(AUTH_JWT_CONFIG.issuer)
    .setAudience(AUTH_JWT_CONFIG.audience)
    .setIssuedAt()
    .setExpirationTime(AUTH_JWT_CONFIG.expiresIn)
    .sign(secret);
}

async function ensureUsers(accounts: AccountSeed[]): Promise<Map<string, UserSession>> {
  const sessions = new Map<string, UserSession>();
  for (const account of accounts) {
    const user = await prisma.user.upsert({
      where: { openId: account.openId },
      create: {
        openId: account.openId,
        nickname: account.nickname,
        email: account.email,
        emailVerifiedAt: new Date(),
        status: 'active',
        wallet: {
          create: {
            availableBalance: DEMO_WALLET_INITIAL_BALANCE,
            frozenBalance: 0,
            status: 'active',
          },
        },
      },
      update: {
        nickname: account.nickname,
        email: account.email,
        emailVerifiedAt: new Date(),
        status: 'active',
        bannedReason: null,
        bannedUntil: null,
      },
      select: { id: true, nickname: true },
    });
    await prisma.wallet.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        availableBalance: DEMO_WALLET_INITIAL_BALANCE,
        frozenBalance: 0,
        status: 'active',
      },
      update: {},
    });
    sessions.set(account.accountId, {
      userId: user.id,
      nickname: user.nickname,
      jwt: await issueUserJwt(user),
    });
  }
  return sessions;
}

async function api<T>(path: string, init: RequestInit & { jwt?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  if (init.jwt !== undefined) {
    headers.set('authorization', `Bearer ${init.jwt}`);
  }
  const response = await fetch(`${apiBaseUrl}${path}`, { ...init, headers });
  const payload = (await response.json()) as ApiResponse<T>;
  if (!response.ok || payload.code >= 400) {
    throw new Error(
      `${init.method ?? 'GET'} ${path} failed: ${response.status} ${payload.message}`,
    );
  }
  return payload.data;
}

async function downloadImage(
  keyword: string,
  seed: string,
): Promise<{ bytes: Uint8Array; mime: string }> {
  const commonsImage = await downloadCommonsImage(keyword);
  if (commonsImage !== null) {
    return commonsImage;
  }

  const sources = [
    `https://source.unsplash.com/900x700/?${encodeURIComponent(keyword)}&sig=${encodeURIComponent(seed)}`,
    `https://loremflickr.com/900/700/${encodeURIComponent(keyword)}?lock=${String(hashSeed(seed) % 10000)}`,
    `https://picsum.photos/seed/${encodeURIComponent(seed)}/900/700`,
  ];

  for (const url of sources) {
    const result = await tryDownloadImage(url);
    if (result !== null) {
      return result;
    }
  }

  return {
    bytes: createSeedPng(seed),
    mime: 'image/png',
  };
}

async function downloadCommonsImage(
  keyword: string,
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const url = new URL('https://commons.wikimedia.org/w/api.php');
    url.searchParams.set('action', 'query');
    url.searchParams.set('generator', 'search');
    url.searchParams.set('gsrsearch', `intitle:${keyword}`);
    url.searchParams.set('gsrnamespace', '6');
    url.searchParams.set('gsrlimit', '8');
    url.searchParams.set('prop', 'imageinfo');
    url.searchParams.set('iiprop', 'url|mime');
    url.searchParams.set('iiurlwidth', '900');
    url.searchParams.set('format', 'json');
    url.searchParams.set('origin', '*');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'SWE_Project mo0 seed script' },
    });
    clearTimeout(timer);
    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            index?: number;
            imageinfo?: { thumburl?: string; url?: string; mime?: string }[];
          }
        >;
      };
    };
    const candidates = Object.values(payload.query?.pages ?? {}).sort(
      (left, right) =>
        (left.index ?? Number.MAX_SAFE_INTEGER) - (right.index ?? Number.MAX_SAFE_INTEGER),
    );
    for (const candidate of candidates) {
      const info = candidate.imageinfo?.[0];
      if (
        info?.mime === undefined ||
        !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(info.mime)
      ) {
        continue;
      }
      const downloaded = await tryDownloadImage(info.thumburl ?? info.url ?? '');
      if (downloaded !== null) {
        return downloaded;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function tryDownloadImage(url: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'user-agent': 'SWE_Project mo0 seed script',
      },
    });
    clearTimeout(timer);
    if (!response.ok) {
      return null;
    }
    const parsedMime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    const mime = parsedMime !== undefined && parsedMime.length > 0 ? parsedMime : 'image/jpeg';
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime)) {
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > 0 ? { bytes, mime } : null;
  } catch {
    return null;
  }
}

function createSeedPng(seed: string): Uint8Array {
  const width = 900;
  const height = 700;
  const hash = hashSeed(seed);
  const red = 40 + (hash % 160);
  const green = 40 + ((hash >> 8) % 160);
  const blue = 40 + ((hash >> 16) % 160);
  const raw = new Uint8Array((width * 3 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      raw[offset] = (red + Math.floor((x / width) * 45)) % 256;
      raw[offset + 1] = (green + Math.floor((y / height) * 45)) % 256;
      raw[offset + 2] = (blue + Math.floor(((x + y) / (width + height)) * 45)) % 256;
      offset += 3;
    }
  }

  return concatBytes(
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', concatBytes(u32(width), u32(height), new Uint8Array([8, 2, 0, 0, 0]))),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', new Uint8Array()),
  );
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  return concatBytes(
    u32(data.byteLength),
    typeBytes,
    data,
    u32(crc32(concatBytes(typeBytes, data))),
  );
}

function u32(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (const char of seed) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

async function uploadImage(jwt: string, item: ItemSeed): Promise<number> {
  const downloaded = await downloadImage(item.imageKeyword, item.name);
  const policy = await api<UploadPolicyData>('/image/upload-policy', {
    method: 'POST',
    jwt,
    body: JSON.stringify({ mime: downloaded.mime, size: downloaded.bytes.byteLength }),
  });

  const form = new FormData();
  for (const [key, value] of Object.entries(policy.form_fields)) {
    form.append(key, value);
  }
  const extension = downloaded.mime.split('/')[1] ?? 'jpg';
  form.append(
    'file',
    new Blob([downloaded.bytes], { type: downloaded.mime }),
    `${item.name}.${extension}`,
  );

  const uploadResponse = await fetch(policy.upload_url, {
    method: 'POST',
    body: form,
  });
  if (!uploadResponse.ok && uploadResponse.status !== 204) {
    throw new Error(`COS upload failed for ${item.name}: ${uploadResponse.status}`);
  }
  const etag = uploadResponse.headers.get('etag') ?? undefined;

  const confirmed = await api<ConfirmImageData>('/image/confirm', {
    method: 'POST',
    jwt,
    body: JSON.stringify({
      storage_key: policy.storage_key,
      ...(etag === undefined ? {} : { etag }),
    }),
  });
  return confirmed.image_id;
}

async function publishAndApprove(
  item: ItemSeed,
  session: UserSession,
): Promise<{ itemId: number; imageId: number }> {
  const existing = await prisma.item.findFirst({
    where: { name: item.name },
    select: { id: true, imageIds: true, status: true },
  });
  if (existing !== null) {
    if (replaceExistingImages) {
      const imageId = await uploadImage(session.jwt, item);
      await api<Record<string, never>>(`/user/items/${String(existing.id)}/edit`, {
        method: 'POST',
        jwt: session.jwt,
        body: JSON.stringify({ image_ids: [imageId] }),
      });
      await approveItem(existing.id);
      return { itemId: existing.id, imageId };
    }
    if (existing.status === 'pending_review') {
      await approveItem(existing.id);
    }
    return { itemId: existing.id, imageId: existing.imageIds[0] ?? 0 };
  }

  const imageId = await uploadImage(session.jwt, item);
  const published = await api<PublishItemData>('/user/items/publish', {
    method: 'POST',
    jwt: session.jwt,
    body: JSON.stringify({
      name: item.name,
      category: item.category,
      condition: item.condition,
      price: item.price,
      description: item.description,
      image_ids: [imageId],
    }),
  });

  await approveItem(published.item_id);
  return { itemId: published.item_id, imageId };
}

async function approveItem(itemId: number): Promise<void> {
  const admin = await prisma.admin.findFirst({ select: { id: true }, orderBy: { id: 'asc' } });
  if (admin === null) {
    throw new Error('No admin account found; cannot approve seeded items.');
  }
  const item = await prisma.item.findUnique({ where: { id: itemId }, select: { status: true } });
  if (item?.status === 'on_sale') {
    return;
  }
  if (item?.status !== 'pending_review') {
    throw new Error(`Item ${String(itemId)} is ${item?.status ?? 'missing'}, cannot approve.`);
  }
  await prisma.$transaction([
    prisma.item.update({
      where: { id: itemId },
      data: { status: 'on_sale', reviewedByAdminId: admin.id },
    }),
    prisma.adminOperationLog.create({
      data: {
        adminId: admin.id,
        operation: 'item_review',
        targetType: 'item',
        targetId: itemId,
        meta: { action: 'approve', source: 'mo0_seed' },
      },
    }),
  ]);
}

async function main(): Promise<void> {
  const accounts = parseAccounts(readFileSync(accountsPath, 'utf8'));
  const sessions = await ensureUsers(accounts);
  const created: { name: string; itemId: number; imageId: number; sellerId: number }[] = [];

  for (const item of items) {
    const session = sessions.get(item.sellerAccountId);
    if (session === undefined) {
      throw new Error(`Missing seller session for ${item.sellerAccountId}`);
    }
    const result = await publishAndApprove(item, session);
    created.push({
      name: item.name,
      itemId: result.itemId,
      imageId: result.imageId,
      sellerId: session.userId,
    });
  }

  console.log(
    JSON.stringify(
      {
        apiBaseUrl,
        replaceExistingImages,
        accountCount: accounts.length,
        itemCount: created.length,
        created,
      },
      null,
      2,
    ),
  );
}

if (import.meta.main) {
  try {
    await main();
  } finally {
    await prisma.$disconnect();
  }
}
