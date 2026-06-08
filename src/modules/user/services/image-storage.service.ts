import { createHash, createHmac, randomUUID } from 'node:crypto';

import cosSdk from 'cos-nodejs-sdk-v5';

import { APP_ENV, IMAGE_STORAGE_CONFIG } from '../../../config/env';

export interface PostObjectPolicy {
  upload_url: string;
  method: 'POST';
  storageKey: string;
  formFields: Record<string, string>;
  expiresAt: Date;
}

export interface HeadObjectMetadata {
  storageKey: string;
  mime: string;
  size: number;
  etag: string | null;
  url: string;
}

const memoryObjects = new Map<
  string,
  { bytes: Uint8Array; mime: string; etag: string | null; cacheControl?: string }
>();

const cosConfig = IMAGE_STORAGE_CONFIG.storage.cos;
const cacheControl = `public, max-age=${String(IMAGE_STORAGE_CONFIG.cacheMaxAgeSeconds)}, immutable`;

const cosClient =
  APP_ENV === 'test'
    ? null
    : new cosSdk({
        SecretId: cosConfig.secretId,
        SecretKey: cosConfig.secretKey,
      });

export function createPostObjectPolicy(input: {
  uploaderId: number;
  mime: string;
}): PostObjectPolicy {
  const storageKey = buildStorageKey(input.uploaderId, input.mime);
  const expiresAt = new Date(Date.now() + cosConfig.uploadPolicyTtlSeconds * 1000);
  const startSeconds = Math.floor(Date.now() / 1000);
  const endSeconds = Math.floor(expiresAt.getTime() / 1000);
  const signTime = `${String(startSeconds)};${String(endSeconds)}`;
  const policy = {
    expiration: expiresAt.toISOString(),
    conditions: [
      { key: storageKey },
      { 'q-sign-algorithm': 'sha1' },
      { 'q-ak': cosConfig.secretId },
      { 'q-sign-time': signTime },
      { 'Content-Type': input.mime },
      { 'Cache-Control': cacheControl },
      { 'x-cos-storage-class': cosConfig.storageClass },
      { 'x-cos-forbid-overwrite': 'true' },
      ['content-length-range', 1, IMAGE_STORAGE_CONFIG.maxBytes],
    ],
  };
  const policyText = JSON.stringify(policy);
  const encodedPolicy = Buffer.from(policyText).toString('base64');
  const signKey = hmacSha1(cosConfig.secretKey, signTime);
  const stringToSign = sha1(policyText);
  const signature = hmacSha1(signKey, stringToSign);

  return {
    upload_url: buildUploadUrl(),
    method: 'POST',
    storageKey,
    expiresAt,
    formFields: {
      key: storageKey,
      policy: encodedPolicy,
      // COS PostObject policy signing requires sha1 fields; this is a provider constraint.
      'q-sign-algorithm': 'sha1',
      'q-ak': cosConfig.secretId,
      'q-key-time': signTime,
      'q-sign-time': signTime,
      'q-signature': signature,
      'Content-Type': input.mime,
      'Cache-Control': cacheControl,
      'x-cos-storage-class': cosConfig.storageClass,
      'x-cos-forbid-overwrite': 'true',
    },
  };
}

export async function headImageObject(storageKey: string): Promise<HeadObjectMetadata | null> {
  const url = buildPublicUrl(storageKey);

  if (APP_ENV === 'test') {
    const stored = memoryObjects.get(storageKey);
    if (stored === undefined) {
      return null;
    }
    return {
      storageKey,
      mime: stored.mime,
      size: stored.bytes.byteLength,
      etag: stored.etag,
      url,
    };
  }

  if (cosClient === null) {
    throw new Error('COS client is not initialized.');
  }

  try {
    const result = (await retryCosOperation(() =>
      cosClient.headObject({
        Bucket: cosConfig.bucket,
        Region: cosConfig.region,
        Key: storageKey,
      }),
    )) as { headers?: Record<string, string | number | undefined>; ETag?: string };
    const headers = result.headers ?? {};
    return {
      storageKey,
      mime: String(headers['content-type'] ?? ''),
      size: Number(headers['content-length'] ?? 0),
      etag: normalizeEtag(headers['etag'] ?? result.ETag ?? null),
      url,
    };
  } catch (err) {
    if (isCosNotFound(err)) {
      return null;
    }
    throw err;
  }
}

export async function deleteImageObjects(storageKeys: string[]): Promise<Set<string>> {
  if (storageKeys.length === 0) {
    return new Set<string>();
  }

  if (APP_ENV === 'test') {
    for (const storageKey of storageKeys) {
      memoryObjects.delete(storageKey);
    }
    return new Set(storageKeys);
  }

  if (cosClient === null) {
    throw new Error('COS client is not initialized.');
  }

  const result = await retryCosOperation(async () =>
    cosClient.deleteMultipleObject({
      Bucket: cosConfig.bucket,
      Region: cosConfig.region,
      Objects: storageKeys.map((storageKey) => ({ Key: storageKey })),
      Quiet: false,
    }),
  );

  return new Set(result.Deleted.map((entry) => entry.Key));
}

export function buildPublicUrl(storageKey: string): string {
  return `${cosConfig.publicBaseUrl}/${encodeURIComponentObjectKey(storageKey)}`;
}

export function putTestUploadedObject(input: {
  storageKey: string;
  bytes: Uint8Array;
  mime: string;
  etag?: string | null;
}): void {
  if (APP_ENV !== 'test') {
    throw new Error('__putTestUploadedObject is test-only.');
  }
  memoryObjects.set(input.storageKey, {
    bytes: input.bytes,
    mime: input.mime,
    etag: input.etag ?? `"test-${input.storageKey}"`,
    cacheControl,
  });
}

function buildStorageKey(uploaderId: number, mime: string): string {
  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return `${cosConfig.prefix}${year}/${month}/${day}/user-${String(uploaderId)}/${randomUUID()}${extensionForMime(mime)}`;
}

function buildUploadUrl(): string {
  return `https://${cosConfig.bucket}.cos.${cosConfig.region}.myqcloud.com`;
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

function sha1(value: string): string {
  return createHash('sha1').update(value).digest('hex');
}

function hmacSha1(key: string, value: string): string {
  return createHmac('sha1', key).update(value).digest('hex');
}

function normalizeEtag(etag: unknown): string | null {
  return typeof etag === 'string' && etag.length > 0 ? etag : null;
}

function isCosNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const maybeError = err as { statusCode?: unknown; code?: unknown };
  return maybeError.statusCode === 404 || maybeError.code === 'NoSuchKey';
}

function encodeURIComponentObjectKey(storageKey: string): string {
  return storageKey.split('/').map(encodeURIComponent).join('/');
}

async function retryCosOperation<T>(operation: () => Promise<T>): Promise<T> {
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await Bun.sleep(100 * 2 ** (attempt - 1));
      }
    }
  }

  throw lastError;
}
