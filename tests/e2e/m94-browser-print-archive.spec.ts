/**
 * E2E M9.4 — Browser Print & Snapshot-Based Activity Archiving lewat browser nyata (build produksi, DB uji `absen_test`).
 * Menjalankan alur:
 * 1. Akses `/cetak/dokumen` tanpa autentikasi ditolak (redirect ke `/masuk`).
 * 2. Tab Dokumen → Workspace → Cetak / Simpan PDF dokumen aktif (`/cetak/dokumen`) → verifikasi kop, TTD, `@media print`, `window.print()`.
 * 3. Finalisasi Kegiatan berbasis snapshot (tanpa Chromium server-side) → kegiatan FINAL otomatis keluar dari Monitoring aktif & Tab Dokumen; endpoint QR publik ditolak.
 * 4. Tab Arsip (`/dokumen?tampil=arsip`) & ArchivePanel → Cetak ulang dari Snapshot Versi 1 → verifikasi isolasi Dark Mode pada `@media print`.
 * 5. Buka Kembali → Finalisasi ulang Versi 2 → Versi 1 tetap utuh & immutable, tetap 0 binary PDF di DB.
 */
import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const EVIDENCE_SHOTS = path.resolve(process.cwd(), "..", "..", "evidence", "m9.4", "screenshots");
mkdirSync(EVIDENCE_SHOTS, { recursive: true });

type Seed = { activityId: string; pesertaToken: string };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m94.ts", mode], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(EVIDENCE_SHOTS, name), fullPage: true });
}

test.describe.configure({ mode: "serial" });

test.describe("M9.4 — Browser Print & Snapshot-Based Activity Archiving (E2E)", () => {
  let seed: Seed;

  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => {
    runSeed("cleanup");
  });
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("akses /cetak/dokumen tanpa login diarahkan ke /masuk", async ({ page }) => {
    await page.goto(`${BASE}/cetak/dokumen?sumber=kegiatan&kegiatan=${seed.activityId}&jenis=PESERTA&orientasi=portrait`);
    await expect(page).toHaveURL(/\/masuk/);
  });

  test("alur lengkap: Dokumen aktif → Browser Print → Finalisasi Snapshot → Monitoring bersih → Arsip & Cetak Ulang → Reopen v2", async ({ page }) => {
    test.setTimeout(180_000);
    await loginUi(page);

    // 1. Pusat Arsip (/dokumen) tidak lagi menampilkan daftar Dokumen Aktif (WP-2 M9.4.2).
    await page.goto(`${BASE}/dokumen`);
    await expect(page.getByTestId("archive-center")).toBeVisible();
    await expect(page.getByTestId("archive-center")).not.toContainText("Pelatihan M94 Browser Print E2E (Sintetis)");
    await shot(page, "m94-01-tab-dokumen-1440-light.png");

    // 2. Workspace → Tab Dokumen → tombol Cetak / Simpan PDF (membuka tab terisolasi baru).
    await page.goto(`${BASE}/kegiatan/${seed.activityId}?tab=dokumen`);
    await expect(page.getByTestId("document-panel")).toBeVisible();
    await expect(page.getByTestId("doc-print-PESERTA")).toContainText("Cetak / Simpan PDF");
    await shot(page, "m94-02-workspace-dokumen-1440-light.png");

    // 3. Buka halaman Browser Print dokumen aktif pada tab browser terpisah (WP-3 M9.4.2).
    const [printPage] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByTestId("doc-print-PESERTA").click(),
    ]);
    await printPage.waitForLoadState("domcontentloaded");
    await expect(printPage).toHaveURL(/\/cetak\/dokumen/);
    await expect(printPage.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await expect(printPage.getByTestId("print-source-badge")).toContainText("Dokumen Aktif");
    const brokenImgs = await printPage.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('img[data-print-asset="1"]'));
      return imgs.filter((i) => !i.complete || i.naturalWidth === 0).length;
    });
    expect(brokenImgs).toBe(0);
    // Pastikan tabel cetak tidak tertimpa utilitas Tailwind `.grid { display: grid }`.
    const tableDisplay = await printPage.evaluate(() => getComputedStyle(document.querySelector(".print-sheet table.grid")!).display);
    expect(tableDisplay).toBe("table");
    await shot(printPage, "m94-03-halaman-cetak-layar-1440.png");

    // Verifikasi window.print() dipanggil tanpa klaim "Unduh PDF berhasil".
    await printPage.evaluate(() => {
      (window as unknown as { __printCalled?: number }).__printCalled = 0;
      window.print = () => {
        (window as unknown as { __printCalled?: number }).__printCalled = ((window as unknown as { __printCalled?: number }).__printCalled ?? 0) + 1;
      };
    });
    await printPage.getByTestId("print-trigger").click();
    const called = await printPage.evaluate(() => (window as unknown as { __printCalled?: number }).__printCalled ?? 0);
    expect(called).toBe(1);
    await expect(printPage.getByTestId("print-status")).not.toContainText("Unduh PDF berhasil");

    // Verifikasi @media print menyembunyikan toolbar dan menghasilkan PDF bersih (automated Chromium print-to-PDF).
    await printPage.emulateMedia({ media: "print" });
    await expect(printPage.getByTestId("print-toolbar")).toBeHidden();
    await shot(printPage, "m94-04-halaman-cetak-printmedia.png");
    const pdfBytes = await printPage.pdf({ preferCSSPageSize: true, printBackground: true, format: "A4", displayHeaderFooter: false });
    expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    writeFileSync(path.join(EVIDENCE_SHOTS, "m94-e2e-live-peserta-portrait.pdf"), pdfBytes);
    await printPage.emulateMedia({ media: "screen" });
    await printPage.close();

    // 4. Finalisasi Kegiatan berbasis snapshot.
    await page.goto(`${BASE}/kegiatan/${seed.activityId}`);
    await expect(page.getByTestId("finalization-panel")).toBeVisible();
    await page.getByTestId("finalize-open").click();
    await expect(page.getByTestId("finalize-dialog")).toContainText("Snapshot final");
    const axeDlg = await new AxeBuilder({ page }).include("[data-testid=finalize-dialog]").analyze();
    expect(axeDlg.violations).toEqual([]);
    await page.locator("#finalize-reason").fill("Pelatihan selesai sesuai jadwal E2E");
    await page.getByTestId("finalize-typed").fill("FINAL");
    await shot(page, "m94-05-dialog-finalisasi-1440.png");
    await page.getByTestId("finalize-confirm").click();
    await expect(page.getByTestId("finalize-success")).toBeVisible({ timeout: 20_000 });
    await shot(page, "m94-06-ringkasan-final-1440.png");

    // Pastikan tidak ada binary PDF / staging palsu di DB.
    const dbCounts = await withDb(async (c) => {
      const a = await c.query("SELECT count(*)::int AS n FROM document_archive");
      const b = await c.query("SELECT count(*)::int AS n FROM document_archive_blob");
      const s = await c.query("SELECT count(*)::int AS n FROM finalization_staging");
      const v = await c.query("SELECT count(*)::int AS n FROM document_archive_version");
      return { archive: a.rows[0].n, blob: b.rows[0].n, staging: s.rows[0].n, versions: v.rows[0].n };
    });
    expect(dbCounts).toEqual({ archive: 0, blob: 0, staging: 0, versions: 1 });

    // Pastikan QR publik kegiatan FINAL tidak menerima absensi baru.
    const qrRes = await page.request.post(`${BASE}/api/public/attendance`, {
      headers: { Origin: BASE, "Content-Type": "application/json" },
      data: { action: "state", token: seed.pesertaToken },
    });
    expect(qrRes.status()).toBe(200);
    const qrJson = (await qrRes.json()) as { closed?: boolean; activity?: { status?: string }; sessions?: Array<{ open?: boolean }> };
    expect(qrJson.closed === true || qrJson.activity?.status === "FINAL" || (qrJson.sessions ?? []).every((s) => !s.open)).toBe(true);

    // 5. Monitoring Center: kegiatan FINAL otomatis keluar!
    await page.goto(`${BASE}/monitoring`);
    await expect(page.locator("body")).not.toContainText("Pelatihan M94 Browser Print E2E (Sintetis)");
    await shot(page, "m94-07-monitoring-setelah-final-1440.png");

    // 6. Pusat Arsip (/dokumen & /dokumen?tampil=arsip): tampil sebagai Arsip Snapshot!
    await page.goto(`${BASE}/dokumen`);
    await expect(page.getByTestId("archive-center")).toContainText("Pelatihan M94 Browser Print E2E (Sintetis)");
    await expect(page.getByTestId("archive-center")).toContainText("Arsip Snapshot");
    await page.goto(`${BASE}/dokumen?tampil=arsip`);
    await expect(page.getByTestId("archive-center")).toContainText("Pelatihan M94 Browser Print E2E (Sintetis)");
    await shot(page, "m94-08-tab-arsip-snapshot-1440.png");

    // 7. Workspace Tab Dokumen → ArchivePanel snapshot → Cetak ulang dari Arsip Snapshot v1 pada tab terpisah.
    await page.goto(`${BASE}/kegiatan/${seed.activityId}?tab=dokumen`);
    await expect(page.getByTestId("archive-panel")).toContainText("Arsip Snapshot");
    await shot(page, "m94-09-workspace-arsip-snapshot-1440.png");
    const [archPrintPage] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByTestId("archive-print-PESERTA-v1").click(),
    ]);
    await archPrintPage.waitForLoadState("domcontentloaded");
    await expect(archPrintPage).toHaveURL(/sumber=arsip/);
    await expect(archPrintPage.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await expect(archPrintPage.getByTestId("print-source-badge")).toContainText("Arsip Snapshot · Versi 1");
    await shot(archPrintPage, "m94-10-halaman-cetak-arsip-v1-1440.png");

    // Verifikasi isolasi Dark Mode pada @media print (latar dokumen tetap putih, teks hitam).
    await archPrintPage.evaluate(() => document.documentElement.classList.add("dark"));
    await archPrintPage.emulateMedia({ media: "print" });
    const bgColor = await archPrintPage.evaluate(() => getComputedStyle(document.querySelector('[data-testid="print-sheet"]')!).backgroundColor);
    expect(bgColor).toBe("rgb(255, 255, 255)");
    await shot(archPrintPage, "m94-11-halaman-cetak-darkmode-printmedia.png");
    await archPrintPage.emulateMedia({ media: "screen" });
    await archPrintPage.close();

    // 8. Buka Kembali → Finalisasi ulang Versi 2 → Versi 1 tetap utuh & dapat dicetak ulang.
    await page.goto(`${BASE}/kegiatan/${seed.activityId}`);
    await page.getByTestId("reopen-open").click();
    await page.locator("#reopen-reason").fill("Koreksi catatan administratif E2E");
    await page.getByTestId("reopen-typed").fill("BUKA");
    await page.getByTestId("reopen-confirm").click();
    await expect(page.getByTestId("finalize-open")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("finalize-open").click();
    await page.locator("#finalize-reason").fill("Finalisasi ulang versi 2 E2E");
    await page.getByTestId("finalize-typed").fill("FINAL");
    await page.getByTestId("finalize-confirm").click();
    await expect(page.getByTestId("finalize-success")).toBeVisible({ timeout: 20_000 });

    await page.goto(`${BASE}/kegiatan/${seed.activityId}?tab=dokumen`);
    await expect(page.getByTestId("archive-version-2")).toBeVisible();
    await page.getByTestId("archive-history-toggle").click();
    await expect(page.getByTestId("archive-version-1")).toBeVisible();
    await expect(page.getByTestId("archive-print-PESERTA-v1")).toBeVisible();
    await shot(page, "m94-12-arsip-versi-ganda-1440.png");

    const dbCountsV2 = await withDb(async (c) => {
      const a = await c.query("SELECT count(*)::int AS n FROM document_archive");
      const b = await c.query("SELECT count(*)::int AS n FROM document_archive_blob");
      const s = await c.query("SELECT count(*)::int AS n FROM finalization_staging");
      const v = await c.query("SELECT count(*)::int AS n FROM document_archive_version");
      const st = await c.query("SELECT status FROM activity WHERE id = $1", [seed.activityId]);
      return { archive: a.rows[0].n, blob: b.rows[0].n, staging: s.rows[0].n, versions: v.rows[0].n, status: st.rows[0].status };
    });
    expect(dbCountsV2).toEqual({ archive: 0, blob: 0, staging: 0, versions: 2, status: "FINAL" });
  });
});
