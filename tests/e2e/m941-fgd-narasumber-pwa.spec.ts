/**
 * E2E M9.4.1 — FGD Narasumber Attendance + Favicon / Web App Manifest (WP-1, WP-2, WP-4).
 * Dijalankan pada build produksi dengan PDF_ENGINE=browser-print dan DB uji `absen_test` (100% data sintetis).
 */
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const EVIDENCE_ROOT = path.resolve(process.cwd(), "..", "..", "evidence", "m9.4.1");
const EVIDENCE_SHOTS = path.join(EVIDENCE_ROOT, "screenshots");
const EVIDENCE_SAMPLES = path.join(EVIDENCE_ROOT, "samples");
mkdirSync(EVIDENCE_SHOTS, { recursive: true });
mkdirSync(EVIDENCE_SAMPLES, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(EVIDENCE_SHOTS, name), fullPage: true });
}

const wibDate = (offsetDays: number) => new Date(Date.now() + 7 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: "serial" });

test.describe("M9.4.1 — Favicon/Manifest & FGD Narasumber End-to-End", () => {
  let orgName = "";
  let createdActivityId = "";

  test.beforeAll(async () => {
    orgName = `Unit FGD E2E ${Date.now()}`;
    await withDb(async (c) => {
      await c.query(
        `INSERT INTO "organizer_unit" ("id", "name", "name_key", "is_active", "sort_order", "created_at", "updated_at")
         VALUES (gen_random_uuid(), $1, lower($1), true, 1, now(), now())`,
        [orgName],
      );
    });
  });

  test.afterAll(async () => {
    await withDb(async (c) => {
      if (createdActivityId) {
        await c.query(`DELETE FROM "attendance_kit_item" WHERE "record_id" IN (SELECT "id" FROM "attendance_record" WHERE "activity_id" = $1::uuid)`, [createdActivityId]).catch(() => undefined);
        await c.query(`UPDATE "activity" SET "deleted_at" = now() WHERE "id" = $1::uuid`, [createdActivityId]).catch(() => undefined);
      }
      if (orgName) {
        await c.query(`UPDATE "organizer_unit" SET "is_active" = false WHERE "name" = $1`, [orgName]).catch(() => undefined);
      }
    });
  });

  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("WP-2: Favicon, Apple Touch Icon, dan Web App Manifest dapat diakses tanpa login (HTTP 200) tanpa Service Worker", async ({ page, request }) => {
    const publicAssets = [
      "/manifest.webmanifest",
      "/favicon.ico",
      "/icon.svg",
      "/icons/icon.svg",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/icons/icon-maskable-512.png",
      "/icons/apple-touch-icon.png",
    ];
    for (const asset of publicAssets) {
      const res = await request.get(`${BASE}${asset}`, { maxRedirects: 0 });
      expect(res.status(), `Aset ${asset} wajib HTTP 200 tanpa redirect`).toBe(200);
    }

    const manifestRes = await request.get(`${BASE}/manifest.webmanifest`);
    const manifest = (await manifestRes.json()) as {
      name: string;
      short_name: string;
      display: string;
      background_color: string;
      theme_color: string;
      icons: Array<{ sizes: string; purpose?: string }>;
    };
    expect(manifest.name).toBe("Absen Digital");
    expect(manifest.short_name).toBe("Absen");
    expect(manifest.display).toBe("standalone");
    expect(manifest.background_color.toUpperCase()).toBe("#0B1220");
    expect(manifest.theme_color.toUpperCase()).toBe("#101D30");
    expect(manifest.icons.some((i) => i.sizes === "192x192")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512")).toBe(true);
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);

    // Pastikan halaman /masuk memuat metadata ikon & TIDAK mendaftarkan Service Worker
    await page.goto(`${BASE}/masuk`);
    const swCount = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return 0;
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.length;
    });
    expect(swCount).toBe(0);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  });

  test("WP-1: Alur lengkap FGD Narasumber (Wizard → QR terpisah → Absen publik Narasumber → Monitoring → Browser Print Portrait & Landscape → Finalisasi Snapshot → Arsip)", async ({ page, browser }) => {
    test.setTimeout(180_000);
    await loginUi(page);

    // 1. Wizard: buat FGD baru
    await page.goto(`${BASE}/kegiatan/baru`);
    await page.getByTestId("category-FGD").click();
    await expect(page).toHaveURL(/\/kegiatan\/[0-9a-f-]+\/wizard/, { timeout: 20_000 });
    createdActivityId = page.url().match(/\/kegiatan\/([0-9a-f-]+)\/wizard/)![1]!;

    const yesterday = wibDate(-1);
    await page.getByTestId("info-name").fill("FGD Evaluasi Kurikulum Pelatihan Sintetis");
    await page.getByTestId("info-organizer").selectOption({ label: orgName });
    await page.getByTestId("info-start").fill(yesterday);
    await page.getByTestId("info-end").fill(yesterday);
    await page.getByTestId("wizard-next").click();

    // 2. Step 2: Narasumber aktif secara default + tambah 1 Peserta & 2 Narasumber (1 eksternal tanpa NIP)
    await expect(page.getByTestId("narasumber-toggle-checkbox")).toBeChecked();
    await expect(page.getByTestId("roster-UMUM")).toBeVisible();
    await expect(page.getByTestId("roster-NARASUMBER")).toBeVisible();

    // Tambah Peserta manual (Eksternal agar cepat & jelas)
    await page.getByTestId("roster-manual-UMUM").click();
    await page.getByTestId("manual-entry").getByText("Eksternal", { exact: true }).click();
    await page.getByLabel(/Nama lengkap/i).fill("Budi Peserta FGD Sintetis");
    await page.getByLabel(/^Jabatan/i).fill("Analis SDM");
    await page.getByLabel(/Instansi/i).fill("Unit Peserta Sintetis");
    await page.getByRole("button", { name: /^Simpan$/i }).click();
    await expect(page.getByTestId("roster-UMUM")).toContainText("Budi Peserta FGD Sintetis");

    // Tambah Narasumber 1 (Eksternal dengan NIP)
    await page.getByTestId("roster-manual-NARASUMBER").click();
    await page.getByTestId("manual-entry").getByText("Eksternal", { exact: true }).click();
    await page.getByLabel(/Nama lengkap/i).fill("Dr. Sinta Narasumber Utama");
    await page.getByLabel(/NIP/i).fill("197905122005012001");
    await page.getByLabel(/^Jabatan/i).fill("Widyaiswara Ahli Utama");
    await page.getByLabel(/Instansi/i).fill("Pusbangkom SDM Legislatif");
    await page.getByRole("button", { name: /^Simpan$/i }).click();
    await expect(page.getByTestId("roster-NARASUMBER")).toContainText("Dr. Sinta Narasumber Utama");

    // Tambah Narasumber 2 (Eksternal TANPA NIP)
    await page.getByTestId("roster-manual-NARASUMBER").click();
    await page.getByTestId("manual-entry").getByText("Eksternal", { exact: true }).click();
    await page.getByLabel(/Nama lengkap/i).fill("Prof. Hendra Narasumber Eksternal");
    await page.getByLabel(/^Jabatan/i).fill("Guru Besar Ilmu Pemerintahan");
    await page.getByLabel(/Instansi/i).fill("Universitas Nusantara Sintetis");
    await page.getByRole("button", { name: /^Simpan$/i }).click();
    await expect(page.getByTestId("roster-NARASUMBER")).toContainText("Prof. Hendra Narasumber Eksternal");
    await shot(page, "m941-01-wizard-fgd-step2.png");

    // 3. Step 3: Jadwal SEKALI
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("nontraining-save").click();
    await expect(page.getByTestId("nontraining-saved")).toContainText("Tersimpan: 1 sesi");

    // 4. Step 4 -> Step 5: Publikasi
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("review-counts")).toContainText("Narasumber terdaftar");
    await page.getByTestId("publish").click();
    await expect(page.getByTestId("publish-success")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("open-workspace").click();
    await expect(page).toHaveURL(new RegExp(`/kegiatan/${createdActivityId}`));

    // 5. Workspace: Tab Narasumber ada, Tab Pengajar TIDAK ada
    await expect(page.getByTestId("tab-narasumber")).toBeVisible();
    await expect(page.getByTestId("tab-pengajar")).toHaveCount(0);

    // 6. Tab QR & Absensi: 2 QR terpisah (UMUM & NARASUMBER), buka gate NARASUMBER saja
    await page.getByTestId("tab-absensi").click();
    await expect(page.getByTestId("qr-UMUM")).toBeVisible();
    await expect(page.getByTestId("qr-NARASUMBER")).toBeVisible();
    await shot(page, "m941-02-workspace-qr-fgd.png");

    // Buka gate NARASUMBER saja (sesi lampau → alasan wajib)
    await page.getByTestId("gate-NARASUMBER").getByRole("button", { name: /Buka kembali|Buka sekarang/i }).click();
    await page.getByLabel(/Alasan/i).fill("Uji E2E pengisian narasumber");
    await page.getByRole("button", { name: /Buka kembali|Buka sekarang/i }).last().click();
    await expect(page.getByTestId("gate-NARASUMBER")).toContainText(/Terbuka|Dibuka/i);

    // Ambil token publik NARASUMBER dari DB (simulasi pindai QR Narasumber)
    const tokens = await withDb(async (c) => {
      const r = await c.query<{ form_type: string; token: string }>(
        `SELECT "form_type"::text, "token" FROM "attendance_form" WHERE "activity_id" = $1::uuid`,
        [createdActivityId],
      );
      return Object.fromEntries(r.rows.map((x) => [x.form_type, x.token]));
    });
    expect(tokens.NARASUMBER).toBeTruthy();
    expect(tokens.UMUM).not.toBe(tokens.NARASUMBER);

    // 7. Halaman Publik Narasumber (konteks tanpa login admin)
    const pubCtx = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const pubPage = await pubCtx.newPage();
    await pubPage.goto(`${BASE}/h/${tokens.NARASUMBER}`);
    await expect(pubPage.getByTestId("public-form-title")).toContainText("DAFTAR HADIR NARASUMBER");
    await pubPage.getByTestId("pick-name").click();
    await expect(pubPage.getByTestId("name-other")).toHaveCount(0);
    await pubPage.getByTestId("name-option").filter({ hasText: "Dr. Sinta Narasumber Utama" }).click();
    await expect(pubPage.getByTestId("public-identity")).toContainText("Identitas Narasumber");
    await expect(pubPage.getByTestId("identity-nip")).toContainText("197905122005012001");

    // Gambar tanda tangan di kanvas (pola resmi signature-canvas)
    const canvas = pubPage.getByTestId("signature-canvas");
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    for (let s = 0; s < 2; s++) {
      await pubPage.mouse.move(box.x + 30, box.y + 50 + s * 40);
      await pubPage.mouse.down();
      for (let i = 1; i <= 12; i++) {
        await pubPage.mouse.move(box.x + 30 + i * ((box.width - 60) / 12), box.y + 50 + s * 40 + Math.sin(i) * 25, { steps: 2 });
      }
      await pubPage.mouse.up();
    }
    await expect(pubPage.getByTestId("signature-clear")).toBeEnabled();
    await shot(pubPage, "m941-03-public-narasumber.png");
    await pubPage.getByTestId("public-submit").click();
    await expect(pubPage.getByTestId("public-success")).toBeVisible({ timeout: 15_000 });
    await pubCtx.close();

    // 8. Monitoring terpisah Peserta vs Narasumber
    await page.getByTestId("tab-monitoring").click();
    await expect(page.getByTestId("mon-form")).toBeVisible();
    await page.getByTestId("mon-form").getByRole("button", { name: "Narasumber" }).click();
    await expect(page.getByTestId("m-R")).toHaveText("2");
    await expect(page.getByTestId("m-H")).toHaveText("1");
    await expect(page.getByTestId("m-B")).toHaveText("1");
    await shot(page, "m941-04-monitoring-narasumber.png");

    // Verifikasi a11y pada workspace monitoring FGD
    const a11yMon = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(a11yMon.violations.filter((v) => v.impact === "critical" || v.impact === "serious")).toEqual([]);

    // Tutup kembali gate Narasumber agar siap finalisasi
    await page.getByTestId("tab-absensi").click();
    await page.getByTestId("gate-NARASUMBER").getByRole("button", { name: /Ikuti jadwal/i }).click();
    await expect(page.getByTestId("gate-NARASUMBER")).toContainText(/Ditutup/i);

    // 9. Tab Dokumen → Daftar Hadir Peserta & Daftar Hadir Narasumber → Cetak / Simpan PDF (Portrait & Landscape)
    await page.getByTestId("tab-dokumen").click();
    await expect(page.getByTestId("doc-card-UMUM")).toContainText("Daftar Hadir Peserta");
    await expect(page.getByTestId("doc-card-NARASUMBER")).toContainText("Daftar Hadir Narasumber");
    await shot(page, "m941-05-workspace-dokumen-fgd.png");

    // Cetak Portrait pada tab terpisah (WP-3 M9.4.2)
    const [printPage] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByTestId("doc-print-NARASUMBER").click(),
    ]);
    await printPage.waitForLoadState("domcontentloaded");
    await expect(printPage).toHaveURL(/\/cetak\/dokumen.*jenis=NARASUMBER/);
    await expect(printPage.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await expect(printPage.getByTestId("print-sheet")).toContainText("Narasumber FGD Evaluasi Kurikulum Pelatihan Sintetis");
    await expect(printPage.getByTestId("print-sheet")).not.toContainText("FGD FGD");
    await expect(printPage.getByTestId("print-sheet")).not.toContainText("Waktu Mengajar");
    await expect(printPage.getByTestId("print-sheet")).toContainText("Dr. Sinta Narasumber Utama");
    await expect(printPage.getByTestId("print-sheet")).toContainText("Prof. Hendra Narasumber Eksternal");
    await shot(printPage, "m941-06-cetak-narasumber-portrait.png");

    // Verifikasi window.print() & hasilkan sampel PDF Portrait (automated Chromium print-to-PDF)
    await printPage.evaluate(() => {
      (window as unknown as { __p?: number }).__p = 0;
      window.print = () => {
        (window as unknown as { __p?: number }).__p = ((window as unknown as { __p?: number }).__p ?? 0) + 1;
      };
    });
    await printPage.getByTestId("print-trigger").click();
    expect(await printPage.evaluate(() => (window as unknown as { __p?: number }).__p)).toBe(1);
    await printPage.emulateMedia({ media: "print" });
    const pdfPortrait = await printPage.pdf({ preferCSSPageSize: true, printBackground: true, format: "A4", displayHeaderFooter: false });
    expect(pdfPortrait.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    writeFileSync(path.join(EVIDENCE_SAMPLES, "M941_FGD_Narasumber_A4_Portrait.pdf"), pdfPortrait);
    await printPage.emulateMedia({ media: "screen" });

    // Cetak Landscape + hasilkan sampel PDF Landscape
    await printPage.goto(`${BASE}/cetak/dokumen?sumber=kegiatan&kegiatan=${createdActivityId}&jenis=NARASUMBER&orientasi=landscape`);
    await expect(printPage.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await printPage.emulateMedia({ media: "print" });
    const pdfLandscape = await printPage.pdf({ preferCSSPageSize: true, printBackground: true, format: "A4", landscape: true, displayHeaderFooter: false });
    expect(pdfLandscape.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    writeFileSync(path.join(EVIDENCE_SAMPLES, "M941_FGD_Narasumber_A4_Landscape.pdf"), pdfLandscape);
    await printPage.emulateMedia({ media: "screen" });
    await printPage.close();

    // 10. Finalisasi Snapshot → Keluar dari Monitoring → Muncul di Arsip Final
    await page.goto(`${BASE}/kegiatan/${createdActivityId}`);
    await page.getByTestId("finalize-open").click();
    await page.getByLabel(/Alasan finalisasi/i).fill("Finalisasi FGD Narasumber E2E");
    await page.getByTestId("finalize-typed").fill("FINAL");
    await page.getByTestId("finalize-confirm").click();
    await expect(page.getByTestId("finalize-success")).toBeVisible({ timeout: 20_000 });

    // Monitoring Center tidak lagi menampilkan FGD FINAL
    await page.goto(`${BASE}/monitoring`);
    await expect(page.locator("body")).not.toContainText("FGD Evaluasi Kurikulum Pelatihan Sintetis");

    // Tab Arsip menampilkan arsip snapshot NARASUMBER
    await page.goto(`${BASE}/dokumen?tampil=arsip&jenis=NARASUMBER`);
    await expect(page.getByTestId("archive-center")).toContainText("FGD Evaluasi Kurikulum Pelatihan Sintetis");
    await expect(page.getByTestId("archive-center")).toContainText("Arsip Snapshot");
    await shot(page, "m941-07-arsip-fgd-narasumber.png");
  });
});
