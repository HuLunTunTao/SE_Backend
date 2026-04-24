// Prisma singleton client.
//
// Bun's --watch can re-run modules during hot reloads. Caching the Prisma
// client on globalThis prevents leaking Postgres connections in development.

import { PrismaPg } from '@prisma/adapter-pg';
import { DATABASE_URL } from '../config/env';
import { PrismaClient } from './schema/client';

declare global {
  var prismaClient: PrismaClient | undefined;
}

function createPrismaClient(): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: DATABASE_URL,
    }),
  });
}

export const prisma: PrismaClient = globalThis.prismaClient ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalThis.prismaClient = prisma;
}
