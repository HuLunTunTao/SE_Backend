// Prisma 单例客户端。
//
// Bun 的 --watch 会重新执行模块，若直接 `new PrismaClient()` 会在每次热重载时累积连接，
// 最终耗尽 Postgres 连接池。用 globalThis 缓存避免这个问题。
//
// TODO: 实现要点
// 1) import { PrismaClient } from './schema'（schema.prisma 的 output 指向这里）
// 2) declare global { var __prismaClient: PrismaClient | undefined }
// 3) export const prisma = globalThis.__prismaClient ?? new PrismaClient()
// 4) 非 production 时把实例挂回 globalThis.__prismaClient
// 5) 如果要在启动时日志里打印"DB connected"，可以 await prisma.$connect() 但一般让 lazy

// 骨架占位：把 prisma 的真实类型改为 `import('./schema').PrismaClient` 即可。
export const prisma: unknown = (function createPrismaSingleton(): unknown {
  // TODO
  throw new Error('unimplemented');
})();

