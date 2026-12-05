/**
 * E2E M8 lewat BROWSER (build uji, DB uji, DATA SINTETIS): Dashboard operasional & menu; enam jenis kegiatan +
 * Bentuk Kegiatan; SKENARIO UTAMA PO — kegiatan bertanda tangan → Hapus ditolak dengan alasan & tautan Monitoring →
 * hapus TTD di Monitoring → Hapus Kegiatan langsung (tanpa penanda uji coba, Hapus Dokumen, kode PO, terminal) → QR
 * lama ditolak; pelatihan 4 jenis dengan satu jenis masih aktif; kegiatan FINAL → arah Buka Kembali; responsif & axe.
 * Screenshot: docs/milestones/M8/screenshots/ (terang/gelap; 360/390/768/1024/1280/1440).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m8");
mkdirSync(SHOTS, { recursive: true });
type Seed = { rapat: { id: string; token: string }; training: { id: string }; final: { id: string }; empty: { id: string; token: string } };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m8.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}
const shot = async (page: Page, name: string, fullPage = true) => {
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
};
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function at(page: Page, w: number, t: "light" | "dark", url: string) {
  await page.emulateMedia({ colorScheme: t });
  await page.setViewportSize({ width: w, height: w < 768 ? 860 : 900 });
  await page.goto(url);
  await page.waitForLoadState("load");
  await page.waitForTimeout(250);
}
async function axe(page: Page, include?: string) {
  const b = new AxeBuilder({ page });
  const r = await (include ? b.include(include) : b).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} — ${n.failureSummary ?? ""}`).join(" | ")}`)).toEqual([]);
}

test.describe.configure({ mode: "serial" });

test.describe("M8 — penyederhanaan produk", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("Dashboard operasional (tanpa alur pengembangan) & menu tiga kelompok — semua lebar & tema", async ({ page }) => {
    await loginUi(page);
    for (const t of ["light", "dark"] as const) {
      for (const w of [360, 390, 768, 1024, 1280, 1440]) {
        await at(page, w, t, `${BASE}/`);
        await expect(page.getByTestId("dashboard-kpi")).toBeVisible();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        if ([390, 768, 1440].includes(w)) await shot(page, `m8-01-dashboard-${w}-${t}.png`);
      }
    }
    const text = await page.locator("main").innerText();
    expect(text).not.toMatch(/Alur administrasi|diaktifkan secara bertahap|uji coba/i);
    await expect(page.getByTestId("dashboard-today")).toContainText("Rapat Koordinasi Evaluasi Sintetis");
    // Progres memakai rumus & format persen yang sama dengan Monitoring (1 dari 2 isian = 50%).
    await expect(page.getByTestId("dashboard-today")).toContainText("1 dari 2 isian (50%)");
    await expect(page.getByTestId("kpi-open")).toBeVisible();
    // KPI = data nyata: kegiatan hari ini (terpublikasi, mencakup hari ini) = 2 (rapat & pelatihan).
    await expect(page.getByTestId("kpi-today")).toContainText("2");
    await expect(page.getByTestId("dashboard-upcoming")).toContainText("Sosialisasi Program Sintetis");
    await axe(page);
    const side = page.getByTestId("sidebar-desktop");
    for (const g of ["Ruang Kerja", "Data Master", "Administrasi"]) await expect(side.getByText(g, { exact: true })).toBeVisible();
    await shot(page, "m8-02-sidebar-1440-dark.png", false);
    await at(page, 390, "light", `${BASE}/`);
    await page.getByRole("button", { name: /Buka menu/i }).click();
    await shot(page, "m8-03-menu-mobile-390-light.png", false);
  });

  test("Enam jenis kegiatan; Kegiatan Lainnya wajib Bentuk Kegiatan dengan pratinjau; label tampil di daftar", async ({ page }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/baru`);
    const names = await page.locator('[role="radiogroup"] [role="radio"]').allInnerTexts();
    expect(names.map((x) => x.trim())).toEqual(["Pelatihan", "Rapat Koordinasi", "Sosialisasi", "Focus Group Discussion (FGD)", "Produksi Konten Pembelajaran", "Kegiatan Lainnya"]);
    await shot(page, "m8-04-wizard-enam-jenis-1440-light.png", false);
    await page.getByTestId("category-LAINNYA").click();
    await expect(page.getByTestId("info-activity-form")).toBeVisible();
    await page.getByTestId("info-name").fill("Kunjungan Kerja Sintetis");
    await page.getByTestId("info-activity-form").fill("Studi Banding");
    await expect(page.getByTestId("info-activity-form-preview")).toContainText("Kegiatan Lainnya · Studi Banding");
    await page.getByTestId("info-activity-form").blur();
    await page.waitForTimeout(1200);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "m8-05-wizard-bentuk-kegiatan-1440-dark.png", false);
    await axe(page);
    await at(page, 1440, "light", `${BASE}/kegiatan?q=Studi%20Banding`);
    await expect(page.locator("main")).toContainText("Kegiatan Lainnya · Studi Banding");
  });

  test("SKENARIO UTAMA PO: TTD aktif → hapus ditolak (alasan + Monitoring) → hapus TTD → Hapus Kegiatan langsung → QR lama ditolak", async ({ page }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan?q=Rapat%20Koordinasi%20Evaluasi`);
    await page.getByRole("button", { name: /Aksi untuk Rapat Koordinasi Evaluasi Sintetis/ }).click();
    await page.getByTestId("action-delete").click();
    await expect(page.getByTestId("delete-protected")).toBeVisible();
    await expect(page.getByTestId("delete-blocker-ACTIVE_RECORDS")).toContainText("Masih ada 1 tanda tangan aktif");
    await expect(page.getByTestId("delete-detail-UMUM")).toContainText("1 tanda tangan aktif");
    await expect(page.getByTestId("delete-confirm")).toHaveCount(0);
    await expect(page.getByTestId("delete-back")).toBeFocused();
    await axe(page, "[data-testid=delete-activity-dialog]");
    await shot(page, "m8-06-hapus-ditolak-ttd-aktif-1440-light.png", false);
    await page.getByTestId("delete-action-monitoring").click();
    await expect(page).toHaveURL(/tab=monitoring/);
    await page.getByRole("button", { name: "Detail Peserta Rapat Hapus" }).first().click();
    const dlg = page.getByTestId("identity-dialog");
    await dlg.getByTestId("detail-void").click();
    await dlg.getByTestId("void-reason-SALAH_NAMA").check();
    await dlg.getByTestId("void-confirm").click();
    await expect(page.getByTestId("void-toast")).toContainText("Tanda tangan berhasil dihapus");
    // Langsung hapus — tanpa langkah lain.
    await at(page, 1440, "dark", `${BASE}/kegiatan/${seed.rapat.id}?tab=pengaturan`);
    await page.getByTestId("workspace-delete").click();
    await expect(page.getByTestId("delete-mode-logical")).toContainText("QR tidak lagi tersedia");
    await expect(page.getByTestId("delete-cancel")).toBeFocused();
    await page.getByLabel("Alasan penghapusan *").fill("Rapat dibatalkan");
    await shot(page, "m8-07-hapus-kegiatan-satu-konfirmasi-1440-dark.png", false);
    await page.getByTestId("delete-confirm").click();
    await expect(page).toHaveURL(/\/kegiatan(\?|$)/);
    await expect(page.getByText("Kegiatan berhasil dihapus.", { exact: false })).toBeVisible();
    await shot(page, "m8-08-hapus-berhasil-1440-dark.png", false);
    const qr = await page.request.get(`${BASE}/h/${seed.rapat.token}`);
    expect(qr.status()).toBe(404);
    expect(await qr.text()).not.toContain("Peserta Rapat Hapus");
    const db = await withDb((c) => c.query(`SELECT (SELECT count(*) FROM attendance_record WHERE activity_id = $1)::int r, (SELECT count(*) FROM attendance_record WHERE activity_id = $1 AND status = 'VOIDED')::int v, (SELECT count(*) FROM audit_log WHERE activity_id = $1 AND action = 'activity.delete_logical')::int a`, [seed.rapat.id]));
    expect(db.rows[0]).toEqual({ r: 1, v: 1, a: 1 });
  });

  test("Pelatihan 4 jenis: satu jenis masih aktif → rincian jenisnya; FINAL → arah Buka Kembali; kegiatan kosong dihapus dari daftar (mobile)", async ({ page }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.training.id}?tab=dokumen`);
    await page.getByTestId("doc-delete-activity").click();
    await expect(page.getByTestId("delete-detail-CHECKIN")).toContainText("Check-in: 1 tanda tangan aktif");
    await expect(page.getByTestId("delete-detail-PESERTA")).toHaveCount(0);
    await shot(page, "m8-09-hapus-ditolak-satu-jenis-1440-light.png", false);
    await page.getByTestId("delete-back").click();
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.final.id}?tab=pengaturan`);
    await page.getByTestId("workspace-delete").click();
    await expect(page.getByTestId("delete-blocker-FINAL")).toContainText("Buka kembali kegiatan");
    await expect(page.getByTestId("delete-action-reopen")).toBeVisible();
    await shot(page, "m8-10-hapus-final-arah-buka-kembali-1440-light.png", false);
    await page.getByTestId("delete-back").click();
    await at(page, 390, "light", `${BASE}/kegiatan?q=Sosialisasi%20Program`);
    await page.getByRole("button", { name: /Aksi untuk Sosialisasi Program Sintetis/ }).click();
    await page.getByTestId("action-delete").click();
    await page.getByLabel("Alasan penghapusan *").fill("Jadwal dibatalkan");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "m8-11-hapus-mobile-390-light.png", false);
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByText("berhasil dihapus", { exact: false })).toBeVisible();
    expect((await page.request.get(`${BASE}/h/${seed.empty.token}`)).status()).toBe(404);
  });
});
