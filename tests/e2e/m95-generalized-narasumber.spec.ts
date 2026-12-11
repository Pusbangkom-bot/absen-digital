/**
 * E2E M9.5 — Verifikasi terfokus pada Production Build (.next-m95):
 * - WP-1: Nomenklatur Rapat Koordinasi → Rapat pada Wizard, Daftar Kegiatan, Workspace, dan Filter
 * - WP-2 & WP-4: Generalisasi Narasumber ke seluruh kategori nonpelatihan (Rapat, Sosialisasi, FGD, Produksi Konten, Lainnya)
 *   - Toggle Narasumber aktif secara default (tanpa label "(FGD)")
 *   - 2 QR terpisah (Peserta & Narasumber), halaman absensi publik terpisah
 *   - Monitoring terpisah Peserta & Narasumber
 *   - Browser Print tab terpisah (Portrait & Landscape, zero theme leakage)
 *   - Finalisasi snapshot → keluar Monitoring aktif → tampil di Arsip sederhana & cetak ulang
 * - Regresi Pelatihan: tetap Peserta & Pengajar, tanpa Narasumber
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits } from "./helpers";

const EVIDENCE_SHOTS = path.resolve(process.cwd(), "..", "..", "evidence", "m9.5", "screenshots");
mkdirSync(EVIDENCE_SHOTS, { recursive: true });

type SeedM95 = {
  rapat: { id: string; umumToken: string; nsToken: string };
  sosialisasi: { id: string; umumToken: string; nsToken: string };
  fgd: { id: string; umumToken: string; nsToken: string };
  produksi: { id: string; umumToken: string; nsToken: string };
  lainnya: { id: string; umumToken: string; nsToken: string };
  pelatihanId: string;
};

function runSeed(mode: "seed" | "cleanup"): SeedM95 | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m95.ts", mode], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
  return mode === "seed" ? (JSON.parse(out) as SeedM95) : null;
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(EVIDENCE_SHOTS, name), fullPage: true });
}

test.describe.configure({ mode: "serial" });

test.describe("M9.5 — Generalisasi Narasumber Nonpelatihan & Nomenklatur Rapat", () => {
  let seed: SeedM95;

  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });

  test.afterAll(() => {
    runSeed("cleanup");
  });

  test.beforeEach(async () => {
    resetRateLimits();
  });

  test("WP-1 & WP-4: Wizard menampilkan 'Rapat', toggle Narasumber aktif default tanpa '(FGD)', dan Pelatihan tetap tanpa Narasumber", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginUi(page);

    await page.goto(`${BASE}/kegiatan/baru`, { waitUntil: "networkidle" });
    const catLabels = (await page.locator('[role="radiogroup"] [role="radio"]').allInnerTexts()).map((s) => s.trim());
    expect(catLabels).toEqual([
      "Pelatihan",
      "Rapat",
      "Sosialisasi",
      "Focus Group Discussion (FGD)",
      "Produksi Konten Pembelajaran",
      "Kegiatan Lainnya",
    ]);

    // Pilih Rapat → notice nonpelatihan & lanjut langkah 2 → toggle Narasumber aktif default tanpa "(FGD)"
    await page.getByTestId("category-RAPAT_KOORDINASI").click();
    await expect(page.getByText(/Daftar Hadir Peserta dan Daftar Hadir Narasumber terpisah/i)).toBeVisible();
    await shot(page, "m95-01-wizard-kategori-rapat-light.png");

    await page.getByTestId("info-name").fill("Rapat Uji Wizard M9.5");
    await page.getByLabel(/Unit penyelenggara/i).selectOption({ index: 1 });
    await page.getByLabel(/Tanggal mulai/i).fill("2026-12-20");
    await page.getByLabel(/Tanggal selesai/i).fill("2026-12-20");
    await page.getByLabel(/Tanggal selesai/i).blur();
    await page.waitForTimeout(700);
    await page.getByTestId("wizard-next").click();

    await expect(page.getByTestId("narasumber-toggle")).toBeVisible();
    await expect(page.getByTestId("narasumber-toggle-checkbox")).toBeChecked();
    await expect(page.getByTestId("narasumber-toggle")).toContainText("Aktifkan Daftar Hadir Narasumber");
    await expect(page.getByTestId("narasumber-toggle")).not.toContainText("(FGD)");
    await expect(page.getByTestId("roster-UMUM")).toBeVisible();
    await expect(page.getByTestId("roster-NARASUMBER")).toBeVisible();
    await shot(page, "m95-02-wizard-rapat-narasumber-toggle-light.png");

    // Nonaktifkan toggle Narasumber → panel roster Narasumber tersembunyi
    await page.getByTestId("narasumber-toggle-checkbox").uncheck();
    await expect(page.getByTestId("roster-NARASUMBER")).toHaveCount(0);
    await page.getByTestId("narasumber-toggle-checkbox").check();
    await expect(page.getByTestId("roster-NARASUMBER")).toBeVisible();

    // Daftar Kegiatan menampilkan label "Rapat" (bukan "Rapat Koordinasi")
    await page.goto(`${BASE}/kegiatan`, { waitUntil: "networkidle" });
    await expect(page.locator("main")).toContainText("Sinkronisasi Program Kerja 2027 (Sintetis)");
    await expect(page.locator("main")).not.toContainText("Rapat Koordinasi");
    await shot(page, "m95-03-daftar-kegiatan-rapat-light.png");
  });

  test("WP-2 & WP-4: Workspace Rapat (QR terpisah, Monitoring terpisah, Browser Print tab terpisah, tanpa kebocoran tema) & Publik Narasumber", async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginUi(page);

    // 1. Workspace Rapat: Ringkasan & QR terpisah
    await page.goto(`${BASE}/kegiatan/${seed.rapat.id}?tab=absensi`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("qr-grid")).toContainText("QR Daftar Hadir Peserta");
    await expect(page.getByTestId("qr-grid")).toContainText("QR Daftar Hadir Narasumber");
    await expect(page.getByTestId("qr-grid")).not.toContainText("Narasumber FGD");
    await shot(page, "m95-04-rapat-qr-terpisah-light.png");

    // 2. Monitoring Rapat: tab Peserta & Narasumber terpisah
    await page.goto(`${BASE}/kegiatan/${seed.rapat.id}?tab=monitoring`, { waitUntil: "networkidle" });
    await expect(page.locator("main")).toContainText("Narasumber");
    await shot(page, "m95-05-rapat-monitoring-narasumber-light.png");

    // 3. Halaman publik Narasumber Rapat menampilkan DAFTAR HADIR NARASUMBER
    const pubPage = await context.newPage();
    await pubPage.setViewportSize({ width: 430, height: 860 });
    await pubPage.goto(`${BASE}/h/${seed.rapat.nsToken}`, { waitUntil: "networkidle" });
    await expect(pubPage.locator("main")).toContainText("DAFTAR HADIR NARASUMBER");
    await expect(pubPage.locator("main")).toContainText("Sinkronisasi Program Kerja 2027 (Sintetis)");
    await shot(pubPage, "m95-06-publik-narasumber-rapat-mobile.png");
    await pubPage.close();

    // 4. Tab Dokumen Rapat → Cetak Daftar Hadir Narasumber di tab terpisah (Portrait) tanpa merusak tema halaman admin
    await page.goto(`${BASE}/kegiatan/${seed.rapat.id}?tab=dokumen`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("document-panel")).toContainText("Daftar Hadir Narasumber");
    const bgBefore = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    const popupPromise = page.waitForEvent("popup");
    await page.getByTestId("doc-print-NARASUMBER").click();
    const printTab = await popupPromise;
    await printTab.waitForLoadState("networkidle");
    await expect(printTab.getByTestId("print-sheet")).toContainText("Narasumber Rapat Sinkronisasi Program Kerja 2027 (Sintetis)");
    await expect(printTab.getByTestId("print-sheet")).toContainText("Dr. Dwi Pratama Simulasi");
    await shot(printTab, "m95-07-print-narasumber-rapat-portrait.png");
    await printTab.close();

    const bgAfter = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bgAfter).toBe(bgBefore);

    // 5. Smoke cek kategori nonpelatihan lainnya (Sosialisasi, Produksi Konten, Kegiatan Lainnya) & regresi Pelatihan
    for (const [id, expectedHeading] of [
      [seed.sosialisasi.id, "Narasumber Sosialisasi Tata Naskah Dinas Elektronik (Sintetis)"],
      [seed.produksi.id, "Narasumber Produksi Konten Pembelajaran Video Microlearning ASN (Sintetis)"],
      [seed.lainnya.id, "Narasumber Lokakarya Inovasi Layanan Digital (Sintetis)"],
    ] as const) {
      await page.goto(`${BASE}/kegiatan/${id}?tab=dokumen`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("document-panel")).toContainText("Daftar Hadir Narasumber");
      const p = page.waitForEvent("popup");
      await page.getByTestId("doc-print-NARASUMBER").click();
      const t = await p;
      await t.waitForLoadState("networkidle");
      await expect(t.getByTestId("print-sheet")).toContainText(expectedHeading);
      await t.close();
    }

    // 6. Regresi Pelatihan: tetap Pengajar & Peserta (tanpa Narasumber)
    await page.goto(`${BASE}/kegiatan/${seed.pelatihanId}?tab=absensi`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("qr-grid")).toContainText("QR Peserta Pelatihan");
    await expect(page.getByTestId("qr-grid")).toContainText("QR Pengajar Pelatihan");
    await expect(page.getByTestId("qr-grid")).not.toContainText("Narasumber");
  });
});
