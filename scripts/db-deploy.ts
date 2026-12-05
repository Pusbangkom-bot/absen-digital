/**
 * TD-M8-30 — Migrasi terkendali (pengganti `prisma migrate deploy` mentah).
 *   npm run db:migrate:status                         → status HANYA BACA (tanpa proses anak)
 *   npm run db:deploy                                 → tanpa migrasi tertunda: tidak ada perubahan;
 *                                                       DB sintetis sekali pakai: deploy langsung
 *   npm run db:deploy -- --persetujuan var/ops/x.json → absen_dev / DB UAT: wajib persetujuan terverifikasi
 * Target = DATABASE_URL (setelah .env). Aturan lengkap: `scripts/lib/db-deploy-plan.ts`, docs/operasional/PANDUAN_OPERASIONAL.md §5.
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { DbGuardError, readLocalClusterId, redactSecrets } from "./lib/db-guard";
import { realDeployDeps, runDeploy } from "./lib/db-deploy-plan";
import { connectTarget } from "./reset-test-db";

const root = process.cwd();
const deps = realDeployDeps(
  root,
  connectTarget,
  (args, env, cwd) => {
    execFileSync(process.execPath, [...args], { env: { ...env } as unknown as NodeJS.ProcessEnv, cwd, stdio: "inherit", shell: false });
  },
  () => readLocalClusterId(root),
);

runDeploy(process.argv.slice(2), deps)
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(err instanceof DbGuardError ? err.message : `Migrasi terkendali gagal: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    process.exit(1);
  });
