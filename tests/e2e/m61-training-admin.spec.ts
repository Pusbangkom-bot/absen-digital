/**
 * E2E M6.1 — Administrasi Pendukung Pelatihan: Wizard, Workspace (Ringkasan/Partisipan/Jadwal/QR/Monitoring/
 * Dokumen/Pengaturan), form publik Seminar Kit & Check-in, Hapus Tanda Tangan dari Detail Monitoring.
 * DATA SINTETIS (DB uji). Screenshot: docs/milestones/M6.1/screenshots/. PDF: var/test-artifacts/m61-e2e/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m61");
const DL = path.join(process.cwd(), "var", "test-artifacts", "m61-e2e");
const AXE_OUT = path.join(process.cwd(), "var", "test-artifacts", "a11y");
for (const d of [SHOTS, DL, AXE_OUT]) mkdirSync(d, { recursive: true });

const shot = async (page: Page, name: string, fullPage = true) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
};
async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  writeFileSync(path.join(AXE_OUT, `m61-${label}.json`), JSON.stringify({ label, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })), passes: r.passes.length }, null, 2));
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
}
async function noBodyOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { timeout: 5_000 }).toBeLessThanOrEqual(0);
}
async function draw(page: Page) {
  await page.getByTestId("signature-canvas").scrollIntoViewIfNeeded();
  const box = (await page.getByTestId("signature-canvas").boundingBox())!;
  for (let s = 0; s < 2; s++) {
    await page.mouse.move(box.x + 30, box.y + 50 + s * 40);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 30 + i * ((box.width - 60) / 12), box.y + 50 + s * 40 + Math.sin(i) * 25, { steps: 2 });
    await page.mouse.up();
  }
}
async function pickName(page: Page, name: string) {
  await page.getByTestId("pick-name").click();
  await expect(page.getByTestId("name-picker")).toBeVisible();
  await page.getByTestId("name-search").fill(name.split(" ").slice(-1)[0]!);
  await page.getByTestId("name-option").filter({ hasText: name }).first().click();
  await expect(page.getByTestId("public-identity")).toBeVisible();
}

type Seed = { training: { id: string }; kitToken: string; checkToken: string; plain: { id: string }; draft: { id: string } };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m61.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}

test.describe.configure({ mode: "serial" });

test.describe("M6.1 Administrasi Pendukung Pelatihan", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("Wizard: bagian opsional OFF bawaan; aktifkan Seminar Kit → editor & isu kesiapan", async ({ page }) => {
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.draft.id}/wizard`);
    const sec = page.getByTestId("aux-settings");
    await expect(sec).toContainText("Administrasi Pendukung Pelatihan (opsional)");
    await expect(page.getByTestId("aux-toggle-SEMINAR_KIT")).not.toBeChecked();
    await expect(page.getByTestId("aux-toggle-CHECKIN")).not.toBeChecked();
    await shot(page, "01-wizard-aux-off.png");
    await page.getByTestId("aux-toggle-SEMINAR_KIT").check();
    await expect(page.getByTestId("kit-editor")).toBeVisible();
    await expect(page.getByTestId("aux-issues-SEMINAR_KIT")).toContainText("Daftar barang belum diatur.");
    await page.getByTestId("kit-item-input").first().fill("Tas pelatihan");
    await page.getByTestId("kit-add").click();
    await page.getByTestId("kit-item-input").nth(1).fill("Pulpen");
    await page.getByTestId("kit-save").click();
    await expect(page.getByTestId("kit-msg")).toContainText("Versi 1");
    await shot(page, "02-wizard-aux-kit-aktif.png");
    await axe(page, "wizard-aux");
  });

  test("Workspace: Ringkasan, Partisipan, Jadwal, QR 2×2, Pengaturan (versi & riwayat)", async ({ page }) => {
    await loginUi(page);
    const base = `${BASE}/kegiatan/${seed.training.id}`;
    await page.goto(base);
    await expect(page.getByTestId("aux-summary")).toContainText("Penerimaan Seminar Kit");
    await expect(page.getByTestId("aux-summary")).toContainText("Wisma Diklat Sintetis Blok Melati");
    await shot(page, "03-ringkasan-aux.png");
    await page.goto(`${base}?tab=partisipan`);
    await expect(page.getByTestId("roster-aux").first()).toBeVisible();
    await expect(page.getByTestId("roster-aux").filter({ hasText: "Kit: Lengkap" }).first()).toContainText("Check-in: Sudah");
    await shot(page, "04-partisipan-indikator.png");
    await page.goto(`${base}?tab=jadwal`);
    await expect(page.getByTestId("aux-schedule")).toContainText("Administrasi Pendukung");
    await shot(page, "05-jadwal-aux.png");
    await page.goto(`${base}?tab=absensi`);
    for (const f of ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"]) await expect(page.getByTestId(`qr-${f}`)).toBeVisible();
    await shot(page, "06-qr-empat-kartu.png");
    await page.goto(`${base}?tab=pengaturan`);
    await expect(page.getByTestId("kit-editor")).toContainText("Versi 2");
    await page.getByTestId("kit-history-toggle").click();
    await expect(page.getByTestId("kit-history").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("aux-location-locked")).toContainText("Lokasi tidak dapat diubah karena sudah terdapat catatan check-in.");
    await shot(page, "07-pengaturan-kit-riwayat.png");
    await axe(page, "pengaturan-aux");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await shot(page, "08-pengaturan-kit-dark.png");
    // Pelatihan tanpa form pendukung tidak berubah.
    await page.goto(`${BASE}/kegiatan/${seed.plain.id}?tab=absensi`);
    await expect(page.getByTestId("qr-SEMINAR_KIT")).toHaveCount(0);
    for (const w of [1024, 768, 390]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto(`${base}?tab=pengaturan`);
      await noBodyOverflow(page);
    }
  });

  test("Monitoring: pemilih 4 form, Per Peserta & Rekap Barang, Check-in, Detail OK & Hapus Tanda Tangan", async ({ page }) => {
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.training.id}?tab=monitoring`);
    const sel = page.getByTestId("mon-form");
    await expect(sel.getByRole("button")).toHaveText(["Peserta", "Pengajar", "Seminar Kit", "Check-in"]);
    // Pembelajaran: Detail → OK hanya menutup.
    await page.getByRole("button", { name: /Detail/ }).first().click();
    await expect(page.getByTestId("identity-dialog")).toBeVisible();
    await page.getByTestId("detail-ok").click();
    await expect(page.getByTestId("identity-dialog")).toHaveCount(0);
    await sel.getByRole("button", { name: "Seminar Kit" }).click();
    const kit = page.getByTestId("aux-monitoring-SEMINAR_KIT");
    await expect(kit.getByTestId("aux-R")).toHaveText("12");
    await expect(kit.getByTestId("aux-H")).toHaveText("6");
    await expect(kit.getByTestId("aux-complete")).toHaveText("3");
    await expect(kit.getByTestId("aux-partial")).toHaveText("3");
    await shot(page, "09-monitoring-kit-per-peserta.png");
    await axe(page, "monitoring-kit");
    await page.getByTestId("aux-view").getByRole("button", { name: "Rekap Barang" }).click();
    await expect(page.getByTestId("aux-items")).toContainText("Flashdisk");
    await shot(page, "10-monitoring-kit-rekap-barang.png");
    await page.getByTestId("aux-view").getByRole("button", { name: "Per Peserta" }).click();
    // Hapus Tanda Tangan.
    await page.getByTestId("aux-detail").first().click();
    const dlg = page.getByTestId("identity-dialog");
    await expect(dlg.getByTestId("detail-kit")).toBeVisible();
    await shot(page, "11-detail-ok-hapus.png", false);
    await dlg.getByTestId("detail-void").click();
    await expect(dlg.getByTestId("void-panel")).toContainText("Hapus tanda tangan?");
    await expect(dlg.getByTestId("void-panel")).toContainText("Riwayat tetap tersimpan.");
    await expect(dlg.getByTestId("void-confirm")).toBeDisabled();
    await expect(dlg.getByTestId("void-cancel")).toBeFocused();
    await dlg.getByTestId("void-reason-UJI_COBA").check();
    await shot(page, "12-konfirmasi-hapus.png", false);
    await dlg.getByTestId("void-confirm").click();
    await expect(page.getByTestId("void-toast")).toContainText("Tanda tangan berhasil dihapus dari daftar hadir aktif.");
    await expect(page.getByTestId("void-toast")).toContainText("Peserta dapat mengisi ulang melalui tautan yang sama.");
    await expect(kit.getByTestId("aux-H")).toHaveText("5");
    await shot(page, "13-setelah-hapus.png");
    expect(await withDb(async (c) => (await c.query(`select count(*)::int n from attendance_void`)).rows[0].n)).toBe(1);
    await sel.getByRole("button", { name: "Check-in" }).click();
    const chk = page.getByTestId("aux-monitoring-CHECKIN");
    await expect(chk.getByTestId("aux-H")).toHaveText("3");
    await expect(chk.getByTestId("aux-window")).toContainText("Wisma Diklat Sintetis Blok Melati");
    await shot(page, "14-monitoring-checkin.png");
    await page.setViewportSize({ width: 390, height: 860 });
    await noBodyOverflow(page);
    await shot(page, "15-monitoring-checkin-390.png");
  });

  test("Publik Seminar Kit (390): checklist tanpa centang bawaan, hitungan, kirim sebagian; sudah menandatangani", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 860 });
    await page.goto(`${BASE}/h/${seed.kitToken}`);
    await expect(page.getByTestId("public-form-title")).toHaveText("PENERIMAAN SEMINAR KIT");
    await pickName(page, "Peserta Kit H");
    const opts = page.getByTestId("kit-option");
    await expect(opts).toHaveCount(5);
    for (const cb of await page.getByTestId("kit-option").locator("input").all()) await expect(cb).not.toBeChecked();
    await expect(page.getByText("Centang hanya barang yang benar-benar Anda terima.")).toBeVisible();
    await draw(page);
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-alert")).toContainText("Centang minimal satu barang");
    await opts.nth(0).click();
    await opts.nth(3).click();
    await expect(page.getByTestId("kit-count")).toHaveText("2/5 barang dicentang");
    await expect(page.getByTestId("public-notice")).toContainText("centang barang berubah");
    await draw(page);
    await shot(page, "16-publik-kit-sebagian-390.png");
    await expect(page.getByTestId("public-submit")).toHaveText("Kirim Penerimaan Seminar Kit");
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toContainText("Penerimaan Seminar Kit berhasil dicatat");
    await expect(page.getByTestId("public-kit-receipt")).toHaveText("2/5 barang dicentang");
    await noBodyOverflow(page);
    await shot(page, "17-publik-kit-sukses-390.png");
    await page.getByTestId("public-back").click();
    await pickName(page, "Peserta Kit B");
    await page.getByTestId("kit-option").nth(0).click();
    await draw(page);
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-alert")).toBeVisible();
    await shot(page, "18-publik-kit-sudah-menandatangani.png");
    await axe(page, "publik-kit");
  });

  test("Publik Check-in: lokasi, jadwal, tanpa Lainnya, kirim (gelap)", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 860 });
    await page.goto(`${BASE}/h/${seed.checkToken}`);
    await expect(page.getByTestId("public-form-title")).toHaveText("CHECK-IN BUNGALOW/WISMA");
    await expect(page.getByTestId("public-location")).toContainText("Wisma Diklat Sintetis Blok Melati");
    await page.getByTestId("pick-name").click();
    await expect(page.getByTestId("name-other")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await pickName(page, "Peserta Kit J");
    await expect(page.getByTestId("public-window")).toContainText("Jadwal pengisian");
    await draw(page);
    await shot(page, "19-publik-checkin-dark-390.png");
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toContainText("Check-in berhasil dicatat");
    await axe(page, "publik-checkin");
  });

  test("Dokumen: kartu Seminar Kit & Check-in; unduh portrait & landscape (data terbaru setelah hapus)", async ({ page }) => {
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.training.id}?tab=dokumen`);
    await expect(page.getByTestId("doc-card-SEMINAR_KIT")).toContainText("Daftar Penerimaan Seminar Kit");
    await expect(page.getByTestId("doc-card-CHECKIN")).toContainText("Daftar Check-in");
    await shot(page, "20-dokumen-kartu-aux.png");
    for (const [kind, o] of [
      ["SEMINAR_KIT", "portrait"],
      ["SEMINAR_KIT", "landscape"],
      ["CHECKIN", "portrait"],
      ["CHECKIN", "landscape"],
    ] as const) {
      await page.getByTestId(`doc-orientation-${o}`).check({ force: true });
      const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), page.getByTestId(`doc-download-${kind}`).click()]);
      const file = path.join(DL, `${kind}-${o}.pdf`);
      await dl.saveAs(file);
      await expect(page.getByTestId(`doc-status-${kind}`)).toContainText("PDF siap diunduh");
    }
  });
});
