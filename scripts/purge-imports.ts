/**
 * Membersihkan staging pratinjau impor yang kedaluwarsa (data pribadi sementara).
 * Pembersihan juga berjalan otomatis pada setiap permintaan impor; skrip ini untuk operasi/jadwal.
 *   npm run master:purge-imports
 */
import "dotenv/config";
import { purgeExpiredImports } from "../src/modules/master-data/application/import-service";
import { db } from "../src/shared/db";

purgeExpiredImports(new Date())
  .then((n) => console.warn(`Pratinjau impor kedaluwarsa dibersihkan: ${n}`))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Pembersihan gagal.");
    process.exitCode = 1;
  })
  .finally(() => db().$disconnect());
