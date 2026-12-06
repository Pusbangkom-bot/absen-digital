import { randomBytes } from "node:crypto";
import { config as loadEnv } from "dotenv";
import { defineConfig, devices } from "@playwright/test";

loadEnv({ quiet: true });

/**
 * E2E terhadap BUILD PRODUKSI lokal (`next start`) dengan database uji (absen_test).
 * Kredensial admin SINTETIS dibangkitkan acak per eksekusi (tidak pernah dicetak / disimpan).
 * Jalankan `npm run build` terlebih dahulu.
 */
process.env.E2E_ADMIN_USERNAME ??= "admin_e2e";
process.env.E2E_ADMIN_PASSWORD ??= `e2e-${randomBytes(16).toString("base64url")}-Sintetis`;

// Port dapat diganti (E2E_PORT) agar tidak bentrok dengan server lokal yang sedang dipakai PO.
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE = `http://localhost:${PORT}`;
process.env.E2E_BASE_URL = BASE;

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "var/test-artifacts/e2e/results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"], ["html", { outputFolder: "var/test-artifacts/e2e/report", open: "never" }]],
  use: {
    baseURL: BASE,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "desktop-chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `npx tsx tests/e2e/prepare-server.ts && npx next start --port ${PORT}`,
    url: `${BASE}/masuk`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
      APP_BASE_URL: BASE,
      ENABLE_PDF_POC: "1",
      NEXT_TELEMETRY_DISABLED: "1",
      ...(process.env.NEXT_DIST_DIR ? { NEXT_DIST_DIR: process.env.NEXT_DIST_DIR } : {}),
      ...(process.env.PDF_ENGINE ? { PDF_ENGINE: process.env.PDF_ENGINE } : {}),
      E2E_ADMIN_USERNAME: process.env.E2E_ADMIN_USERNAME,
      E2E_ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD,
    },
  },
});
