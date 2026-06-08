import { randomUUID } from 'node:crypto';

import cosSdk from 'cos-nodejs-sdk-v5';

import { APP_ENV, IMAGE_STORAGE_CONFIG } from '../../../config/env';

interface StoredObject {
  storageKey: string;
  url: string;
  etag: string | null;
}

const memoryObjects = new Map<string, Uint8Array>();

const cosConfig = IMAGE_STORAGE_CONFIG.storage.cos;

const cosClient =
  APP_ENV === 'test'
    ? null
    : new cosSdk({
        SecretId: cosConfig.secretId,
        SecretKey: cosConfig.secretKey,
      });

export async function putImageObject(input: {
  uploaderId: number;
  mime: string;
  bytes: Uint8Array;
}): Promise<StoredObject> {
  const storageKey = buildStorageKey(input.uploaderId, input.mime);
  const url = buildPublicUrl(storageKey);

  if (APP_ENV === 'test') {
    memoryObjects.set(storageKey, input.bytes);
    return { storageKey, url, etag: `"test-${storageKey}"` };
  }

  if (cosClient === null) {
    throw new Error('COS client is not initialized.');
  }

  const result = await retryCosOperation(
    async () =>
      cosClient.putObject({
        Bucket: cosConfig.bucket,
        Region: cosConfig.region,
        Key: storageKey,
        Body: Buffer.from(input.bytes),
        ContentLength: input.bytes.byteLength,
        ContentType: input.mime,
        CacheControl: `public, max-age=${String(IMAGE_STORAGE_CONFIG.cacheMaxAgeSeconds)}, immutable`,
        StorageClass: cosConfig.storageClass,
      }) as Promise<{ ETag?: string }>,
  );

  return {
    storageKey,
    url,
    etag: result.ETag ?? null,
  };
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

function buildStorageKey(uploaderId: number, mime: string): string {
  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return `${cosConfig.prefix}${year}/${month}/${day}/user-${String(uploaderId)}/${randomUUID()}${extensionForMime(mime)}`;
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
