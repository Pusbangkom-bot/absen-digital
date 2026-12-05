import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Client } from "pg";

export const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
export const USER = process.env.E2E_ADMIN_USERNAME!;
export const PASS = process.env.E2E_ADMIN_PASSWORD!;
/** Bukti visual regresi (sejak M5 di folder M5). Screenshot M1–M4 dipertahankan sebagai riwayat dan tidak ditimpa. */
export const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi");
mkdirSync(SHOTS, { recursive: true });

export async function loginUi(page: Page, user = USER, pass = PASS) {
  await page.goto("/masuk");
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await page.getByRole("button", { name: "Masuk" }).click();
  // Untuk kredensial benar, tunggu sampai sesi benar-benar terbentuk (dashboard tampil).
  if (user === USER && pass === PASS) await expect(page.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
}

export async function revokeAllSessionsDb() {
  await withDb((c) => c.query(`UPDATE "admin_session" SET revoked_at = now(), revoke_reason = 'TEST_RESET' WHERE revoked_at IS NULL`));
}

export async function loginApi(request: APIRequestContext, user = USER, pass = PASS) {
  return request.post("/api/auth/login", { data: { username: user, password: pass }, headers: { Origin: BASE } });
}

export async function withDb<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function sessionCookie(page: Page) {
  const cookies = await page.context().cookies();
  return cookies.find((c) => c.name === "ad_sess");
}

export async function expectOnLogin(page: Page) {
  await expect(page).toHaveURL(/\/masuk/);
  await expect(page.getByRole("heading", { name: "Masuk" })).toBeVisible();
}

export async function resetRateLimits() {
  await withDb((c) => c.query('DELETE FROM "rate_limit_bucket"'));
}
