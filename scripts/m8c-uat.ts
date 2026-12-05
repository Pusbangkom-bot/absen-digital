/**
 * M8 Closeout §2/§9 — Instance UAT M8 TERPISAH (data 100 % SINTETIS). Tidak menyentuh absen_dev, server :3100, atau `.next`.
 *   npx tsx scripts/m8c-uat.ts setup  --konfirmasi-reset=absen_m8uat_test  → buat (bila belum ada) & isi DB UAT, akun acak
 *   npx tsx scripts/m8c-uat.ts reseed --konfirmasi-reset=absen_m8uat_test  → kosongkan & isi ulang DB UAT
 * TD-M8-30: DB UAT DIPERTAHANKAN — kedua perintah mengosongkan DB sehingga WAJIB konfirmasi nama eksak di atas
 * (tanpa itu pengaman `scripts/lib/db-guard.ts` menolak sebelum koneksi; tidak ada jalur via env).
 * Kredensial UAT acak ditulis ke `var/uat/AKUN-UAT.txt` (gitignored; TIDAK dicetak ke konsol/log).
 * Server: `scripts/uat/Mulai-UAT-M8.cmd` (build `.next-uat`, http://127.0.0.1:3101 — hanya perangkat ini).
 */
import "dotenv/config";
import pg from "pg";

const DB = "absen_m8uat_test";
const base = new URL(process.env.TEST_DATABASE_URL ?? "");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Menolak: DB UAT harus lokal.");
const uatUrl = new URL(base.toString());
uatUrl.pathname = `/${DB}`;
process.env.DATABASE_URL = uatUrl.toString();
process.env.TEST_DATABASE_URL = uatUrl.toString();
process.env.APP_BASE_URL = "http://127.0.0.1:3101";


async function ensureDb() {
  const admin = new URL(base.toString());
  admin.pathname = "/postgres";
  const c = new pg.Client({ connectionString: admin.toString() });
  await c.connect();
  const exists = (await c.query("select 1 from pg_database where datname = $1", [DB])).rowCount;
  if (!exists) await c.query(`CREATE DATABASE "${DB}"`);
  await c.end();
}

async function seed() {
  const { resetTestDatabase } = await import("./reset-test-db");
  await resetTestDatabase({ uatConfirmation }); // TD-M8-30: allowlist eksak + konfirmasi nama + identitas koneksi
  const { populateSynthetic } = await import("./lib/synthetic-seed");
  await populateSynthetic({
    withFinalization: true,
    credentialFile: "var/uat/AKUN-UAT.txt",
    baseUrl: "http://127.0.0.1:3101",
    credentialNote: "Akun UAT M8 (DATA SINTETIS — bukan akun operasional)\r\nGanti kapan saja: `npx tsx scripts/m8c-uat.ts reseed --konfirmasi-reset=absen_m8uat_test` (data UAT diisi ulang).",
  });
  console.warn("✔ DB UAT sintetis siap (absen_m8uat_test). Kredensial: var/uat/AKUN-UAT.txt");
}

const cmd = process.argv[2];
const CONFIRM_PREFIX = "--konfirmasi-reset=";
const uatConfirmation = process.argv.slice(3).find((a) => a.startsWith(CONFIRM_PREFIX))?.slice(CONFIRM_PREFIX.length);
(async () => {
  if (cmd === "setup" || cmd === "reseed") {
    await ensureDb();
    await seed();
    const { closeRenderer } = await import("../src/modules/documents/infrastructure/chromium-renderer");
    await closeRenderer();
    process.exit(0);
  }
  console.error("Perintah: setup | reseed  --konfirmasi-reset=absen_m8uat_test");
  process.exit(2);
})().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
