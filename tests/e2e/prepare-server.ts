/**
 * Dijalankan sebelum `next start` pada E2E: reset DB uji dari nol lalu buat akun admin
 * dengan kredensial SINTETIS dari environment (dibangkitkan acak oleh playwright.config.ts).
 */
import { resetTestDatabase } from "../../scripts/reset-test-db";
import { setAdminCredentials } from "../../src/modules/auth";
import { db } from "../../src/shared/db";

async function main() {
  await resetTestDatabase();
  const u = process.env.E2E_ADMIN_USERNAME;
  const p = process.env.E2E_ADMIN_PASSWORD;
  if (!u || !p) throw new Error("Kredensial E2E sintetis tidak tersedia.");
  await setAdminCredentials(u, p);
  await db().$disconnect();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
