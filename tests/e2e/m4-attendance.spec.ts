/**
 * E2E M4 — Attendance Engine, QR & E-sign + Minor Enhancement Database Pegawai (DATA SINTETIS, DB uji).
 * Screenshot bukti: docs/milestones/M4/screenshots/ (token & identitas sintetis; tanpa data asli).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { decodePng } from "../../src/shared/image/png";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

// Sejak M5: bukti regresi M4 disimpan di folder M5 (screenshot M4 asli tidak ditimpa).
const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m4");
const AXE_OUT = path.join(process.cwd(), "var", "test-artifacts", "a11y");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(AXE_OUT, { recursive: true });
const shot = (page: Page, name: string, fullPage = true) => page.screenshot({ path: path.join(SHOTS, name), fullPage });

type Seed = {
  training: { id: string; peserta: string; pengajar: string; sessions: Record<string, string>; entries: Record<string, string>; formIds: Record<string, string> };
  upcoming: { id: string; peserta: string };
  closed: { id: string; peserta: string };
  meeting: { id: string; umum: string; sessions: Record<string, string>; formIds: Record<string, string> };
  draft: { peserta: string };
  protectedPersons: string[];
};

function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m4.ts", mode], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}

async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  writeFileSync(path.join(AXE_OUT, `m4-${label}.json`), JSON.stringify({ label, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })), passes: r.passes.length }, null, 2));
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
}

async function draw(page: Page, strokes = 2) {
  await page.getByTestId("signature-canvas").scrollIntoViewIfNeeded();
  const box = (await page.getByTestId("signature-canvas").boundingBox())!;
  for (let s = 0; s < strokes; s++) {
    await page.mouse.move(box.x + 30, box.y + 50 + s * 40);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 30 + i * ((box.width - 60) / 12), box.y + 50 + s * 40 + Math.sin(i) * 25, { steps: 2 });
    await page.mouse.up();
  }
}

async function pickName(page: Page, name: string, nth = 0) {
  await page.getByTestId("pick-name").click();
  await expect(page.getByTestId("name-picker")).toBeVisible();
  await page.getByTestId("name-search").fill(name.split(" ").slice(-1)[0]!);
  await page.getByTestId("name-option").filter({ hasText: name }).nth(nth).click();
  await expect(page.getByTestId("public-identity")).toBeVisible();
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    // Dikecualikan: respons 4xx yang memang diuji, dan CSP memblok <style> scroll-lock Radix (known issue pra-M4, RSK-49).
    if (m.type() === "error" && !/status of 4\d\d/.test(m.text()) && !/Applying inline style violates the following Content Security Policy directive 'style-src/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

test.describe.configure({ mode: "serial" });

test.describe("M4 pengisian publik & admin", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("peserta (360 px, terang): pilih nama → identitas NIP utuh → pilih sesi → TTD → sukses; kembali = kanvas kosong; ganda ditolak", async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 360, height: 800 });
    const res = await page.goto(`/h/${seed.training.peserta}`);
    expect(res!.status()).toBe(200);
    const h = res!.headers();
    expect(h["x-robots-tag"]).toContain("noindex");
    expect(h["cache-control"]).toContain("no-store");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    // HTML awal tidak memuat NIP siapa pun.
    const html = await page.content();
    for (const n of ["198001012099041001", "12345678901234567890123456789012", "1234567890123456"]) expect(html).not.toContain(n);
    await expect(page.getByTestId("public-form-title")).toHaveText("DAFTAR HADIR PESERTA");
    await expect(page.getByTestId("public-open-badge")).toContainText("Absensi sedang dibuka");
    await shot(page, "01-publik-peserta-awal-light-360.png");
    await page.getByTestId("pick-name").click();
    await expect(page.getByTestId("name-option").first()).toBeVisible();
    // Nama identik dibedakan dengan unit (bukan NIP).
    await expect(page.getByTestId("name-option").filter({ hasText: "Instansi Fiktif Lain" })).toHaveCount(1);
    await shot(page, "02-publik-pilih-nama-360.png");
    await page.keyboard.press("Escape");
    await pickName(page, "Peserta Simulasi Bunga");
    await expect(page.getByTestId("identity-nip")).toHaveText("12345678901234567890123456789012");
    // Dua sesi terbuka → pilihan eksplisit (mapel + tanggal + jam).
    await expect(page.getByTestId("session-option")).toHaveCount(2);
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-alert")).toBeVisible();
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Word Lanjutan" }).click();
    await page.getByTestId("public-submit").click();
    await expect(page.getByText("Silakan tanda tangani daftar hadir.").first()).toBeVisible();
    await shot(page, "03-publik-ttd-kosong-ditolak-360.png");
    await draw(page);
    await shot(page, "04-publik-siap-kirim-360.png");
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toContainText("Kehadiran berhasil dicatat");
    await expect(page.getByTestId("public-success")).toContainText("Microsoft Word Lanjutan");
    await shot(page, "05-publik-sukses-360.png");
    await page.getByTestId("public-back").click();
    await pickName(page, "Peserta Simulasi Bunga");
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Word Lanjutan" }).click();
    expect(await page.getByTestId("signature-canvas").evaluate((c: HTMLCanvasElement) => c.toDataURL())).toBe(await page.evaluate(() => {
      const c = document.querySelector("[data-testid=signature-canvas]") as HTMLCanvasElement;
      const e = document.createElement("canvas");
      e.width = c.width;
      e.height = c.height;
      return e.toDataURL();
    }));
    await draw(page);
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-alert")).toContainText("Kehadiran pada sesi ini sudah tercatat.");
    await shot(page, "06-publik-ganda-360.png");
    // Sesi lain (mapel berbeda, hari sama) diterima dengan TTD baru.
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Excel Lanjutan" }).click();
    await draw(page, 3);
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toBeVisible();
    expect(errors).toEqual([]);
    const ls = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    expect(ls).not.toMatch(/\d{6,}|data:image/);
  });

  test("ganti nama menghapus TTD draf; ingat nama → reload memilih ulang setelah validasi; lupakan", async ({ page }) => {
    await page.goto(`/h/${seed.training.peserta}`);
    await pickName(page, "Peserta Simulasi Dimas");
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Word Lanjutan" }).click();
    await draw(page);
    await pickName(page, "Peserta Simulasi Citra");
    await expect(page.getByTestId("public-notice")).toContainText("Tanda tangan dihapus karena nama berubah");
    await page.getByTestId("remember-name").check();
    await page.reload();
    await expect(page.getByTestId("public-identity")).toBeVisible();
    await expect(page.getByTestId("pick-name")).toContainText("Peserta Simulasi Citra");
    await expect(page.getByTestId("identity-nip")).toHaveText("-");
    const ls = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("absen-digital:ingat:")));
    expect(ls).toHaveLength(1);
    expect(ls[0]![1]).toMatch(/^[0-9a-f-]{36}$/);
    await shot(page, "07-publik-ingat-nama.png");
    await page.getByTestId("remember-name").uncheck();
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("absen-digital:ingat:")).length)).toBe(0);
  });

  test("kanvas: input sentuh (emulasi CDP, pointerType touch) & rotasi orientasi tanpa kehilangan goresan", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true, locale: "id-ID" });
    const page = await ctx.newPage();
    await page.goto(`/h/${seed.training.peserta}`);
    await page.getByTestId("pick-name").tap();
    await page.getByTestId("name-search").fill("Citra");
    await page.getByTestId("name-option").filter({ hasText: "Peserta Simulasi Citra" }).tap();
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Excel Lanjutan" }).tap();
    const canvas = page.getByTestId("signature-canvas");
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    const cdp = await ctx.newCDPSession(page);
    const pt = (x: number, y: number) => [{ x: box.x + x, y: box.y + y, radiusX: 2, radiusY: 2, force: 0.5, id: 1 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pt(30, 60) });
    for (let i = 1; i <= 15; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pt(30 + i * 18, 60 + Math.sin(i / 2) * 40) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId("signature-clear")).toBeEnabled();
    // Rotasi ke lanskap: goresan dipertahankan (digambar ulang), lalu kirim.
    await page.setViewportSize({ width: 780, height: 360 });
    await expect(page.getByTestId("signature-clear")).toBeEnabled();
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success").or(page.getByTestId("public-alert"))).toBeVisible();
    expect(await page.getByTestId("public-alert").count() ? await page.getByTestId("public-alert").innerText() : "OK").toBe("OK");
    await ctx.close();
  });

  test("klik ganda → satu catatan; timeout setelah commit → 'belum dapat dipastikan' → kirim ulang = sukses (replay)", async ({ page }) => {
    await page.goto(`/h/${seed.training.peserta}`);
    await pickName(page, "Peserta Simulasi Dimas");
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Word Lanjutan" }).click();
    await draw(page);
    await page.getByTestId("public-submit").dblclick();
    await expect(page.getByTestId("public-success")).toBeVisible();
    const n1 = await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM attendance_record WHERE roster_entry_id = $1`, [seed.training.entries.p5])).rows[0].count));
    expect(n1).toBe(1);
    await page.getByTestId("public-back").click();
    await pickName(page, "Peserta Simulasi Dimas");
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Excel Lanjutan" }).click();
    await draw(page);
    let aborted = false;
    await page.route("**/api/public/attendance", async (route) => {
      const body = route.request().postData() ?? "";
      if (!aborted && body.includes('"action":"submit"')) {
        aborted = true;
        await route.fetch(); // server meng-commit
        await route.abort("timedout"); // respons hilang di jalan
        return;
      }
      await route.continue();
    });
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-alert")).toContainText("belum dapat dipastikan");
    await expect(page.getByTestId("public-submit")).toHaveText("Kirim Ulang");
    await shot(page, "08-publik-timeout-kirim-ulang.png");
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toBeVisible();
    const n2 = await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM attendance_record WHERE roster_entry_id = $1`, [seed.training.entries.p5])).rows[0].count));
    expect(n2).toBe(2);
  });

  test("sesi ditutup setelah menggambar → ditolak tanpa penyimpanan; dibuka lagi → kirim ulang berhasil", async ({ page }) => {
    await page.goto(`/h/${seed.training.peserta}`);
    await pickName(page, "Peserta Simulasi A", 0);
    await page.getByTestId("session-option").filter({ hasText: "Microsoft Excel Lanjutan" }).click();
    await draw(page);
    await withDb((c) => c.query(`UPDATE session_form_policy SET mode = 'PAKSA_TUTUP' WHERE session_id = $1 AND form_id = $2`, [seed.training.sessions.s2, seed.training.formIds.PESERTA]));
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-alert")).toContainText("Absensi telah ditutup. Kehadiran belum tercatat.");
    await withDb((c) => c.query(`UPDATE session_form_policy SET mode = 'PAKSA_BUKA' WHERE session_id = $1 AND form_id = $2`, [seed.training.sessions.s2, seed.training.formIds.PESERTA]));
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toBeVisible();
  });

  test("pengajar (gelap): hanya penugasan sesi terbuka; tanpa opsi Lainnya", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/h/${seed.training.pengajar}`);
    await expect(page.getByTestId("public-form-title")).toHaveText("DAFTAR HADIR PENGAJAR");
    await page.getByTestId("pick-name").click();
    await expect(page.getByTestId("name-option")).toHaveCount(1);
    await expect(page.getByTestId("name-option")).toContainText("Pengajar Simulasi A");
    await expect(page.getByTestId("name-other")).toHaveCount(0);
    await page.getByTestId("name-option").click();
    await expect(page.getByTestId("session-option")).toHaveCount(1);
    await expect(page.getByText("Hanya satu sesi yang sedang dibuka — sudah terpilih.")).toBeVisible();
    await draw(page);
    await shot(page, "09-publik-pengajar-dark.png");
    await axe(page, "publik-pengajar-dark");
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toBeVisible();
    await shot(page, "10-publik-pengajar-sukses-dark.png");
  });

  test("nonpelatihan + Lainnya: isian manual langsung tercatat; NIP terdaftar diarahkan pilih nama", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/h/${seed.meeting.umum}`);
    await expect(page.getByTestId("public-form-title")).toHaveText("DAFTAR HADIR");
    await page.getByTestId("pick-name").click();
    await page.getByTestId("name-other").click();
    await expect(page.getByTestId("public-other")).toBeVisible();
    await page.getByLabel("Nama lengkap dan gelar").fill("Tamu Sintetis, S.T.");
    await page.getByLabel("NIP (jika memiliki)").fill("198501012099011001");
    await page.getByLabel("Jabatan").fill("Peneliti Sintetis");
    await page.getByLabel("Asal Instansi").fill("Lembaga Tamu Sintetis");
    await draw(page);
    await page.getByTestId("public-submit").click();
    await expect(page.getByText("NIP ini sudah terdaftar pada daftar hadir. Pilih nama Anda dari daftar.")).toBeVisible();
    await page.getByLabel("NIP (jika memiliki)").fill("");
    await shot(page, "11-publik-lainnya-360.png");
    await page.getByTestId("public-submit").click();
    await expect(page.getByTestId("public-success")).toContainText("Tamu Sintetis, S.T.");
    await shot(page, "12-publik-lainnya-sukses-360.png");
    await axe(page, "publik-lainnya-sukses");
    const persons = await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM person WHERE full_name = 'Tamu Sintetis, S.T.'`)).rows[0].count));
    expect(persons).toBe(0);
  });

  test("status: belum dibuka, ditutup, token tidak valid/draf (404 netral); axe halaman publik terang", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 760 });
    await page.goto(`/h/${seed.upcoming.peserta}`);
    await expect(page.getByTestId("public-status-BELUM_DIBUKA")).toContainText("Absensi belum dibuka");
    await shot(page, "13-publik-belum-dibuka.png");
    await page.goto(`/h/${seed.closed.peserta}`);
    await expect(page.getByTestId("public-status-DITUTUP")).toContainText("Absensi sedang ditutup");
    await shot(page, "14-publik-ditutup.png");
    await axe(page, "publik-ditutup");
    for (const t of [seed.draft.peserta, "Q".repeat(43), "pendek"]) {
      const r = await page.goto(`/h/${t}`);
      expect(r!.status()).toBe(404);
      await expect(page.getByTestId("public-invalid")).toContainText("Tautan daftar hadir tidak tersedia");
    }
    await shot(page, "15-publik-tautan-tidak-valid.png");
    await page.goto(`/h/${seed.training.peserta}`);
    await expect(page.getByTestId("pick-name")).toBeVisible();
    await axe(page, "publik-peserta-light");
  });

  test("admin: QR tanpa label uji coba, status pengisian, unduh PNG → dekode = URL byte-for-byte, salin tautan; catatan kehadiran read-only", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.training.id}?tab=absensi`);
    await expect(page.getByTestId("qr-PESERTA").getByTestId("qr-status-badge")).toHaveText("Pengisian dibuka");
    await expect(page.getByTestId("qr-PESERTA").getByTestId("qr-status")).toContainText("Berlangsung:");
    await expect(page.locator("main")).not.toContainText(/UJI COBA|Token …|APP_BASE_URL|localhost:|menjelang M9/);
    await page.getByTestId("qr-download-PESERTA").click();
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("qr-png-PESERTA").click()]);
    expect(dl.suggestedFilename()).toBe("QR-Daftar-Hadir-Peserta.png");
    const file = await dl.path();
    const png = decodePng(readFileSync(file!), { maxBytes: 5_000_000, maxWidth: 4000, maxHeight: 4000 });
    const qr = jsQR(new Uint8ClampedArray(png.rgba.buffer, png.rgba.byteOffset, png.rgba.byteLength), png.width, png.height);
    expect(qr?.data).toBe(`${BASE}/h/${seed.training.peserta}`);
    await page.getByTestId("qr-copy-PESERTA").click();
    await expect(page.getByTestId("qr-copy-PESERTA")).toContainText("Tautan disalin");
    // Umpan balik kontekstual keterjangkauan (APP_BASE_URL localhost pada uji) — hanya setelah menyalin.
    await expect(page.getByTestId("qr-feedback-PESERTA")).toContainText("Tautan ini hanya dapat dibuka pada perangkat ini.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${BASE}/h/${seed.training.peserta}`);
    await expect(page.getByTestId("attendance-log")).toBeVisible();
    await expect(page.getByTestId("attendance-total")).not.toHaveText("0");
    await shot(page, "16-admin-qr-dan-catatan.png");
    await page.getByTestId("attendance-row").first().getByRole("button", { name: /Lihat bukti Peserta/ }).click();
    await expect(page.getByTestId("receipt-dialog")).toBeVisible();
    await expect(page.getByTestId("receipt-row").first()).toBeVisible();
    await expect(page.getByTestId("receipt-dialog")).not.toContainText("198001012099041001");
    await shot(page, "17-admin-bukti-penerimaan.png", false);
    await page.keyboard.press("Escape");
    await axe(page, "admin-absensi");
    // Roster: yang sudah mengisi tidak dapat dikeluarkan; tidak ada aksi edit/hapus TTD.
    await page.goto(`/kegiatan/${seed.training.id}?tab=partisipan`);
    // M6 (DEC-146): badge "Sudah mengisi N×" diganti Compact Attendance Progress n/N.
    await expect(page.getByTestId("roster-progress").filter({ hasText: /^[1-9]\d*\/\d+ sesi/ }).first()).toBeVisible();
    await shot(page, "18-admin-roster-sudah-mengisi.png");
    // Nonpelatihan: entri Lainnya tampil dengan badge.
    await page.goto(`/kegiatan/${seed.meeting.id}?tab=partisipan`);
    await expect(page.getByText("Lainnya", { exact: true }).first()).toBeVisible();
  });
});

test.describe("M4 Database Pegawai — kolom & hapus massal", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("urutan kolom, pilih halaman (indeterminate), pilih semua hasil filter, filter berubah = reset, pratinjau dilindungi → pilih ulang → hapus", async ({ page }) => {
    await loginUi(page);
    await page.goto("/pegawai");
    const heads = await page.getByTestId("person-table").locator("thead th").allInnerTexts();
    expect(heads.map((h) => h.trim().toUpperCase())).toEqual(["", "NO.", "NAMA", "NIP", "GOLONGAN", "JABATAN", "UNIT KERJA", "STATUS", "AKSI"]);
    await expect(page.getByTestId("selected-count")).toHaveText("0 dipilih");
    await page.getByTestId("select-row").nth(0).check();
    await expect(page.getByTestId("select-page")).toHaveJSProperty("indeterminate", true);
    await page.getByTestId("select-page").check();
    await expect(page.getByTestId("selected-count")).toHaveText("25 dipilih");
    // Pilihan lintas halaman (ID stabil).
    await page.getByRole("button", { name: "Halaman berikutnya" }).click();
    await expect(page).toHaveURL(/hal=2/);
    await page.getByTestId("select-row").nth(0).check();
    await expect(page.getByTestId("selected-count")).toHaveText("26 dipilih");
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "19-pegawai-kolom-dan-pilihan.png");
    await page.getByTestId("clear-selection").click();
    await expect(page.getByTestId("selected-count")).toHaveText("0 dipilih");
    // Pilih semua hasil filter, lalu ubah filter → pilihan direset.
    await page.getByTestId("select-all-filtered").click();
    await expect(page.getByTestId("selected-count")).toHaveText("60 dipilih");
    await expect(page.getByTestId("selected-scope")).toContainText("seluruh Database Pegawai");
    await page.getByLabel("Filter status").selectOption("ACTIVE");
    await expect(page.getByTestId("selected-count")).toHaveText("0 dipilih");
    await page.getByLabel("Filter status").selectOption("");
    await expect(page).not.toHaveURL(/status=/);
    // Halaman 1: 25 baris termasuk 2 pegawai yang dipakai roster → seluruh batch ditahan.
    await page.goto("/pegawai");
    await page.getByTestId("select-page").check();
    await page.getByTestId("bulk-delete").click();
    const dlg = page.getByTestId("bulk-delete-dialog");
    await expect(dlg.getByTestId("bulk-summary")).toContainText("25 pegawai dipilih");
    await expect(dlg.getByTestId("bulk-protected")).toContainText("Seluruh penghapusan ditahan");
    await shot(page, "20-pegawai-pratinjau-hapus-dilindungi.png", false);
    await axe(page, "pegawai-pratinjau-hapus");
    await dlg.getByTestId("bulk-reselect").click();
    await expect(dlg.getByTestId("bulk-summary")).toContainText("23 dapat dihapus");
    await expect(dlg.getByTestId("bulk-summary")).toContainText("0 dilindungi");
    await shot(page, "21-pegawai-pilih-ulang-konfirmasi.png", false);
    await dlg.getByTestId("bulk-confirm").click();
    await expect(page.getByRole("status").filter({ hasText: "23 pegawai dihapus permanen." })).toBeVisible();
    const left = await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM person WHERE kind = 'INTERNAL'`)).rows[0].count));
    expect(left).toBe(37);
    const prot = await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM person WHERE id = ANY($1::uuid[])`, [seed.protectedPersons])).rows[0].count));
    expect(prot).toBe(2);
    // Seluruh database: konfirmasi ketik.
    await page.getByTestId("select-all-filtered").click();
    await page.getByTestId("bulk-delete").click();
    await expect(dlg.getByTestId("bulk-protected")).toBeVisible();
    await dlg.getByTestId("bulk-reselect").click();
    await expect(dlg.getByTestId("bulk-typed")).toBeVisible();
    await expect(dlg.getByTestId("bulk-confirm")).toBeDisabled();
    await shot(page, "22-pegawai-konfirmasi-ketik.png", false);
    await dlg.getByRole("button", { name: "Batal" }).click();
    expect(await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM person WHERE kind = 'INTERNAL'`)).rows[0].count))).toBe(37);
  });

  test("ponsel 360 px: checkbox & aksi dapat disentuh tanpa luapan; keyboard memilih baris", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await loginUi(page);
    await page.goto("/pegawai");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const box = page.getByRole("checkbox", { name: /^Pilih Pegawai Sintetis/ }).first();
    await expect(box).toBeVisible();
    await box.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("selected-count")).toHaveText("1 dipilih");
    await shot(page, "23-pegawai-mobile-360.png");
  });
});
