/* eslint-disable no-console -- CLI 种子脚本,需向操作者输出执行进度到 stdout */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

import cosSdk from 'cos-nodejs-sdk-v5';

import { prisma } from '../src/database/db-client';
import { APP_ENV, DATABASE_URL, IMAGE_STORAGE_CONFIG } from '../src/config/env';
import { DEMO_WALLET_INITIAL_BALANCE } from '../src/config/demo-wallet';
import type { Prisma } from '../src/database/schema/client';

interface AccountSeed {
  accountId: string;
  openId: string;
  nickname: string;
  email: string;
  emailVerifiedAt: Date;
  status: 'active' | 'banned';
  avatarRelativePath: string;
  availableBalanceCents: number;
}

interface ItemSeed {
  itemKey: string;
  sellerAccountId: string;
  name: string;
  category: string;
  condition: 'brand_new' | 'like_new' | 'lightly_used' | 'visibly_used' | 'defective';
  price: string;
  description: string;
  tradeLocations: string[];
  status: 'pending_review' | 'on_sale' | 'reserved' | 'trading' | 'sold' | 'off_shelf' | 'rejected';
  imageRelativePath: string;
  imageSha256: string;
  recognitionConfidence?: number;
  recognitionWarnings?: string[];
}

interface ImageEmbeddingSeed {
  image_relative_path: string;
  model_profile: string;
  model_sha256: string;
  dimensions: number;
  embedding: number[];
}

interface ImportedImage {
  imageId: number;
  storageKey: string;
  url: string;
  size: number;
  mime: string;
  etag: string | null;
}

const confirmToken = 'swe_dev_reset_keep_admin';
const seedRoot = resolve(
  process.env['SEED_DATA_ROOT'] ?? resolve(import.meta.dir, '../../test_data'),
);
const preparedRoot = join(seedRoot, 'prepared');
const dryRun = process.env['SEED_DRY_RUN'] === 'true';
const shouldUploadImages = process.env['SEED_UPLOAD_IMAGES'] !== 'false';
const shouldImportImageEmbeddings = process.env['SEED_IMPORT_IMAGE_EMBEDDINGS'] !== 'false';
const shouldCreateDemoOrders = process.env['SEED_CREATE_DEMO_ORDERS'] !== 'false';
const seedPrefix = process.env['SEED_STORAGE_PREFIX'] ?? 'seed/20260618';

const cosConfig = IMAGE_STORAGE_CONFIG.storage.cos;
const cosClient = new cosSdk({
  SecretId: cosConfig.secretId,
  SecretKey: cosConfig.secretKey,
});

const tablesToTruncate = [
  'AiToolExecution',
  'AiAgentRunEvent',
  'AiAgentRun',
  'AiMessage',
  'AiConversation',
  'AiRateLimitBucket',
  'UserInterestEmbeddingTask',
  'UserInterestEmbedding',
  'ItemPreferenceEmbeddingTask',
  'ItemPreferenceEmbedding',
  'ItemTextEmbeddingTask',
  'ItemTextEmbedding',
  'ImageSearchTask',
  'ItemImageEmbedding',
  'AiProviderFeature',
  'AiProvider',
  'BannedKeyword',
  'Category',
  'Review',
  'WalletTransaction',
  'EscrowAccount',
  'Order',
  'ItemFavorite',
  'Report',
  'Message',
  'Conversation',
  'Punishment',
  'AdminOperationLog',
  'Item',
  'Image',
  'ImageUploadGrant',
  'VerificationAppeal',
  'EmailVerification',
  'Wallet',
  'User',
] as const;

function requireConfirmation(): void {
  if (process.env['SEED_CONFIRM'] !== confirmToken) {
    throw new Error(`Refusing to run. Set SEED_CONFIRM=${confirmToken}.`);
  }
  if (APP_ENV !== 'production') {
    throw new Error(`Refusing to run outside production config. APP_ENV=${APP_ENV}.`);
  }
  const dbName = new URL(DATABASE_URL).pathname.replace(/^\//u, '');
  if (dbName !== 'swe_dev') {
    throw new Error(`Refusing to run against database "${dbName}". Expected swe_dev.`);
  }
}

function parseAccounts(): AccountSeed[] {
  const csv = readFileSync(join(preparedRoot, 'accounts.csv'), 'utf8').replace(/^\uFEFF/u, '');
  const [headerLine, ...lines] = csv.trim().split(/\r?\n/u);
  if (headerLine === undefined) throw new Error('accounts.csv is empty.');
  const headers = headerLine.split(',');
  const index = (name: string): number => {
    const found = headers.indexOf(name);
    if (found < 0) throw new Error(`accounts.csv missing ${name}.`);
    return found;
  };
  const accountIdIndex = index('account_id');
  const openIdIndex = index('open_id');
  const nicknameIndex = index('nickname');
  const emailIndex = index('email');
  const emailVerifiedAtIndex = index('email_verified_at');
  const statusIndex = index('status');
  const avatarRelativePathIndex = index('avatar_relative_path');
  const availableBalanceIndex = index('available_balance_cents');

  return lines.map((line) => {
    const columns = line.split(',');
    const status = columns[statusIndex] === 'banned' ? 'banned' : 'active';
    return {
      accountId: required(columns[accountIdIndex], line),
      openId: required(columns[openIdIndex], line),
      nickname: required(columns[nicknameIndex], line),
      email: required(columns[emailIndex], line),
      emailVerifiedAt: new Date(required(columns[emailVerifiedAtIndex], line)),
      status,
      avatarRelativePath: required(columns[avatarRelativePathIndex], line),
      availableBalanceCents: Number(required(columns[availableBalanceIndex], line)),
    };
  });
}

function parseItems(): ItemSeed[] {
  return readJsonLines<Record<string, unknown>>(join(preparedRoot, 'items.jsonl')).map((row) => ({
    itemKey: readStringField(row, 'item_key'),
    sellerAccountId: readStringField(row, 'seller_account_id'),
    name: readStringField(row, 'name'),
    category: readStringField(row, 'category'),
    condition: readCondition(row['condition']),
    price: readStringField(row, 'price'),
    description: readStringField(row, 'description'),
    tradeLocations: readStringArray(row['trade_locations']),
    status: readItemStatus(row['status']),
    imageRelativePath: readStringField(row, 'image_relative_path'),
    imageSha256: readStringField(row, 'image_sha256'),
    ...(typeof row['recognition_confidence'] === 'number'
      ? { recognitionConfidence: row['recognition_confidence'] }
      : {}),
    ...((): { recognitionWarnings?: string[] } => {
      const warnings = readOptionalStringArray(row['recognition_warnings']);
      return warnings === undefined ? {} : { recognitionWarnings: warnings };
    })(),
  }));
}

function parseImageEmbeddings(): Map<string, ImageEmbeddingSeed> {
  const rows = readJsonLines<ImageEmbeddingSeed>(join(preparedRoot, 'image_embeddings.jsonl'));
  return new Map(rows.map((row) => [row.image_relative_path, row]));
}

function readJsonLines<T>(path: string): T[] {
  return readFileSync(path, 'utf8')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

function required(value: string | undefined, row: string): string {
  if (value === undefined || value.length === 0) {
    throw new Error(`Invalid CSV row: ${row}`);
  }
  return value;
}

function readStringField(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`items.jsonl missing ${field}.`);
  }
  return value;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error('Expected string array.');
  }
  return value;
}

function readOptionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  return readStringArray(value);
}

function readCondition(value: unknown): ItemSeed['condition'] {
  if (
    value === 'brand_new' ||
    value === 'like_new' ||
    value === 'lightly_used' ||
    value === 'visibly_used' ||
    value === 'defective'
  ) {
    return value;
  }
  throw new Error(`Invalid item condition: ${String(value)}`);
}

function readItemStatus(value: unknown): ItemSeed['status'] {
  if (
    value === 'pending_review' ||
    value === 'on_sale' ||
    value === 'reserved' ||
    value === 'trading' ||
    value === 'sold' ||
    value === 'off_shelf' ||
    value === 'rejected'
  ) {
    return value;
  }
  throw new Error(`Invalid item status: ${String(value)}`);
}

function amountToCents(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(value);
  if (match === null) throw new Error(`Invalid amount: ${value}`);
  const yuan = Number(match[1]);
  const cents = Number((match[2] ?? '').padEnd(2, '0'));
  return yuan * 100 + cents;
}

function mimeForPath(path: string): string {
  switch (extname(path).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      throw new Error(`Unsupported image extension: ${path}`);
  }
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    default:
      return '.bin';
  }
}

function storageKeyFor(relativePath: string, mime: string): string {
  const normalized = relativePath.replace(/^images\//u, '').replace(/[^a-zA-Z0-9._/-]/gu, '_');
  const digest = createHash('sha256').update(relativePath).digest('hex').slice(0, 16);
  return `${cosConfig.prefix}${seedPrefix}/${digest}/${normalized}${extensionForMime(mime)}`;
}

function publicUrl(storageKey: string): string {
  return `${cosConfig.publicBaseUrl}/${storageKey.split('/').map(encodeURIComponent).join('/')}`;
}

async function uploadObject(
  storageKey: string,
  bytes: Buffer,
  mime: string,
): Promise<string | null> {
  if (!shouldUploadImages) return null;
  const result = (await cosClient.putObject({
    Bucket: cosConfig.bucket,
    Region: cosConfig.region,
    Key: storageKey,
    Body: bytes,
    ContentType: mime,
    CacheControl: `public, max-age=${String(IMAGE_STORAGE_CONFIG.cacheMaxAgeSeconds)}, immutable`,
    StorageClass: cosConfig.storageClass,
  })) as { ETag?: string; headers?: Record<string, string | undefined> };
  return normalizeEtag(result.ETag ?? result.headers?.['etag'] ?? null);
}

function normalizeEtag(value: string | null): string | null {
  if (value === null || value.trim().length === 0) return null;
  return value.trim();
}

async function truncateBusinessTables(): Promise<void> {
  const existingRows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `;
  const existing = new Set(existingRows.map((row) => row.table_name));
  const toTruncate = tablesToTruncate.filter((table) => existing.has(table));
  const quotedTables = toTruncate.map((table) => `"${table}"`).join(', ');
  if (quotedTables.length === 0) return;
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE`);
}

async function createImageRow(
  uploaderId: number,
  relativePath: string,
  purpose: string,
): Promise<ImportedImage> {
  const absolutePath = join(seedRoot, relativePath);
  const bytes = readFileSync(absolutePath);
  const mime = mimeForPath(absolutePath);
  const storageKey = storageKeyFor(relativePath, mime);
  const etag = await uploadObject(storageKey, bytes, mime);
  const url = publicUrl(storageKey);
  await prisma.imageUploadGrant.create({
    data: {
      userId: uploaderId,
      storageKey,
      mime,
      size: bytes.byteLength,
      purpose,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      confirmedAt: new Date(),
    },
  });
  const image = await prisma.image.create({
    data: {
      uploaderId,
      mime,
      size: bytes.byteLength,
      storageKey,
      url,
      etag,
    },
    select: { id: true },
  });
  return { imageId: image.id, storageKey, url, size: bytes.byteLength, mime, etag };
}

async function importImageEmbedding(input: {
  itemId: number;
  imageId: number;
  seed: ImageEmbeddingSeed;
}): Promise<void> {
  if (!shouldImportImageEmbeddings || input.seed.dimensions !== 512) return;
  const vectorLiteral = `[${input.seed.embedding.join(',')}]`;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "ItemImageEmbedding" ("itemId", "imageId", "embedding", "modelProfile", "modelSha256", "createdAt", "updatedAt")
     VALUES ($1, $2, $3::vector, $4, $5, NOW(), NOW())
     ON CONFLICT ("itemId", "modelProfile", "modelSha256")
     DO UPDATE SET "imageId" = EXCLUDED."imageId", "embedding" = EXCLUDED."embedding", "updatedAt" = NOW()`,
    input.itemId,
    input.imageId,
    vectorLiteral,
    input.seed.model_profile,
    input.seed.model_sha256,
  );
}

async function createDemoOrders(
  users: Map<string, number>,
  items: { itemId: number; sellerId: number; price: number }[],
): Promise<void> {
  if (!shouldCreateDemoOrders) return;
  const userIds = [...users.values()];
  const selected = items.slice(0, 10);
  const scenarios = [
    'pending_payment',
    'pending_payment',
    'escrowed',
    'escrowed',
    'shipped',
    'shipped',
    'completed',
    'completed',
    'refunded',
    'refunded',
  ] as const;

  for (const [index, scenario] of scenarios.entries()) {
    const item = selected[index];
    if (item === undefined) continue;
    const buyerId = userIds.find((id) => id !== item.sellerId);
    if (buyerId === undefined) throw new Error('No buyer available for demo order.');
    const amount = item.price;

    if (scenario === 'pending_payment') {
      await prisma.item.update({ where: { id: item.itemId }, data: { status: 'reserved' } });
      await prisma.order.create({
        data: {
          buyerId,
          sellerId: item.sellerId,
          itemId: item.itemId,
          status: 'pending_payment',
          priceAtOrder: amount,
          handoverMethod: 'self_pickup',
          handoverLocation: '东校区主楼门口',
          remark: '演示订单：待付款',
        },
      });
      continue;
    }

    const paidAt = new Date();
    const orderStatus = scenario === 'shipped' ? 'shipped' : scenario;
    const order = await prisma.order.create({
      data: {
        buyerId,
        sellerId: item.sellerId,
        itemId: item.itemId,
        status: orderStatus,
        paidAt,
        paymentTxnId: `SEED-PAY-${String(index + 1).padStart(2, '0')}`,
        priceAtOrder: amount,
        shippedAt: scenario === 'shipped' || scenario === 'completed' ? paidAt : null,
        shippingMethod:
          scenario === 'shipped' || scenario === 'completed' ? 'offline_handover' : null,
        shippingLocation:
          scenario === 'shipped' || scenario === 'completed' ? '西校区图书馆门口' : null,
        endReason: scenario === 'refunded' ? 'seed_demo_refund' : null,
        refundedAt: scenario === 'refunded' ? paidAt : null,
      },
      select: { id: true },
    });

    await prisma.wallet.update({
      where: { userId: buyerId },
      data: { availableBalance: { decrement: amount } },
    });
    const buyerWallet = await prisma.wallet.findUniqueOrThrow({
      where: { userId: buyerId },
      select: { availableBalance: true },
    });
    await prisma.walletTransaction.create({
      data: {
        walletUserId: buyerId,
        orderId: order.id,
        type: 'payment_hold',
        amount,
        balanceAfter: buyerWallet.availableBalance,
        reason: `种子订单 #${String(order.id)} 付款托管`,
      },
    });

    const escrowStatus =
      scenario === 'completed' ? 'released' : scenario === 'refunded' ? 'refunded' : 'held';
    await prisma.escrowAccount.create({
      data: {
        orderId: order.id,
        buyerId,
        sellerId: item.sellerId,
        amount,
        status: escrowStatus,
      },
    });

    if (scenario === 'completed') {
      await prisma.wallet.update({
        where: { userId: item.sellerId },
        data: { availableBalance: { increment: amount } },
      });
      const sellerWallet = await prisma.wallet.findUniqueOrThrow({
        where: { userId: item.sellerId },
        select: { availableBalance: true },
      });
      await prisma.walletTransaction.create({
        data: {
          walletUserId: item.sellerId,
          orderId: order.id,
          type: 'settlement',
          amount,
          balanceAfter: sellerWallet.availableBalance,
          reason: `种子订单 #${String(order.id)} 结算`,
        },
      });
      await prisma.item.update({ where: { id: item.itemId }, data: { status: 'sold' } });
      continue;
    }

    if (scenario === 'refunded') {
      await prisma.wallet.update({
        where: { userId: buyerId },
        data: { availableBalance: { increment: amount } },
      });
      const refundedWallet = await prisma.wallet.findUniqueOrThrow({
        where: { userId: buyerId },
        select: { availableBalance: true },
      });
      await prisma.walletTransaction.create({
        data: {
          walletUserId: buyerId,
          orderId: order.id,
          type: 'refund',
          amount,
          balanceAfter: refundedWallet.availableBalance,
          reason: `种子订单 #${String(order.id)} 退款`,
        },
      });
      await prisma.item.update({ where: { id: item.itemId }, data: { status: 'on_sale' } });
      continue;
    }

    await prisma.item.update({ where: { id: item.itemId }, data: { status: 'trading' } });
  }
}

async function main(): Promise<void> {
  requireConfirmation();
  const accounts = parseAccounts();
  const items = parseItems();
  const embeddings = parseImageEmbeddings();
  if (accounts.length !== 20) throw new Error(`Expected 20 accounts, got ${accounts.length}.`);
  if (items.length !== 300) throw new Error(`Expected 300 items, got ${items.length}.`);

  const adminsBefore = await prisma.admin.findMany({
    orderBy: { id: 'asc' },
    select: { id: true, username: true },
  });
  if (adminsBefore.length === 0) throw new Error('No Admin rows found; refusing to seed.');
  const reviewerAdminId = adminsBefore[0]!.id;
  console.log(JSON.stringify({ phase: 'precheck', dryRun, adminsBefore }, null, 2));
  if (dryRun) return;

  await truncateBusinessTables();

  const accountToUserId = new Map<string, number>();
  for (const account of accounts) {
    const user = await prisma.user.create({
      data: {
        openId: account.openId,
        nickname: account.nickname,
        email: account.email,
        emailVerifiedAt: account.emailVerifiedAt,
        status: account.status,
        wallet: {
          create: {
            availableBalance: Number.isSafeInteger(account.availableBalanceCents)
              ? account.availableBalanceCents
              : DEMO_WALLET_INITIAL_BALANCE,
            frozenBalance: 0,
            status: 'active',
          },
        },
      },
      select: { id: true },
    });
    accountToUserId.set(account.accountId, user.id);
  }

  for (const account of accounts) {
    const userId = accountToUserId.get(account.accountId);
    if (userId === undefined) throw new Error(`Missing user for ${account.accountId}.`);
    const avatar = await createImageRow(userId, account.avatarRelativePath, 'profile_avatar');
    await prisma.user.update({ where: { id: userId }, data: { avatarImageId: avatar.imageId } });
  }

  const categories = [...new Set(items.map((item) => item.category))].sort();
  for (const [index, category] of categories.entries()) {
    await prisma.category.create({ data: { name: category, sortOrder: index + 1 } });
  }
  for (const keyword of ['违禁品', '假冒证件', '刷单', '现金交易']) {
    await prisma.bannedKeyword.create({ data: { keyword } });
  }

  const createdItems: { itemId: number; sellerId: number; price: number }[] = [];
  for (const item of items) {
    const sellerId = accountToUserId.get(item.sellerAccountId);
    if (sellerId === undefined) throw new Error(`Missing seller ${item.sellerAccountId}.`);
    const image = await createImageRow(sellerId, item.imageRelativePath, 'default');
    const price = amountToCents(item.price);
    const created = await prisma.item.create({
      data: {
        sellerId,
        name: item.name,
        category: item.category,
        condition: item.condition,
        price,
        description: item.description,
        tradeLocations: item.tradeLocations,
        imageIds: [image.imageId],
        templateFields: {
          object_type: item.name,
          source_image_sha256: item.imageSha256,
          recognition_confidence: item.recognitionConfidence ?? null,
          recognition_warnings: item.recognitionWarnings ?? [],
        } satisfies Prisma.InputJsonValue,
        reviewedByAdminId: reviewerAdminId,
        status: item.status,
      },
      select: { id: true },
    });
    createdItems.push({ itemId: created.id, sellerId, price });
    const embedding = embeddings.get(item.imageRelativePath);
    if (embedding !== undefined) {
      await importImageEmbedding({ itemId: created.id, imageId: image.imageId, seed: embedding });
    }
  }

  await createDemoOrders(accountToUserId, createdItems);

  const counts = {
    admins: await prisma.admin.count(),
    users: await prisma.user.count(),
    wallets: await prisma.wallet.count(),
    images: await prisma.image.count(),
    items: await prisma.item.count(),
    orders: await prisma.order.count(),
    escrows: await prisma.escrowAccount.count(),
    walletTransactions: await prisma.walletTransaction.count(),
    imageSearchTasks: await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count FROM "ImageSearchTask"
    `,
    itemImageEmbeddings: await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count FROM "ItemImageEmbedding"
    `,
  };
  const adminsAfter = await prisma.admin.findMany({
    orderBy: { id: 'asc' },
    select: { id: true, username: true },
  });
  console.log(
    JSON.stringify(
      {
        phase: 'done',
        adminsBefore,
        adminsAfter,
        counts: {
          ...counts,
          imageSearchTasks: Number(counts.imageSearchTasks[0]?.count ?? 0n),
          itemImageEmbeddings: Number(counts.itemImageEmbeddings[0]?.count ?? 0n),
        },
      },
      null,
      2,
    ),
  );
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
