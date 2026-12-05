import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { expect, request as pwRequest, test } from "@playwright/test";
import { BASE, PASS, SHOTS, USER, expectOnLogin, loginApi, loginUi, resetRateLimits, revokeAllSessionsDb, sessionCookie, withDb } from "./helpers";

test.beforeEach(async () => {
  await resetRateLimits();
});

test.describe("Halaman login", () => {
  test("tampil dalam Bahasa Indonesia dengan identitas aplikasi", async ({ page }) => {
    await page.goto("/masuk");
    await expect(page).toHaveTitle("Masuk · Absen Digital");
    await expect(page.locator("html")).toHaveAttribute("lang", "id");
    await expect(page.getByText("Pusbangkom SDM Legislatif").first()).toBeVisible();
    await expect(page.getByLabel("Username")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
    // Tidak ada registrasi, SSO, Google, lupa password via email, atau pemilihan peran.
    const text = (await page.locator("body").innerText()).toLowerCase();
    for (const banned of ["daftar akun", "google", "sso", "pilih peran", "kirim email"]) expect(text).not.toContain(banned);
    await page.screenshot({ path: path.join(SHOTS, "01-login-light.png"), fullPage: true });
  });

  test("M1.1 (DEC-084): headline dipertahankan, paragraf deskripsi dihapus, tanpa pesan logout pada kunjungan biasa", async ({ page }) => {
    await page.goto("/masuk");
    await expect(page.getByText("Administrasi kehadiran yang tertib dan terdokumentasi.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Masuk", level: 1 })).toBeVisible();
    const text = await page.locator("body").innerText();
    expect(text).not.toContain("tanda tangan elektronik peserta, dan dokumen daftar hadir resmi dalam satu tempat");
    expect(text).not.toMatch(/npm run|admin:password/);
    await expect(page.getByRole("status")).toHaveCount(0);
    expect(text).not.toContain("Anda telah keluar");
  });

  test("validasi input & tampil/sembunyikan password", async ({ page }) => {
    await page.goto("/masuk");
    await page.getByRole("button", { name: "Masuk" }).click();
    await expect(page.getByText("Username wajib diisi.")).toBeVisible();
    await page.getByLabel("Username").fill("siapa");
    await page.getByRole("button", { name: "Masuk" }).click();
    await expect(page.getByText("Password wajib diisi.")).toBeVisible();
    const pw = page.getByLabel("Password", { exact: true });
    await pw.fill("rahasia-uji");
    await page.getByRole("button", { name: "Tampilkan password" }).click();
    await expect(pw).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Sembunyikan password" }).click();
    await expect(pw).toHaveAttribute("type", "password");
  });

  test("login gagal menampilkan pesan generik tanpa detail sensitif", async ({ page }) => {
    await loginUi(page, USER, "password-yang-salah-sekali");
    const alert = page.locator("#login-error");
    await expect(alert).toHaveText("Username atau password tidak sesuai.");
    await expect(page).toHaveURL(/\/masuk/);
    await page.screenshot({ path: path.join(SHOTS, "02-login-error.png"), fullPage: true });
  });

  test("login berhasil → dashboard; cookie sesi HttpOnly + SameSite=Lax, tanpa Max-Age", async ({ page }) => {
    await loginUi(page);
    await expect(page).toHaveURL(`${BASE}/`);
    await expect(page.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
    const c = await sessionCookie(page);
    expect(c).toBeDefined();
    expect(c!.httpOnly).toBe(true);
    expect(c!.sameSite).toBe("Lax");
    expect(c!.expires).toBe(-1); // cookie sesi peramban (tanpa Remember Me)
    expect(c!.value).not.toContain(PASS);
    expect(await page.evaluate(() => document.cookie)).not.toContain("ad_sess");
  });
});

test.describe("Rate limiting login", () => {
  test("6× password salah → 429 dengan Retry-After", async ({ request }) => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await request.post("/api/auth/login", { data: { username: "penguji_ratelimit", password: `salah-${i}` }, headers: { Origin: BASE } });
      statuses.push(r.status());
      if (r.status() === 429) expect(Number(r.headers()["retry-after"])).toBeGreaterThan(0);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  test("UI menampilkan pesan blokir", async ({ page }) => {
    for (let i = 0; i < 5; i++) await page.request.post("/api/auth/login", { data: { username: "penguji_ui", password: `x-${i}` }, headers: { Origin: BASE } });
    await loginUi(page, "penguji_ui", "x-terakhir");
    await expect(page.locator("#login-error")).toContainText("Terlalu banyak percobaan masuk");
  });
});

test.describe("Otorisasi server-side", () => {
  test("halaman admin tanpa sesi dialihkan ke /masuk", async ({ page }) => {
    for (const p of ["/", "/pengaturan"]) {
      await page.goto(p);
      await expectOnLogin(page);
    }
  });

  test("cookie palsu/dimodifikasi ditolak (halaman & API)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await loginUi(page);
    await expect(page).toHaveURL(`${BASE}/`);
    const real = (await sessionCookie(page))!;
    for (const value of ["admin", (real.value[0] === "A" ? "B" : "A") + real.value.slice(1)]) {
      const ctx2 = await browser.newContext();
      await ctx2.addCookies([{ name: "ad_sess", value, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }]);
      const p2 = await ctx2.newPage();
      await p2.goto("/");
      await expectOnLogin(p2);
      const api = await p2.request.get("/api/admin/session");
      expect(api.status()).toBe(401);
      await ctx2.close();
    }
    await ctx.close();
  });

  test("enumerasi seluruh route /api/admin/** tanpa sesi → 401", async () => {
    const root = path.join(process.cwd(), "src", "app", "api", "admin");
    const routes: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const full = path.join(dir, f);
        if (statSync(full).isDirectory()) walk(full);
        else if (f === "route.ts") routes.push("/api/admin/" + path.relative(root, dir).replace(/\\/g, "/"));
      }
    };
    walk(root);
    expect(routes.length).toBeGreaterThanOrEqual(3);
    const anon = await pwRequest.newContext({ baseURL: BASE });
    for (const r of routes) {
      const url = r.replace(/\/$/, "");
      const g = await anon.get(url);
      const p = await anon.post(url, { headers: { Origin: BASE } });
      expect.soft([url, g.status()]).toEqual([url, g.status() === 405 ? 405 : 401]);
      expect.soft([url, p.status()]).toEqual([url, p.status() === 405 ? 405 : 401]);
      expect([g.status(), p.status()]).not.toContain(200);
    }
    // Logout juga wajib sesi.
    expect((await anon.post("/api/auth/logout", { headers: { Origin: BASE } })).status()).toBe(401);
    await anon.dispose();
  });

  test("tidak ada halaman/route manajemen pengguna atau registrasi", async ({ request }) => {
    for (const p of ["/pengguna", "/users", "/register", "/daftar", "/api/admin/users", "/api/auth/register"]) {
      const r = await request.get(p, { maxRedirects: 0 });
      expect([404, 307, 308]).toContain(r.status());
    }
  });
});

test.describe("CSRF & Origin", () => {
  test("mutasi tanpa token CSRF → 403; Origin asing → 403", async ({ playwright }) => {
    const ctx = await playwright.request.newContext({ baseURL: BASE });
    expect((await loginApi(ctx)).status()).toBe(200);
    const noCsrf = await ctx.post("/api/auth/logout", { headers: { Origin: BASE } });
    expect(noCsrf.status()).toBe(403);
    expect((await noCsrf.json()).error.code).toBe("CSRF_FAILED");
    const foreign = await ctx.post("/api/admin/sessions/revoke-all", { headers: { Origin: "http://penyerang.test", "X-CSRF-Token": "apa-saja" } });
    expect(foreign.status()).toBe(403);
    const loginForeign = await ctx.post("/api/auth/login", { data: { username: USER, password: PASS }, headers: { Origin: "http://penyerang.test" } });
    expect(loginForeign.status()).toBe(403);
    // Sesi masih valid (mutasi ditolak tidak berdampak).
    expect((await ctx.get("/api/admin/session")).status()).toBe(200);
    await ctx.dispose();
  });
});

test.describe("Sesi multi-perangkat, logout, pencabutan", () => {
  test("dua perangkat aktif; logout A tidak memengaruhi B; 'Keluarkan semua' mencabut semua", async ({ browser }) => {
    await revokeAllSessionsDb(); // mulai dari kondisi tanpa sesi aktif dari uji lain
    const a = await browser.newContext();
    const b = await browser.newContext();
    const pa = await a.newPage();
    const pb = await b.newPage();
    await loginUi(pa);
    await loginUi(pb);
    await expect(pa).toHaveURL(`${BASE}/`);
    await expect(pb).toHaveURL(`${BASE}/`);
    // M1.1 (DEC-086): informasi sesi hanya di Pengaturan, tidak di Dashboard.
    await expect(pb.getByTestId("active-session-count")).toHaveCount(0);
    await pb.goto("/pengaturan");
    await expect(pb.getByTestId("active-session-count")).toHaveText("2");

    await pa.getByRole("button", { name: "Keluar" }).click();
    await expect(pa.getByRole("status")).toHaveText("Anda telah keluar dari perangkat ini.");
    // Pesan logout hanya sekali: parameter dibersihkan dari URL; muat ulang tidak menampilkannya lagi.
    await expect(pa).toHaveURL(`${BASE}/masuk`);
    await pa.reload();
    await expectOnLogin(pa);
    await expect(pa.getByRole("status")).toHaveCount(0);
    await pb.reload();
    await expect(pb.getByRole("heading", { name: "Pengaturan", level: 1 })).toBeVisible();

    // Login lagi di A, lalu B mengeluarkan semua perangkat.
    await loginUi(pa);
    await expect(pa).toHaveURL(`${BASE}/`);
    await pb.goto("/pengaturan");
    await pb.getByRole("button", { name: "Keluarkan semua" }).click();
    await expect(pb.getByRole("alertdialog")).toBeVisible();
    await pb.screenshot({ path: path.join(SHOTS, "09-pengaturan-konfirmasi-keluarkan-semua.png") });
    await pb.getByRole("button", { name: "Ya, keluarkan semua" }).click();
    await expect(pb.getByRole("status")).toHaveText("Semua perangkat telah dikeluarkan. Silakan masuk kembali.");
    expect((await pa.request.get("/api/admin/session")).status()).toBe(401);
    await pa.reload();
    await expectOnLogin(pa);
    await a.close();
    await b.close();
  });
});

test.describe("Kedaluwarsa sesi (DEC-072)", () => {
  async function latestSessionId() {
    return withDb(async (c) => (await c.query<{ id: string }>('SELECT id FROM "admin_session" WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1')).rows[0]!.id);
  }

  test("idle timeout: sesi melewati idle → dialihkan ke login dengan pesan", async ({ page }) => {
    await loginUi(page);
    await expect(page).toHaveURL(`${BASE}/`);
    const id = await latestSessionId();
    await withDb((c) => c.query(`UPDATE "admin_session" SET idle_expires_at = now() - interval '1 second' WHERE id = $1`, [id]));
    await page.goto("/pengaturan");
    await expectOnLogin(page);
    await expect(page.getByRole("status")).toHaveText("Sesi Anda telah berakhir. Silakan masuk kembali.");
  });

  test("masa maksimal 12 jam: sesi melewati batas absolut ditolak walau baru aktif", async ({ page }) => {
    await loginUi(page);
    const id = await latestSessionId();
    await withDb((c) =>
      c.query(
        `UPDATE "admin_session" SET created_at = now() - interval '12 hours 1 minute', absolute_expires_at = now() - interval '1 minute', idle_expires_at = now() - interval '1 minute' WHERE id = $1`,
        [id],
      ),
    );
    expect((await page.request.get("/api/admin/session")).status()).toBe(401);
  });

  test("request latar belakang tidak memperpanjang idle; navigasi pengguna memperpanjang", async ({ page }) => {
    await loginUi(page);
    const id = await latestSessionId();
    await withDb((c) =>
      c.query(`UPDATE "admin_session" SET last_seen_at = now() - interval '10 minutes', idle_expires_at = now() + interval '20 minutes' WHERE id = $1`, [id]),
    );
    const before = await withDb(async (c) => (await c.query<{ t: Date }>('SELECT idle_expires_at AS t FROM "admin_session" WHERE id = $1', [id])).rows[0]!.t);
    const bg = await page.request.get("/api/admin/session", { headers: { "X-Absen-Background": "1" } });
    expect(bg.status()).toBe(200);
    const afterBg = await withDb(async (c) => (await c.query<{ t: Date }>('SELECT idle_expires_at AS t FROM "admin_session" WHERE id = $1', [id])).rows[0]!.t);
    expect(afterBg.getTime()).toBe(before.getTime());
    await page.goto("/pengaturan");
    const afterNav = await withDb(async (c) => (await c.query<{ t: Date }>('SELECT idle_expires_at AS t FROM "admin_session" WHERE id = $1', [id])).rows[0]!.t);
    expect(afterNav.getTime()).toBeGreaterThan(before.getTime() + 9 * 60_000);
  });
});

test.describe("Header keamanan", () => {
  test("CSP ber-nonce, anti-framing, no-referrer, nosniff, tanpa X-Powered-By", async ({ request }) => {
    const r = await request.get("/masuk");
    const h = r.headers();
    expect(h["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"]).not.toContain("unsafe-eval");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-powered-by"]).toBeUndefined();
    expect(h["x-request-id"]).toMatch(/[0-9a-f-]{36}/);
  });

  test("tidak ada pelanggaran CSP di konsol saat login & navigasi", async ({ page }) => {
    const violations: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
    });
    await loginUi(page);
    await expect(page).toHaveURL(`${BASE}/`);
    await page.getByRole("link", { name: "Pengaturan" }).click();
    await expect(page.getByRole("heading", { name: "Pengaturan", level: 1 })).toBeVisible();
    expect(violations).toEqual([]);
  });
});
