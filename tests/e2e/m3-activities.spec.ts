/**
 * E2E M3 — Activity Management & Scheduling (build produksi, DB uji, data SINTETIS).
 * Walkthrough lampiran UX §N: wizard pelatihan 5 langkah, draf resume, roster (master/massal/manual),
 * multi-pengajar, impor jadwal valid & gagal, peringatan mapel sama slot beda, publikasi dengan peringatan,
 * Workspace + QR pratinjau, tambah pascapublikasi (QR tetap), reopen per form/sesi, duplikasi, nonpelatihan harian + Lainnya.
 * Screenshot bukti: docs/milestones/M3/screenshots/ (tanpa PII asli, tanpa token utuh).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { customWorkbook } from "../support/xlsx-fixtures";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

// Sejak M4: bukti regresi M3 disimpan di folder M4 (screenshot M3 asli tidak ditimpa).
const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m3");
const AXE_OUT = path.join(process.cwd(), "var", "test-artifacts", "a11y");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(AXE_OUT, { recursive: true });
const shot = (page: Page, name: string, fullPage = true) => page.screenshot({ path: path.join(SHOTS, name), fullPage });
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function runSeed(mode: "seed" | "cleanup") {
  execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m3.ts", mode], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
    stdio: "pipe",
  });
}

const wibDay = (offset: number) => new Date(Date.now() + 7 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const YESTERDAY = wibDay(-1);
const TODAY = wibDay(0);
const TOMORROW = wibDay(1);

function scheduleBook(rows: Array<[string, string, string, string]>): Buffer {
  const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const cell = (ref: string, v: string) => `<c r="${ref}" t="str"><v>${v}</v></c>`;
  const head = `<row r="1">${cell("A1", "Tanggal")}${cell("B1", "Waktu Mulai")}${cell("C1", "Waktu Selesai")}${cell("D1", "Mata Pelatihan")}</row>`;
  const body = rows.map((r, i) => `<row r="${i + 2}">${cell(`A${i + 2}`, r[0])}${cell(`B${i + 2}`, r[1])}${cell(`C${i + 2}`, r[2])}${cell(`D${i + 2}`, r[3])}</row>`).join("");
  return customWorkbook({ sheets: [{ name: "Jadwal", xml: `<worksheet xmlns="${NS}"><sheetData>${head}${body}</sheetData></worksheet>` }] });
}

async function axe(page: Page, label: string) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  writeFileSync(path.join(AXE_OUT, `m3-${label}.json`), JSON.stringify({ label, url: page.url(), violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })), passes: r.passes.length }, null, 2));
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
}

async function saved(page: Page) {
  await expect(page.getByTestId("save-state")).toContainText("Draf tersimpan", { timeout: 15_000 });
}

async function pickUnit(page: Page, scope: ReturnType<Page["getByTestId"]>, name: string) {
  const box = scope.getByRole("combobox").first();
  await box.click();
  await box.fill(name.split(" ").pop()!);
  await page.getByRole("option", { name }).click();
}

async function qrPath(page: Page, form: string) {
  // M8 Closeout: QR lengkap berada di tab QR & Absensi (Ringkasan menampilkan panel Akses Absensi).
  await page.getByTestId("tab-absensi").click();
  return page.getByTestId(`qr-${form}`).locator("[data-testid=qr-matrix] path").getAttribute("d");
}

test.describe.configure({ mode: "serial" });

test.describe("M3 Smart Activity Wizard & Workspace", () => {
  let trainingUrl = "";

  test.beforeAll(() => runSeed("seed"));
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("wizard pelatihan: draf otomatis, roster master/massal/manual, Simpan & Keluar, resume", async ({ page }) => {
    await loginUi(page);
    await expect(page.getByTestId("dashboard-kpi")).toBeVisible();
    await shot(page, "01-dashboard.png");
    await page.getByTestId("dashboard-new-activity").click();
    await expect(page).toHaveURL(/\/kegiatan\/baru$/);
    await expect(page.getByRole("heading", { name: "Buat Kegiatan Baru", level: 1 })).toBeVisible();
    await page.getByTestId("category-PELATIHAN").click();
    await expect(page).toHaveURL(/\/kegiatan\/[0-9a-f-]{36}\/wizard$/);
    await saved(page);
    await page.getByTestId("info-name").fill("Microsoft Office Lanjutan Sintetis");
    await page.getByTestId("info-organizer").selectOption({ label: "Unit Penyelenggara Sintetis M3" });
    await page.getByTestId("info-start").fill(YESTERDAY);
    await page.getByTestId("info-end").fill(TOMORROW);
    await page.getByLabel("Tempat (opsional)").fill("Ruang Sintetis 1");
    await saved(page);
    await page.waitForTimeout(1000);
    await saved(page);
    await expect(page.getByText("Pelatihan: 2 daftar hadir — Peserta dan Pengajar")).toBeVisible();
    await shot(page, "02-wizard-1-informasi-light.png");
    trainingUrl = page.url();
    // Data tidak disimpan di localStorage (tanpa PII draf di peramban).
    const ls = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    expect(ls).not.toContain("Microsoft Office Lanjutan");

    await page.getByTestId("wizard-next").click();
    await expect(page.getByRole("heading", { name: "2. Daftar Peserta" })).toBeVisible();
    // Pilih dari master: 2 internal + 1 eksternal, pilihan bertahan lintas tab.
    await page.getByTestId("roster-pick-PESERTA").click();
    const picker = page.getByTestId("master-picker");
    await picker.getByLabel("Pilih Bunga Sintetis Lestari").check();
    await picker.getByLabel("Pilih Eko Sintetis Pratama").check();
    await expect(picker.getByText("Dewi Sintetis Nonaktif")).toHaveCount(0); // master nonaktif tidak dapat dipilih
    await picker.getByRole("tab", { name: "Eksternal" }).click();
    await picker.getByLabel("Pilih Kevin Fasilitator Sintetis").check();
    await expect(page.getByTestId("picker-selected")).toHaveText("3 dipilih");
    await shot(page, "03-picker-master.png", false);
    await page.getByTestId("picker-add").click();
    await expect(page.getByTestId("roster-toast")).toContainText("3 peserta ditambahkan");
    // Massal per unit: hanya aktif, lewati yang sudah ada.
    await page.getByTestId("roster-unit-PESERTA").click();
    const unit = page.getByTestId("unit-add");
    await pickUnit(page, unit, "Biro Sintetis Alfa");
    await expect(unit.getByTestId("unit-preview-counts")).toContainText("Pegawai aktif4");
    await expect(unit.getByTestId("unit-preview-counts")).toContainText("Sudah terdaftar2");
    await expect(unit.getByTestId("unit-preview-counts")).toContainText("Akan ditambahkan2");
    await shot(page, "04-tambah-per-unit.png", false);
    await unit.getByTestId("unit-add-confirm").click();
    await expect(page.getByTestId("roster-toast")).toContainText("2 peserta ditambahkan, 2 sudah terdaftar dilewati");
    // Manual (tersimpan pada kegiatan saja).
    await page.getByTestId("roster-manual-PESERTA").click();
    const manual = page.getByTestId("manual-entry");
    await manual.getByText("Eksternal", { exact: true }).click();
    await manual.getByLabel("Nama lengkap dan gelar *").fill("Lusi Manual Sintetis");
    await manual.getByLabel("Jabatan *").fill("Pemerhati Sintetis");
    await manual.getByLabel("Instansi *").fill("Komunitas Sintetis");
    await manual.getByLabel("NIP (bila ada)").fill("12345");
    await manual.getByRole("button", { name: "Simpan" }).click();
    await expect(manual.getByText("NIP harus 6–32 digit (terbaca 5 digit).")).toBeVisible();
    await shot(page, "05-input-manual-validasi.png", false);
    await manual.getByLabel("NIP (bila ada)").fill("");
    await manual.getByRole("button", { name: "Simpan" }).click();
    await expect(page.getByTestId("roster-count-PESERTA")).toHaveText("Peserta terdaftar: 6 (4 internal, 1 eksternal, 1 manual)");
    // Urutan administratif default: Kepala Badan Keahlian (Eselon I) teratas.
    await expect(page.getByTestId("roster-PESERTA").locator("tbody tr").first()).toContainText("Ardiansyah Sintetis");
    await shot(page, "06-wizard-2-peserta.png");

    // Simpan & Keluar → daftar → resume ke langkah terakhir.
    await page.getByTestId("wizard-save-exit").click();
    await expect(page).toHaveURL(/\/kegiatan$/);
    await expect(page.getByTestId("activity-table")).toContainText("Microsoft Office Lanjutan Sintetis");
    await expect(page.getByTestId("activity-table")).toContainText("Draf");
    await shot(page, "07-daftar-kegiatan-draf.png");
    await page.getByRole("link", { name: "Microsoft Office Lanjutan Sintetis" }).click();
    await expect(page.getByRole("heading", { name: "2. Daftar Peserta" })).toBeVisible();
    await expect(page.getByTestId("roster-count-PESERTA")).toContainText("Peserta terdaftar: 6");
  });

  test("jadwal & pengajar: ≥3 pengajar, mapel sama slot beda (peringatan), impor gagal & valid, publikasi dengan peringatan", async ({ page }) => {
    await loginUi(page);
    await page.goto(trainingUrl);
    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("training-schedule")).toBeVisible();
    await page.getByTestId("roster-pick-PENGAJAR").click();
    const picker = page.getByTestId("master-picker");
    await picker.getByLabel("Pilih Fitri Sintetis Anggraini").check();
    await picker.getByRole("tab", { name: "Eksternal" }).click();
    await picker.getByLabel("Pilih Prof. Irawan Narasumber Sintetis").check();
    await picker.getByLabel("Pilih Jelita Pengajar Tamu Sintetis").check();
    await page.getByTestId("picker-add").click();
    await expect(page.getByTestId("roster-count-PENGAJAR")).toContainText("Pengajar terdaftar: 3");

    await page.getByTestId("session-add").click();
    let dlg = page.getByTestId("session-dialog");
    await dlg.getByLabel("Mata Pelatihan *").fill("Microsoft Word Lanjutan");
    await dlg.getByLabel("Tanggal *").fill(YESTERDAY);
    await dlg.getByLabel("Mulai (WIB) *").fill("08:00");
    await dlg.getByLabel("Selesai (WIB) *").fill("10:15");
    for (const n of ["Fitri Sintetis Anggraini", "Prof. Irawan Narasumber Sintetis", "Jelita Pengajar Tamu Sintetis"]) await dlg.getByLabel(n, { exact: true }).check();
    await shot(page, "08-sesi-multi-pengajar.png", false);
    await dlg.getByTestId("session-save").click();
    await expect(page.getByTestId("schedule-toast")).toContainText("Sesi ditambahkan");

    await page.getByTestId("session-add").click();
    dlg = page.getByTestId("session-dialog");
    await dlg.getByLabel("Mata Pelatihan *").fill("Microsoft Word Lanjutan");
    await dlg.getByLabel("Tanggal *").fill(YESTERDAY);
    await dlg.getByLabel("Mulai (WIB) *").fill("10:30");
    await dlg.getByLabel("Selesai (WIB) *").fill("12:00");
    await dlg.getByLabel("Fitri Sintetis Anggraini", { exact: true }).check();
    await dlg.getByTestId("session-save").click();
    await expect(dlg.getByTestId("session-warning")).toContainText("sudah terjadwal pada tanggal yang sama");
    await shot(page, "09-peringatan-mapel-sama-slot-beda.png", false);
    await dlg.getByTestId("session-warning-ack").check();
    await dlg.getByTestId("session-save").click();
    await expect(page.getByTestId("schedule-warnings")).toContainText("Mata pelatihan sama pada tanggal yang sama");

    // Impor gagal: satu baris jam terbalik menahan seluruh berkas.
    await page.getByTestId("schedule-import-open").click();
    let imp = page.getByTestId("schedule-import");
    await imp.getByTestId("schedule-import-file").setInputFiles({ name: "jadwal-gagal.xlsx", mimeType: XLSX, buffer: scheduleBook([[TOMORROW, "08:00", "10:00", "Microsoft Excel Lanjutan"], [TOMORROW, "12:00", "11:00", "Jam Terbalik"]]) });
    await imp.getByTestId("schedule-import-check").click();
    await expect(imp.getByTestId("schedule-import-counts")).toContainText("Galat1");
    await expect(imp.getByTestId("schedule-import-commit")).toBeDisabled();
    await shot(page, "10-impor-jadwal-gagal.png", false);
    await imp.getByRole("button", { name: "Batalkan impor" }).click();
    // Impor valid.
    await page.getByTestId("schedule-import-open").click();
    imp = page.getByTestId("schedule-import");
    await imp.getByTestId("schedule-import-file").setInputFiles({ name: "jadwal.xlsx", mimeType: XLSX, buffer: scheduleBook([[TOMORROW, "08:00", "10:00", "Microsoft Excel Lanjutan"], [TOMORROW, "10:30", "12:00", "Microsoft PowerPoint Lanjutan"]]) });
    await imp.getByTestId("schedule-import-check").click();
    await expect(imp.getByTestId("schedule-import-counts")).toContainText("Sesi baru2");
    await shot(page, "11-impor-jadwal-valid.png", false);
    await imp.getByTestId("schedule-import-commit").click();
    await expect(page.getByTestId("schedule-toast")).toContainText("2 sesi ditambahkan dari Excel");
    await expect(page.getByTestId("session-row")).toHaveCount(4);
    await shot(page, "12-wizard-3-jadwal-pengajar.png");

    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("tolerance-settings")).toBeVisible();
    await shot(page, "13-wizard-4-absensi.png");
    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("review-step")).toBeVisible();
    await expect(page.getByTestId("publish-warnings")).toContainText("2 sesi belum memiliki pengajar");
    await expect(page.getByTestId("publish")).toBeDisabled();
    await shot(page, "14-wizard-5-tinjau-peringatan.png");
    await page.getByTestId("publish-ack").check();
    await page.getByTestId("publish").click();
    await expect(page.getByTestId("publish-success")).toContainText("QR daftar hadir tersedia di Ruang Kerja Kegiatan");
    await page.getByTestId("open-workspace").click();
    // Ringkasan: panel Akses Absensi (ringkasan jenis + status), tanpa label uji coba/lokal.
    await expect(page.getByTestId("access-panel")).toBeVisible();
    await expect(page.getByTestId("access-PESERTA")).toBeVisible();
    await expect(page.getByTestId("access-PENGAJAR")).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/UJI COBA|uji coba \/ lokal|APP_BASE_URL|localhost|M9/i);
    await shot(page, "15-workspace-ringkasan-qr-dua.png");
    await page.getByTestId("access-open-absensi").click();
    await expect(page.getByTestId("qr-PESERTA")).toBeVisible();
    await expect(page.getByTestId("qr-PENGAJAR")).toBeVisible();
    await expect(page.getByTestId("qr-PESERTA").locator("[data-testid=qr-matrix] path")).toHaveAttribute("d", /M/);
  });

  test("pascapublikasi: tambah peserta & pengajar (QR identik), reopen peserta sesi lampau tanpa memengaruhi pengajar/sesi lain", async ({ page }) => {
    await loginUi(page);
    const ws = trainingUrl.replace(/\/wizard$/, "");
    await page.goto(ws);
    const before = { p: await qrPath(page, "PESERTA"), t: await qrPath(page, "PENGAJAR") };
    expect(before.p).toBeTruthy();
    await page.getByTestId("tab-partisipan").click();
    await page.getByTestId("roster-pick-PESERTA").click();
    await page.getByTestId("master-picker").getByLabel("Pilih Gilang Sintetis Saputra").check();
    await page.getByTestId("picker-add").click();
    await expect(page.getByTestId("roster-toast")).toContainText("Ditandai sebagai tambahan setelah publikasi; QR tetap sama");
    await expect(page.getByTestId("roster-PESERTA").locator("table").getByText("Setelah publikasi", { exact: true })).toBeVisible();
    await shot(page, "16-tambah-peserta-pascapublikasi.png");
    await page.getByTestId("tab-pengajar").click();
    await page.getByTestId("roster-pick-PENGAJAR").click();
    await page.getByTestId("master-picker").getByLabel("Pilih Hana Sintetis Kusuma").check();
    await page.getByTestId("picker-add").click();
    await expect(page.getByTestId("roster-count-PENGAJAR")).toContainText("Pengajar terdaftar: 4");
    // Tugaskan pengajar baru ke sesi lampau: alasan wajib.
    await page.getByTestId("tab-jadwal").click();
    await page.getByRole("button", { name: /Ubah sesi Microsoft Word Lanjutan 10\.30/ }).click();
    const dlg = page.getByTestId("session-dialog");
    await dlg.getByLabel("Hana Sintetis Kusuma", { exact: true }).check();
    await expect(dlg.getByText("Sesi ini sudah berlalu")).toBeVisible();
    await dlg.getByLabel("Alasan perubahan *").fill("Pengajar pendamping terlupa dicatat");
    await dlg.getByTestId("session-save").click();
    await expect(page.getByTestId("schedule-toast")).toContainText("Sesi diperbarui");
    await shot(page, "17-tugaskan-pengajar-sesi-lampau.png");

    await page.getByTestId("tab-ringkasan").click();
    expect(await qrPath(page, "PESERTA")).toBe(before.p);
    expect(await qrPath(page, "PENGAJAR")).toBe(before.t);

    await page.getByTestId("tab-absensi").click();
    const board = page.getByTestId("gate-board");
    const firstRow = board.getByTestId("gate-row").first();
    await expect(firstRow.getByTestId("gate-PESERTA")).toContainText("Ditutup");
    await firstRow.getByRole("button", { name: /Buka kembali Peserta/ }).click();
    await page.getByRole("alertdialog").getByLabel("Alasan *").fill("Peserta hadir pagi belum menandatangani");
    await page.getByRole("alertdialog").getByRole("button", { name: "Buka kembali" }).click();
    await expect(firstRow.getByTestId("gate-PESERTA")).toContainText("Terbuka");
    await expect(firstRow.getByTestId("gate-PESERTA")).toContainText("Dibuka manual");
    await expect(firstRow.getByTestId("gate-PENGAJAR")).toContainText("Ditutup");
    await expect(board.getByTestId("gate-row").nth(1).getByTestId("gate-PESERTA")).toContainText("Ditutup");
    await shot(page, "18-reopen-peserta-pengajar-tetap-tutup.png");
    const audit = await withDb((c) => c.query(`SELECT count(*)::int n FROM audit_log WHERE action = 'activity.gate.reopen_past'`));
    expect(audit.rows[0].n).toBe(1);
    await axe(page, "workspace-absensi");
  });

  test("duplikasi: draf baru, token baru, tanggal wajib ditinjau, asal utuh", async ({ page }) => {
    await loginUi(page);
    await page.goto(trainingUrl.replace(/\/wizard$/, ""));
    const srcQr = await qrPath(page, "PESERTA");
    await page.getByTestId("workspace-duplicate").click();
    const dlg = page.getByTestId("duplicate-dialog");
    await dlg.getByLabel("Geser tanggal (hari, opsional)").fill("7");
    await shot(page, "19-duplikasi-dialog.png", false);
    await dlg.getByTestId("duplicate-submit").click();
    await expect(page).toHaveURL(/\/kegiatan\/[0-9a-f-]{36}\/wizard$/);
    expect(page.url()).not.toBe(trainingUrl);
    await expect(page.getByText("Hasil duplikasi — tanggal wajib ditinjau")).toBeVisible();
    await page.getByRole("button", { name: /Publikasi/ }).first().click();
    await expect(page.getByTestId("publish-errors")).toContainText("tinjau dan konfirmasi tanggal");
    await shot(page, "20-duplikasi-tinjau-tanggal.png");
    await page.goto(trainingUrl.replace(/\/wizard$/, ""));
    expect(await qrPath(page, "PESERTA")).toBe(srcQr);
  });

  test("nonpelatihan harian + Lainnya: satu daftar hadir, tanpa mapel/pengajar, publikasi tanpa peserta", async ({ page }) => {
    await loginUi(page);
    await page.goto("/kegiatan/baru");
    await page.getByTestId("category-RAPAT_KOORDINASI").click();
    await expect(page).toHaveURL(/\/wizard$/);
    await page.getByTestId("info-name").fill("Rapat Koordinasi Sintetis");
    await page.getByTestId("info-organizer").selectOption({ label: "Unit Penyelenggara Sintetis M3" });
    await page.getByTestId("info-start").fill(TODAY);
    await page.getByTestId("info-end").fill(TOMORROW);
    await saved(page);
    await page.waitForTimeout(500);
    await page.getByTestId("wizard-next").click();
    await expect(page.getByText("Nonpelatihan boleh melanjutkan tanpa peserta awal")).toBeVisible();
    await page.getByTestId("wizard-next").click();
    const nt = page.getByTestId("nontraining-schedule");
    await nt.getByTestId("mode-SEKALI").check();
    await nt.getByTestId("nontraining-save").click();
    await expect(nt.getByTestId("nontraining-saved")).toContainText("1 sesi");
    await shot(page, "21-nonpelatihan-sekali.png");
    await nt.getByTestId("mode-HARIAN").check();
    await nt.getByLabel(/^Mulai .*/).last().fill("13:00");
    await nt.getByLabel(/^Selesai .*/).last().fill("16:00");
    await nt.getByTestId("nontraining-save").click();
    await expect(nt.getByTestId("nontraining-saved")).toContainText("2 sesi (harian)");
    await shot(page, "22-nonpelatihan-harian.png");
    await expect(page.getByText("Mata Pelatihan", { exact: true })).toHaveCount(0);
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("other-toggle").getByRole("checkbox").check();
    await shot(page, "23-nonpelatihan-lainnya.png");
    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("publish-warnings")).toContainText("Lainnya");
    await page.getByTestId("publish-ack").check();
    await page.getByTestId("publish").click();
    await page.getByTestId("open-workspace").click();
    // Ringkasan 1 QR: thumbnail QR yang dapat dipindai di panel Akses Absensi.
    await expect(page.getByTestId("access-panel").locator("[data-testid=qr-matrix]")).toBeVisible();
    await shot(page, "24a-workspace-nonpelatihan-ringkasan.png");
    await page.getByTestId("tab-absensi").click();
    await expect(page.getByTestId("qr-UMUM")).toBeVisible();
    await expect(page.getByTestId("qr-PESERTA")).toHaveCount(0);
    await expect(page.getByTestId("tab-pengajar")).toHaveCount(0);
    await shot(page, "24-workspace-nonpelatihan-qr-satu.png");
  });

  test("tampilan: dark mode, ponsel 360 px, keyboard; axe daftar & wizard", async ({ page }) => {
    await loginUi(page);
    await page.goto("/kegiatan");
    await axe(page, "daftar-kegiatan");
    await page.evaluate(() => localStorage.setItem("absen-theme", "dark"));
    await page.goto(trainingUrl.replace(/\/wizard$/, "") + "?tab=jadwal");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByTestId("training-schedule")).toBeVisible();
    await shot(page, "25-workspace-jadwal-dark.png");
    await page.goto("/kegiatan/baru");
    await shot(page, "26-wizard-1-dark.png");
    await axe(page, "wizard-baru-dark");
    await page.evaluate(() => localStorage.setItem("absen-theme", "light"));
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/kegiatan");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, "27-daftar-ponsel-360.png");
    await page.goto("/kegiatan/baru");
    await expect(page.getByText("Langkah 1 dari 5")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, "28-wizard-ponsel-360.png");
    await page.setViewportSize({ width: 1440, height: 900 });
    // Keyboard: kategori dapat dipilih dengan Tab + Enter; fokus terlihat.
    await page.goto("/kegiatan/baru");
    await page.getByTestId("category-RAPAT_KOORDINASI").focus();
    await expect(page.getByTestId("category-RAPAT_KOORDINASI")).toBeFocused();
    const outline = await page.getByTestId("category-RAPAT_KOORDINASI").evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe("none");
  });

  test("keamanan: tanpa sesi 401, tanpa CSRF 403, rute publik /h/{token} hanya untuk kegiatan terpublikasi, token tidak di HTML admin", async ({ page, playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: BASE });
    expect((await anon.get("/api/admin/activities")).status()).toBe(401);
    expect((await anon.post("/api/admin/activities", { data: {}, headers: { Origin: BASE } })).status()).toBe(401);
    // M4: token kegiatan DRAF tetap 404; token acak 404.
    const draftToken = await withDb(async (c) => (await c.query(`SELECT f.token FROM attendance_form f JOIN activity a ON a.id = f.activity_id WHERE a.status = 'DRAF' LIMIT 1`)).rows[0]?.token as string | undefined);
    if (draftToken) expect((await anon.get(`/h/${draftToken}`)).status()).toBe(404);
    expect((await anon.get(`/h/${"Q".repeat(43)}`)).status()).toBe(404);
    const token = await withDb(async (c) => (await c.query(`SELECT token FROM attendance_form LIMIT 1`)).rows[0].token as string);
    await loginUi(page);
    const noCsrf = await page.request.post("/api/admin/activities", { data: { createKey: crypto.randomUUID(), categoryCode: "RAPAT_KOORDINASI" }, headers: { Origin: BASE } });
    expect(noCsrf.status()).toBe(403);
    await page.goto(trainingUrl.replace(/\/wizard$/, ""));
    const html = await page.content();
    expect(html.includes(token)).toBe(false);
    const ids = await withDb(async (c) => (await c.query(`SELECT id FROM activity ORDER BY created_at LIMIT 2`)).rows.map((r) => r.id as string));
    // IDOR: sesi kegiatan lain lewat kegiatan ini → 404.
    const foreignSession = await withDb(async (c) => (await c.query(`SELECT id FROM session WHERE activity_id = $1 LIMIT 1`, [ids[0]])).rows[0]?.id as string | undefined);
    if (foreignSession && ids[1]) {
      const r = await page.evaluate(async ([aid, sid]) => (await fetch(`/api/admin/activities/${aid}/sessions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", sessionId: sid, version: 1, reason: "x" }) })).status, [ids[1], foreignSession]);
      expect([403, 404]).toContain(r);
    }
    await anon.dispose();
  });
});
