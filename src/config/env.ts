import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

export type AppEnv = 'development' | 'test' | 'production';

export interface DevAuthConfig {
  enabled: boolean;
}

export interface GlmEmbeddingConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  defaultDimensions: 256 | 512 | 1024 | 2048;
  timeoutMs: number;
  mockEnabled: boolean;
}

type CosStorageClass =
  | 'STANDARD'
  | 'STANDARD_IA'
  | 'ARCHIVE'
  | 'DEEP_ARCHIVE'
  | 'INTELLIGENT_TIERING'
  | 'MAZ_STANDARD'
  | 'MAZ_STANDARD_IA'
  | 'MAZ_INTELLIGENT_TIERING';

interface AppConfig {
  appEnv: AppEnv;
  configPath: string;
  admin: {
    first: {
      username: string;
      password: string;
    };
  };
  auth: {
    jwt: {
      secret: string;
      expiresIn: string;
      issuer: string;
      audience: string;
    };
  };
  database: {
    url: string;
  };
  wechat: {
    appId: string;
    secret: string;
    code2SessionUrl: string;
    mockEnabled: boolean;
  };
  email: {
    mockEnabled: boolean;
    service: {
      baseUrl: string;
      sharedSecret: string;
      loginPath: string;
      sendVerificationPath: string;
      requestTimeoutMs: number;
    };
  };
  emailVerification: {
    allowedPattern: string;
  };
  altcha: {
    enabled: boolean;
    hmacSignatureSecret: string;
    hmacKeySignatureSecret: string;
    webviewBaseUrl: string;
    sessionTtlSeconds: number;
    proofTtlSeconds: number;
    cost: number;
    counterMin: number;
    counterMax: number;
    maxEntries: number;
    perUserMinuteLimit: number;
  };
  image: {
    maxBytes: number;
    allowedMimes: string[];
    cacheMaxAgeSeconds: number;
    storage: {
      provider: 'cos';
      cos: {
        bucket: string;
        region: string;
        secretId: string;
        secretKey: string;
        prefix: string;
        publicBaseUrl: string;
        storageClass: CosStorageClass;
        uploadPolicyTtlSeconds: number;
        orphanRetentionHours: number;
        orphanCleanupIntervalHours: number;
        orphanCleanupBatchSize: number;
      };
    };
  };
  imageSearch: {
    enabled: boolean;
    modelProfile: string;
    modelSha256: string;
    syncWaitTimeoutMs: number;
    pollIntervalMs: number;
    topK: number;
  };
  devAuth: DevAuthConfig;
  logger: {
    level: string;
  };
  glmEmbedding: GlmEmbeddingConfig;
}

type ConfigRecord = Record<string, unknown>;

const DEFAULT_APP_ENV: AppEnv = 'development';
const VALID_APP_ENVS = new Set<AppEnv>(['development', 'test', 'production']);

export const APP_ENV: AppEnv = readAppEnv();
export const APP_CONFIG: AppConfig = loadAppConfig(APP_ENV);

// 商品文本向量维度固定为 1024，与 pgvector 表定义一致
if (APP_CONFIG.glmEmbedding.defaultDimensions !== 1024) {
  throw new Error(
    'Invalid backend config: glmEmbedding.defaultDimensions must be 1024. ' +
      'Item text embeddings use vector(1024); changing dimensions requires a new migration and full rebuild.',
  );
}

// devAuth.enabled is now controlled solely by the config file.
// No longer blocked in production — the config file is the single source of truth.

export const FIRST_ADMIN = APP_CONFIG.admin.first;

export const AUTH_JWT_CONFIG = APP_CONFIG.auth.jwt;

export const DATABASE_URL = APP_CONFIG.database.url;

export const WECHAT_MINI_PROGRAM_CONFIG = APP_CONFIG.wechat;

export const EMAIL_SENDER_CONFIG = APP_CONFIG.email;

export const EMAIL_VERIFICATION_CONFIG = APP_CONFIG.emailVerification;

export const ALTCHA_CONFIG = APP_CONFIG.altcha;

export const IMAGE_STORAGE_CONFIG = APP_CONFIG.image;

export const IMAGE_SEARCH_CONFIG = APP_CONFIG.imageSearch;

export const DEV_AUTH_CONFIG = APP_CONFIG.devAuth;

export const LOGGER_CONFIG = APP_CONFIG.logger;

export const GLM_EMBEDDING_CONFIG = APP_CONFIG.glmEmbedding;

function readAppEnv(): AppEnv {
  const rawValue = process.env['APP_ENV'];
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return DEFAULT_APP_ENV;
  }

  const normalized = rawValue.trim().toLowerCase();
  if (VALID_APP_ENVS.has(normalized as AppEnv)) {
    return normalized as AppEnv;
  }

  throw new Error(`Invalid APP_ENV "${rawValue}". Expected one of: development, test, production.`);
}

function loadAppConfig(appEnv: AppEnv): AppConfig {
  const configPath = resolveConfigPath(appEnv);
  if (!existsSync(configPath)) {
    throw new Error(
      `Missing backend config file: ${configPath}. Set APP_ENV or create config/config.${appEnv}.yaml from config/config.example.yaml.`,
    );
  }

  const parsedConfig = parse(readFileSync(configPath, 'utf8')) as unknown;
  const root = readObject(parsedConfig, 'config');

  const admin = readObject(root['admin'], 'admin');
  const adminFirst = readObject(admin['first'], 'admin.first');
  const auth = readObject(root['auth'], 'auth');
  const authJwt = readObject(auth['jwt'], 'auth.jwt');
  const database = readObject(root['database'], 'database');
  const wechat = readObject(root['wechat'], 'wechat');
  const email = readObject(root['email'], 'email');
  const emailService = readObject(email['service'], 'email.service');
  const emailVerification = readObject(root['emailVerification'], 'emailVerification');
  const altcha = readObject(root['altcha'], 'altcha');
  const image = readObject(root['image'], 'image');
  const imageSearch = readObject(root['imageSearch'], 'imageSearch');
  const logger = readObject(root['logger'], 'logger');
  const devAuth = readObject(root['devAuth'], 'devAuth');
  const glmEmbedding = readObject(root['glmEmbedding'], 'glmEmbedding');

  return {
    appEnv,
    configPath,
    admin: {
      first: {
        username: readNonEmptyString(adminFirst['username'], 'admin.first.username'),
        password: readNonEmptyString(adminFirst['password'], 'admin.first.password'),
      },
    },
    auth: {
      jwt: {
        secret: readNonEmptyString(authJwt['secret'], 'auth.jwt.secret'),
        expiresIn: readNonEmptyString(authJwt['expiresIn'], 'auth.jwt.expiresIn'),
        issuer: readNonEmptyString(authJwt['issuer'], 'auth.jwt.issuer'),
        audience: readNonEmptyString(authJwt['audience'], 'auth.jwt.audience'),
      },
    },
    database: {
      url: readNonEmptyString(database['url'], 'database.url'),
    },
    wechat: {
      appId: readString(wechat['appId'], 'wechat.appId'),
      secret: readString(wechat['secret'], 'wechat.secret'),
      code2SessionUrl: readNonEmptyString(wechat['code2SessionUrl'], 'wechat.code2SessionUrl'),
      mockEnabled: readBoolean(wechat['mockEnabled'], 'wechat.mockEnabled'),
    },
    email: readEmailConfig(email, emailService),
    emailVerification: {
      allowedPattern: readNonEmptyString(
        emailVerification['allowedPattern'],
        'emailVerification.allowedPattern',
      ),
    },
    altcha: readAltchaConfig(altcha),
    image: readImageConfig(image),
    imageSearch: readImageSearchConfig(imageSearch),
    devAuth: {
      enabled: readBoolean(devAuth['enabled'], 'devAuth.enabled'),
    },
    logger: {
      level: readNonEmptyString(logger['level'], 'logger.level'),
    },
    glmEmbedding: readGlmEmbeddingConfig(glmEmbedding),
  };
}

function readEmailConfig(email: ConfigRecord, emailService: ConfigRecord): AppConfig['email'] {
  const mockEnabled = readBoolean(email['mockEnabled'], 'email.mockEnabled');
  const service = {
    baseUrl: readString(emailService['baseUrl'], 'email.service.baseUrl'),
    sharedSecret: readString(emailService['sharedSecret'], 'email.service.sharedSecret'),
    loginPath: readNonEmptyString(emailService['loginPath'], 'email.service.loginPath'),
    sendVerificationPath: readNonEmptyString(
      emailService['sendVerificationPath'],
      'email.service.sendVerificationPath',
    ),
    requestTimeoutMs: readPositiveInteger(
      emailService['requestTimeoutMs'],
      'email.service.requestTimeoutMs',
    ),
  };

  if (!service.loginPath.startsWith('/')) {
    throw new Error('Invalid backend config: email.service.loginPath must start with "/".');
  }
  if (!service.sendVerificationPath.startsWith('/')) {
    throw new Error(
      'Invalid backend config: email.service.sendVerificationPath must start with "/".',
    );
  }

  if (!mockEnabled) {
    assertValidUrl(service.baseUrl, 'email.service.baseUrl');
    if (service.sharedSecret.trim().length === 0) {
      throw new Error('Invalid backend config: email.service.sharedSecret must not be empty.');
    }
  }

  return { mockEnabled, service };
}

function readAltchaConfig(altcha: ConfigRecord): AppConfig['altcha'] {
  const webviewBaseUrl = readNonEmptyString(altcha['webviewBaseUrl'], 'altcha.webviewBaseUrl');
  assertValidUrl(webviewBaseUrl, 'altcha.webviewBaseUrl');
  const counterMin = readPositiveInteger(altcha['counterMin'], 'altcha.counterMin');
  const counterMax = readPositiveInteger(altcha['counterMax'], 'altcha.counterMax');
  if (counterMax < counterMin) {
    throw new Error('Invalid backend config: altcha.counterMax must be >= altcha.counterMin.');
  }

  return {
    enabled: readBoolean(altcha['enabled'], 'altcha.enabled'),
    hmacSignatureSecret: readNonEmptyString(
      altcha['hmacSignatureSecret'],
      'altcha.hmacSignatureSecret',
    ),
    hmacKeySignatureSecret: readNonEmptyString(
      altcha['hmacKeySignatureSecret'],
      'altcha.hmacKeySignatureSecret',
    ),
    webviewBaseUrl: webviewBaseUrl.replace(/\/?$/, '/'),
    sessionTtlSeconds: readPositiveInteger(altcha['sessionTtlSeconds'], 'altcha.sessionTtlSeconds'),
    proofTtlSeconds: readPositiveInteger(altcha['proofTtlSeconds'], 'altcha.proofTtlSeconds'),
    cost: readPositiveInteger(altcha['cost'], 'altcha.cost'),
    counterMin,
    counterMax,
    maxEntries: readPositiveInteger(altcha['maxEntries'], 'altcha.maxEntries'),
    perUserMinuteLimit: readPositiveInteger(
      altcha['perUserMinuteLimit'],
      'altcha.perUserMinuteLimit',
    ),
  };
}

function readImageConfig(image: ConfigRecord): AppConfig['image'] {
  const storage = readObject(image['storage'], 'image.storage');
  const provider = readNonEmptyString(storage['provider'], 'image.storage.provider');
  if (provider !== 'cos') {
    throw new Error('Invalid backend config: image.storage.provider must be "cos".');
  }

  const cos = readObject(storage['cos'], 'image.storage.cos');
  const prefix = normalizeCosPrefix(readNonEmptyString(cos['prefix'], 'image.storage.cos.prefix'));
  const publicBaseUrl = readNonEmptyString(cos['publicBaseUrl'], 'image.storage.cos.publicBaseUrl');
  assertValidUrl(publicBaseUrl, 'image.storage.cos.publicBaseUrl');

  const orphanCleanupBatchSize = readPositiveInteger(
    cos['orphanCleanupBatchSize'],
    'image.storage.cos.orphanCleanupBatchSize',
  );
  if (orphanCleanupBatchSize > 1000) {
    throw new Error(
      'Invalid backend config: image.storage.cos.orphanCleanupBatchSize must be <= 1000.',
    );
  }

  return {
    maxBytes: readPositiveInteger(image['maxBytes'], 'image.maxBytes'),
    allowedMimes: readStringArray(image['allowedMimes'], 'image.allowedMimes'),
    cacheMaxAgeSeconds: readPositiveInteger(
      image['cacheMaxAgeSeconds'],
      'image.cacheMaxAgeSeconds',
    ),
    storage: {
      provider: 'cos',
      cos: {
        bucket: readNonEmptyString(cos['bucket'], 'image.storage.cos.bucket'),
        region: readNonEmptyString(cos['region'], 'image.storage.cos.region'),
        secretId: readNonEmptyString(cos['secretId'], 'image.storage.cos.secretId'),
        secretKey: readNonEmptyString(cos['secretKey'], 'image.storage.cos.secretKey'),
        prefix,
        publicBaseUrl: publicBaseUrl.replace(/\/+$/, ''),
        storageClass: readCosStorageClass(cos['storageClass']),
        uploadPolicyTtlSeconds: readPositiveInteger(
          cos['uploadPolicyTtlSeconds'],
          'image.storage.cos.uploadPolicyTtlSeconds',
        ),
        orphanRetentionHours: readPositiveInteger(
          cos['orphanRetentionHours'],
          'image.storage.cos.orphanRetentionHours',
        ),
        orphanCleanupIntervalHours: readPositiveInteger(
          cos['orphanCleanupIntervalHours'],
          'image.storage.cos.orphanCleanupIntervalHours',
        ),
        orphanCleanupBatchSize,
      },
    },
  };
}

function readImageSearchConfig(imageSearch: ConfigRecord): AppConfig['imageSearch'] {
  return {
    enabled: readBoolean(imageSearch['enabled'], 'imageSearch.enabled'),
    modelProfile: readNonEmptyString(imageSearch['modelProfile'], 'imageSearch.modelProfile'),
    modelSha256: readNonEmptyString(imageSearch['modelSha256'], 'imageSearch.modelSha256'),
    syncWaitTimeoutMs: readPositiveInteger(
      imageSearch['syncWaitTimeoutMs'],
      'imageSearch.syncWaitTimeoutMs',
    ),
    pollIntervalMs: readPositiveInteger(
      imageSearch['pollIntervalMs'],
      'imageSearch.pollIntervalMs',
    ),
    topK: readPositiveInteger(imageSearch['topK'], 'imageSearch.topK'),
  };
}

function readGlmEmbeddingConfig(glmEmbedding: ConfigRecord): GlmEmbeddingConfig {
  return {
    enabled: readBoolean(glmEmbedding['enabled'], 'glmEmbedding.enabled'),
    apiKey: readString(glmEmbedding['apiKey'], 'glmEmbedding.apiKey'),
    baseUrl: readNonEmptyString(glmEmbedding['baseUrl'], 'glmEmbedding.baseUrl'),
    defaultModel: readNonEmptyString(glmEmbedding['defaultModel'], 'glmEmbedding.defaultModel'),
    defaultDimensions: readGlmEmbeddingDimensions(glmEmbedding['defaultDimensions']),
    timeoutMs: readPositiveInteger(glmEmbedding['timeoutMs'], 'glmEmbedding.timeoutMs'),
    mockEnabled: readBoolean(glmEmbedding['mockEnabled'], 'glmEmbedding.mockEnabled'),
  };
}

function readGlmEmbeddingDimensions(value: unknown): 256 | 512 | 1024 | 2048 {
  const dim = readPositiveInteger(value, 'glmEmbedding.defaultDimensions');
  if (![256, 512, 1024, 2048].includes(dim)) {
    throw new Error(
      'Invalid backend config: glmEmbedding.defaultDimensions must be 256, 512, 1024, or 2048.',
    );
  }
  return dim as 256 | 512 | 1024 | 2048;
}

function normalizeCosPrefix(prefix: string): string {
  if (prefix.startsWith('/') || prefix.startsWith('\\')) {
    throw new Error(
      'Invalid backend config: image.storage.cos.prefix must not start with "/" or "\\".',
    );
  }
  const normalizedPrefix = prefix.replace(/\\/g, '/').replace(/\/+/g, '/');
  return normalizedPrefix.endsWith('/') ? normalizedPrefix : `${normalizedPrefix}/`;
}

function readCosStorageClass(value: unknown): CosStorageClass {
  const storageClass = readNonEmptyString(value, 'image.storage.cos.storageClass');
  const allowed = new Set<CosStorageClass>([
    'STANDARD',
    'STANDARD_IA',
    'ARCHIVE',
    'DEEP_ARCHIVE',
    'INTELLIGENT_TIERING',
    'MAZ_STANDARD',
    'MAZ_STANDARD_IA',
    'MAZ_INTELLIGENT_TIERING',
  ]);
  if (!allowed.has(storageClass as CosStorageClass)) {
    throw new Error('Invalid backend config: image.storage.cos.storageClass is unsupported.');
  }
  return storageClass as CosStorageClass;
}

function resolveConfigPath(appEnv: AppEnv): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return resolve(currentDir, '../../config', `config.${appEnv}.yaml`);
}

function readObject(value: unknown, path: string): ConfigRecord {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as ConfigRecord;
  }
  throw new Error(`Invalid backend config: ${path} must be an object.`);
}

function readString(value: unknown, path: string): string {
  if (typeof value === 'string') {
    return value;
  }
  throw new Error(`Invalid backend config: ${path} must be a string.`);
}

function readNonEmptyString(value: unknown, path: string): string {
  const text = readString(value, path);
  if (text.trim().length === 0) {
    throw new Error(`Invalid backend config: ${path} must not be empty.`);
  }
  return text;
}

function readBoolean(value: unknown, path: string): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  throw new Error(`Invalid backend config: ${path} must be a boolean.`);
}

function readPositiveInteger(value: unknown, path: string): number {
  if (Number.isInteger(value) && typeof value === 'number' && value > 0) {
    return value;
  }
  throw new Error(`Invalid backend config: ${path} must be a positive integer.`);
}

function readStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid backend config: ${path} must be a string array.`);
  }

  return value.map((entry, index) => readNonEmptyString(entry, `${path}[${String(index)}]`));
}

function assertValidUrl(value: string, path: string): void {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('unsupported protocol');
    }
  } catch {
    throw new Error(`Invalid backend config: ${path} must be an http(s) URL.`);
  }
}
