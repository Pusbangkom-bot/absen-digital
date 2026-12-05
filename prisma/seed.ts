/**
 * Seed M1 — sengaja minimal dan idempoten.
 * - Tidak ada kredensial administrator (dibuat dengan `npm run admin:password`, DEC-071).
 * - Tidak ada data pegawai, unit penyelenggara, atau kategori: daftar resmi menunggu OD-11 / OD-01.
 * Seed hanya mencatat event audit sistem agar jejak inisialisasi terlihat.
 */
import "dotenv/config";
import { createPrismaClient } from "../src/shared/db";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL belum dikonfigurasi.");
  const prisma = createPrismaClient(url);
  try {
    const exists = await prisma.auditLog.findFirst({ where: { action: "system.seed.m1" } });
    if (!exists) await prisma.auditLog.create({ data: { actorKind: "SYSTEM", action: "system.seed.m1", changes: { note: "Seed M1 tanpa data pegawai/kredensial" } } });
    console.warn("✔ Seed M1 selesai (tanpa data pegawai & tanpa kredensial).");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
