import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

export { Prisma } from "@/generated/prisma/client";
export type { PrismaClient } from "@/generated/prisma/client";

/**
 * Singleton Prisma client (docs/05 §8). Satu pool per proses.
 * DATABASE_URL dibaca dari environment; tidak pernah dicetak.
 */
const globalForDb = globalThis as unknown as { __absenPrisma?: PrismaClient };

export function createPrismaClient(connectionString: string): PrismaClient {
  const adapter = new PrismaPg({ connectionString, max: 10 });
  return new PrismaClient({ adapter, log: ["error"] });
}

export function db(): PrismaClient {
  if (!globalForDb.__absenPrisma) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL belum dikonfigurasi.");
    globalForDb.__absenPrisma = createPrismaClient(url);
  }
  return globalForDb.__absenPrisma;
}

/** Hanya untuk pengujian: ganti client global (mis. ke DB uji). */
export function setDbForTesting(client: PrismaClient | undefined): void {
  globalForDb.__absenPrisma = client;
}
