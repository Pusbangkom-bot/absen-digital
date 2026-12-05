/**
 * E2E M5 — Monitoring Center, monitoring per sesi/matriks, Lainnya, detail identitas, salin daftar, Smart Polling,
 * Hapus Kegiatan, bantuan tanda tangan. DATA SINTETIS (DB uji). Screenshot: docs/milestones/M5/screenshots/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m5");
const AXE_OUT = path.join(process.cwd(), "var", "test-artifacts", "a11y");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(AXE_OUT, { recursive: true });
const shot = async (page: Page, name: string, fullPage = true) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  // Tunggu transisi tema/animasi selesai (bukti visual pada keadaan stabil).
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
};

type Seed = {
  training: { id: string; peserta: string; sessions: Record<string, string>; entries: Record<string, string>; late: string };
  meeting: { id: string; umum: string; sessions: Record<string, string> };
  draft: { id: string };
  empty: { id: string; peserta: string };
};
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m5.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}
async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  writeFileSync(path.join(AXE_OUT, `m5-${label}.json`), JSON.stringify({ label, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })), passes: r.passes.length }, null, 2));
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
}
async function noBodyOverflow(page: Page) {
  // Layout shell beranimasi saat viewport berubah — ukur pada keadaan stabil.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { timeout: 5_000 }).toBeLessThanOrEqual(0);
}

test.describe.configure({ mode: "serial" });

test.describe("M5 Monitoring & Hapus Kegiatan", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("Monitoring Center: KPI nyata, sesi dibuka lebih dulu, filter & reset, terang/gelap, 1280/1024/768/390/360", async ({ page }) => {
    await loginUi(page);
    await page.goto("/monitoring");
    await expect(page.getByRole("heading", { name: "Monitoring Center", level: 1 })).toBeVisible();
    await expect(page.getByTestId("kpi-ongoing")).toContainText("2");
    await expect(page.getByTestId("kpi-open")).toContainText("6"); // 2 sesi × 2 form pelatihan + 2 hari rapat (dibuka manual)
    await expect(page.getByTestId("mc-row").first()).toContainText("Pelatihan Microsoft Office Lanjutan");
    await expect(page.getByTestId("freshness")).toContainText("Pembaruan otomatis setiap 15 detik");
    await shot(page, "01-monitoring-center-light.png");
    await axe(page, "center-light");
    await page.getByTestId("mc-search").fill("tidak ada yang cocok");
    await expect(page.getByText("Tidak ada kegiatan yang cocok")).toBeVisible();
    await shot(page, "02-monitoring-center-filter-kosong.png");
    await page.getByTestId("mc-reset").click();
    await expect(page.getByTestId("mc-row")).toHaveCount(4);
    await page.getByTestId("mc-status").selectOption("AKTIF");
    await expect(page.getByTestId("mc-row")).toHaveCount(2);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Monitoring Center", level: 1 })).toBeVisible();
    await shot(page, "03-monitoring-center-dark.png");
    await axe(page, "center-dark");
    for (const w of [1280, 1024, 768, 390, 360]) {
      await page.setViewportSize({ width: w, height: 900 });
      await noBodyOverflow(page);
      if (w === 1024) await shot(page, "04-monitoring-center-1024.png");
      if (w === 360) await shot(page, "05-monitoring-center-360.png");
    }
  });

  test("Per Sesi: R/H/B/P, peserta tambahan, filter tidak mengubah statistik, detail NIP on demand, salin semua yang belum mengisi", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.training.id}?tab=monitoring`);
    await expect(page.getByTestId("monitoring-panel")).toBeVisible();
    await expect(page.getByTestId("m-R")).toHaveText("31");
    await expect(page.getByTestId("m-H")).toHaveText("27");
    await expect(page.getByTestId("m-B")).toHaveText("4");
    await expect(page.getByTestId("m-P")).toHaveText("87,1%");
    await expect(page.getByTestId("person-row").first()).toBeVisible();
    // Tidak ada NIP di HTML daftar.
    expect(await page.content()).not.toMatch(/1990\d{2}012099031\d{3}/);
    await shot(page, "06-per-sesi-light.png");
    await axe(page, "per-sesi-light");
    await page.getByTestId("mon-filter").getByRole("button", { name: /Belum/ }).click();
    await expect(page.getByTestId("person-row")).toHaveCount(4);
    await expect(page.getByTestId("person-row").filter({ hasText: "Peserta Tambahan Setelah Publikasi" })).toBeVisible();
    await expect(page.getByTestId("m-R")).toHaveText("31");
    await page.getByTestId("copy-missing").click();
    await expect(page.getByTestId("copy-status")).toContainText("4 nama disalin");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain("Mohon kepada peserta berikut untuk melengkapi daftar hadir.");
    expect(clip).toContain("Sesi: Microsoft Word Lanjutan — Senin, 7 Desember 2026, 08.00–10.15 WIB");
    expect(clip.split("\n").filter((l) => /^\d+\. /.test(l))).toHaveLength(4);
    expect(clip).not.toMatch(/\d{6,}|http/);
    await page.getByTestId("person-row").first().getByRole("button", { name: /Detail/ }).click();
    await expect(page.getByTestId("identity-dialog")).toBeVisible();
    await expect(page.getByTestId("detail-nip")).toBeVisible();
    await shot(page, "07-detail-identitas-nip-fiktif.png", false);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("identity-dialog")).toHaveCount(0);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByTestId("mon-filter").getByRole("button", { name: /Semua/ }).click();
    await shot(page, "08-per-sesi-dark.png");
    await axe(page, "per-sesi-dark");
    await page.setViewportSize({ width: 360, height: 800 });
    await noBodyOverflow(page);
    await shot(page, "09-per-sesi-360.png");
  });

  test("Matriks: kolom sesi bertahap, pengajar tidak ditugaskan, footer seluruh roster, keyboard", async ({ page }) => {
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.training.id}?tab=monitoring`);
    await page.getByTestId("mon-mode").getByRole("button", { name: "Matriks" }).click();
    await expect(page.getByTestId("matrix-row").first()).toBeVisible();
    await expect(page.getByTestId("matrix-footer").first()).toHaveText("27/31");
    // M8 Final Recovery: jumlah kolom per kelompok mengikuti lebar layar (bukan tetap 6).
    await expect(page.getByTestId("matrix-range")).toHaveText(/^Sesi 1–[4-8] dari 10$/);
    await shot(page, "10-matriks-peserta-light.png");
    await axe(page, "matriks-light");
    await page.getByTestId("mon-form").getByRole("button", { name: "Pengajar" }).click();
    await expect(page.locator('[data-status="TIDAK_DITUGASKAN"]').first()).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "11-matriks-pengajar-tidak-ditugaskan-dark.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await noBodyOverflow(page);
    await shot(page, "12-matriks-390.png");
  });

  test("Lainnya: section terpisah, flag cocok master & kemungkinan duplikat, total catatan", async ({ page }) => {
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.meeting.id}?tab=monitoring`);
    await expect(page.getByTestId("others-section")).toBeVisible();
    await expect(page.getByTestId("other-row")).toHaveCount(3);
    await expect(page.getByTestId("others-section")).toContainText("NIP cocok dengan master");
    await expect(page.getByTestId("others-section")).toContainText("Kemungkinan duplikat");
    await expect(page.getByTestId("m-A")).toContainText("Tambahan (Lainnya): 3");
    await expect(page.getByTestId("m-P")).toHaveText("93,3%");
    await shot(page, "13-lainnya-flags-light.png");
    await axe(page, "lainnya");
  });

  test("Smart Polling: interval berurutan, header background (idle tidak diperpanjang), berhenti saat tab tersembunyi, banner gagal & pulih", async ({ page }) => {
    await loginUi(page);
    await page.clock.install();
    const polls: Array<{ bg: string | null; t: number }> = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/admin/monitoring")) polls.push({ bg: r.headers()["x-absen-background"] ?? null, t: Date.now() });
    });
    await page.goto("/monitoring");
    await expect(page.getByTestId("mc-row").first()).toBeVisible();
    const before = await withDb(async (c) => (await c.query(`SELECT max(last_seen_at) AS t FROM admin_session WHERE revoked_at IS NULL`)).rows[0].t as Date);
    // Timer berurutan: jadwal berikutnya dibuat SETELAH respons diterima.
    const tick = async () => {
      const resp = page.waitForResponse((r) => r.url().includes("/api/admin/monitoring"));
      await page.clock.runFor(15_500);
      await resp;
      await page.waitForTimeout(200);
    };
    await tick();
    expect(polls.length).toBe(1);
    expect(polls[0]!.bg).toBe("1");
    await tick();
    expect(polls.length).toBe(2);
    const after = await withDb(async (c) => (await c.query(`SELECT max(last_seen_at) AS t FROM admin_session WHERE revoked_at IS NULL`)).rows[0].t as Date);
    expect(new Date(after).getTime()).toBe(new Date(before).getTime());
    // Tab tersembunyi → tidak ada permintaan.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const n = polls.length;
    await page.clock.runFor(60_000);
    expect(polls.length).toBe(n);
    // Kembali terlihat → refresh segera.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => polls.length).toBeGreaterThan(n);
    // Gagal → data terakhir dipertahankan + banner.
    await page.route("**/api/admin/monitoring**", (r) => r.abort("failed"));
    await page.getByTestId("freshness-refresh").click();
    await expect(page.getByTestId("stale-banner")).toContainText("Pembaruan gagal. Menampilkan data terakhir");
    await expect(page.getByTestId("kpi-open")).toContainText("6");
    await shot(page, "14-stale-gagal-diperbarui.png", false);
    await page.unroute("**/api/admin/monitoring**");
    await page.getByTestId("stale-banner").getByRole("button", { name: "Coba lagi" }).click();
    await expect(page.getByTestId("stale-banner")).toHaveCount(0);
  });

  test("Hapus Kegiatan: dilindungi tanpa tombol hapus; draf permanen; terpublikasi kosong logis (M8: satu konfirmasi + alasan) → hilang & QR nonaktif", async ({ page, playwright }) => {
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.training.id}?tab=pengaturan`);
    await page.getByTestId("workspace-delete").click();
    await expect(page.getByTestId("delete-protected")).toBeVisible();
    await expect(page.getByTestId("delete-confirm")).toHaveCount(0);
    await shot(page, "15-hapus-dilindungi.png", false);
    await page.getByTestId("delete-back").click();
    await page.goto("/kegiatan?q=Draf%20Uji%20Hapus");
    await page.getByRole("button", { name: /Aksi untuk Draf Uji Hapus/ }).click();
    await page.getByTestId("action-delete").click();
    await expect(page.getByTestId("delete-mode-permanent")).toBeVisible();
    await expect(page.getByTestId("delete-confirm")).toBeDisabled();
    await page.getByLabel("Alasan penghapusan *").fill("Draf uji tidak dipakai");
    await shot(page, "16-hapus-draf.png", false);
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByText("Draf “Draf Uji Hapus (Sintetis)” berhasil dihapus.")).toBeVisible();
    expect(await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM activity WHERE id = $1`, [seed.draft.id])).rows[0].count))).toBe(0);
    await page.goto(`/kegiatan/${seed.empty.id}?tab=pengaturan`);
    await page.getByTestId("workspace-delete").click();
    await expect(page.getByTestId("delete-mode-logical")).toBeVisible();
    // M8 §4.3: ketik HAPUS digantikan satu konfirmasi eksplisit; tombol aktif setelah alasan diisi; fokus awal Batal.
    await expect(page.getByTestId("delete-cancel")).toBeFocused();
    await expect(page.getByTestId("delete-confirm")).toBeDisabled();
    await page.getByLabel("Alasan penghapusan *").fill("Kegiatan batal dilaksanakan");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.getByTestId("delete-confirm")).toBeEnabled();
    await shot(page, "17-hapus-logis-dark.png", false);
    await axe(page, "hapus-dialog");
    await page.getByTestId("delete-confirm").click();
    await expect(page).toHaveURL(/\/kegiatan(\?|$)/);
    await expect(page.getByText("Kegiatan berhasil dihapus. QR tidak dapat digunakan lagi; riwayat dan arsip yang sah tetap tersimpan.")).toBeVisible();
    // Akses langsung & QR publik ditolak generik.
    // Akses langsung: halaman "tidak ditemukan" (status HTTP 200 karena streaming loading.tsx segmen Kegiatan; tanpa data kegiatan).
    await page.goto(`/kegiatan/${seed.empty.id}`);
    await expect(page.getByRole("heading", { name: "Halaman tidak ditemukan" })).toBeVisible();
    expect(await page.content()).not.toContain("FGD Pengembangan Kompetensi");
    const api = await page.request.get(`/api/admin/activities/${seed.empty.id}`);
    expect(api.status()).toBe(404);
    const anon = await playwright.request.newContext({ baseURL: BASE });
    expect((await anon.get(`/h/${seed.empty.peserta}`)).status()).toBe(404);
    await anon.dispose();
    await page.goto("/monitoring");
    await expect(page.getByText("FGD Pengembangan Kompetensi")).toHaveCount(0);
  });

  test("Bantuan tanda tangan di formulir publik (360 px, terang/gelap)", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/h/${seed.training.peserta}`);
    await page.getByTestId("pick-name").click();
    await page.getByTestId("name-search").fill("Peserta Simulasi B");
    await page.getByTestId("name-option").first().click();
    await expect(page.getByTestId("signature-help")).toHaveText("Apabila Anda mengalami kesulitan dalam mengisi tanda tangan, silakan menghubungi panitia atau penyelenggara kegiatan.");
    await page.getByTestId("signature-help").scrollIntoViewIfNeeded();
    await noBodyOverflow(page);
    await page.screenshot({ path: path.join(SHOTS, "18-bantuan-ttd-publik-360.png"), fullPage: true });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SHOTS, "19-bantuan-ttd-publik-dark.png"), fullPage: true });
  });
});
