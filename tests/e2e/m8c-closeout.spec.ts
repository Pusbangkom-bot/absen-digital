/**
 * E2E M8 Closeout lewat BROWSER (build uji, DB uji, DATA SINTETIS):
 *  - QR: Ringkasan (panel Akses Absensi) & QR & Absensi untuk 1/2/3/4 jenis daftar hadir; status pengisian dari gate server;
 *    tanpa label Uji Coba/Lokal, token, localhost, APP_BASE_URL, M9; dekode QR hasil RENDER (layar) & UNDUHAN (PNG) semua
 *    jenis = URL instance ini; unduh SVG; dialog Perbesar QR (fokus kembali); menu unduh keyboard; tab lengket tanpa tumpang
 *    tindih saat scroll; 360/390/768/1024/1280/1440/1920 terang & gelap; axe.
 *  - Riwayat Aktivitas: pilih baris/halaman (indeterminate), lintas halaman, pilih seluruh hasil filter, Hapus Terpilih,
 *    Hapus Semua (melampaui filter), alasan wajib, fokus awal Batal, toast, keadaan kosong, aktivitas baru tampil lagi,
 *    penelusuran audit lengkap; seluler; axe.
 *  - Isolasi sesi: cookie terikat host (localhost ≠ 127.0.0.1).
 * Screenshot: docs/milestones/M8/screenshots/closeout/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { decodePng } from "../../src/shared/image/png";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m8c");
mkdirSync(SHOTS, { recursive: true });
type Seed = { one: { id: string; token: string }; two: { id: string; peserta: string; pengajar: string }; three: { id: string }; four: { id: string; tokens: Record<string, string> } };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m8c.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}
const shot = async (page: Page, name: string, fullPage = true) => {
  await page.waitForTimeout(300);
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
/** Dekode QR dari PNG (render layar atau unduhan) → teks. */
function decode(buf: Buffer): string | null {
  const png = decodePng(buf, { maxBytes: 20_000_000, maxWidth: 4000, maxHeight: 4000 });
  return jsQR(new Uint8ClampedArray(png.rgba.buffer, png.rgba.byteOffset, png.rgba.byteLength), png.width, png.height)?.data ?? null;
}
const DEV_TEXT = /UJI COBA|uji coba \/ lokal|Token …|APP_BASE_URL|localhost|menjelang M9|Jangan dibagikan untuk kegiatan resmi|domain produksi/i;

test.describe.configure({ mode: "serial" });

test.describe("M8 Closeout — QR proporsional & Riwayat Aktivitas", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("1 QR (Rakor harian, 16 peserta, 5 sesi): Ringkasan Akses Absensi + QR & Absensi panel lebar; status benar; tanpa narasi pengembangan; semua lebar & tema", async ({ page }) => {
    test.setTimeout(180_000);
    await loginUi(page);
    for (const t of ["light", "dark"] as const) {
      for (const w of [360, 390, 768, 1024, 1280, 1440, 1920]) {
        await at(page, w, t, `${BASE}/kegiatan/${seed.one.id}`);
        await expect(page.getByTestId("access-panel")).toBeVisible();
        await expect(page.getByTestId("access-panel").getByTestId("qr-status-badge")).toHaveText("Pengisian dibuka");
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        if ([390, 1024, 1440, 1920].includes(w) || (w === 360 && t === "light")) await shot(page, `c01-ringkasan-1qr-${w}-${t}.png`);
        await at(page, w, t, `${BASE}/kegiatan/${seed.one.id}?tab=absensi`);
        await expect(page.getByTestId("qr-UMUM").getByTestId("qr-status-badge")).toHaveText("Pengisian dibuka");
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        if ([390, 1024, 1440, 1920].includes(w) || (w === 360 && t === "light")) await shot(page, `c02-absensi-1qr-${w}-${t}.png`);
      }
    }
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.one.id}?tab=absensi`);
    const panel = page.getByTestId("qr-UMUM");
    await expect(panel).toContainText("QR Daftar Hadir");
    await expect(panel).toContainText("Daftar hadir harian · 5 sesi");
    await expect(panel.getByTestId("qr-status")).toContainText("Berlangsung:");
    await expect(panel.getByTestId("qr-open-count")).toHaveText("1");
    await expect(page.locator("main")).not.toContainText(DEV_TEXT);
    // Proporsi desktop: QR ≥ 200 px dan panel memakai lebar konten (bukan kartu sempit).
    const qrBox = await panel.getByTestId("qr-matrix").boundingBox();
    const panelBox = await panel.boundingBox();
    const mainBox = await page.locator("main").boundingBox();
    expect(qrBox!.width).toBeGreaterThanOrEqual(200);
    expect(panelBox!.width).toBeGreaterThan(mainBox!.width * 0.85);
    // Kontrol buka/tutup tepat setelah panel QR; label awam; akses Monitoring.
    await expect(page.getByTestId("gate-board")).toBeVisible();
    await expect(page.getByTestId("gate-board").getByRole("button", { name: /Tutup sekarang/ }).first()).toBeVisible();
    await expect(page.getByTestId("absensi-open-monitoring")).toBeVisible();
    // Dekode QR hasil RENDER = URL instance ini.
    const rendered = await panel.getByTestId("qr-matrix").screenshot();
    expect(decode(rendered)).toBe(`${BASE}/h/${seed.one.token}`);
    await axe(page);
  });

  test("Unduh QR (menu PNG/SVG, keyboard), Salin Tautan + pesan kontekstual, Perbesar QR (dialog, fokus kembali)", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.one.id}?tab=absensi`);
    const trigger = page.getByTestId("qr-download-UMUM");
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu", { name: "Format unduhan QR" })).toBeVisible();
    await expect(page.getByTestId("qr-png-UMUM")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("qr-svg-UMUM")).toBeFocused();
    await shot(page, "c03-menu-unduh-qr-1440-light.png", false);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    const [svg] = await Promise.all([page.waitForEvent("download"), page.getByTestId("qr-svg-UMUM").click()]);
    expect(svg.suggestedFilename()).toBe("QR-Daftar-Hadir.svg");
    expect(readFileSync((await svg.path())!, "utf8")).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    await expect(page.getByTestId("qr-feedback-UMUM")).toContainText("QR (SVG) diunduh.");
    await page.getByTestId("qr-copy-UMUM").click();
    await expect(page.getByTestId("qr-copy-UMUM")).toContainText("Tautan disalin");
    await expect(page.getByTestId("qr-feedback-UMUM")).toContainText("Tautan ini hanya dapat dibuka pada perangkat ini.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${BASE}/h/${seed.one.token}`);
    await shot(page, "c04-salin-tautan-kontekstual-1440-light.png", false);
    const open = page.getByTestId("qr-expand-open-UMUM");
    await open.click();
    const dlg = page.getByTestId("qr-expand-UMUM");
    await expect(dlg).toBeVisible();
    const big = await dlg.getByTestId("qr-matrix-large").boundingBox();
    expect(big!.width).toBeGreaterThanOrEqual(360);
    expect(decode(await dlg.getByTestId("qr-matrix-large").screenshot())).toBe(`${BASE}/h/${seed.one.token}`);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "c05-perbesar-qr-1440-dark.png", false);
    await axe(page, "[data-testid=qr-expand-UMUM]");
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
  });

  test("2/3/4 QR: Ringkasan ringkas (jenis + status) dan grid berimbang 2 kolom; urutan Peserta, Pengajar, Seminar Kit, Check-in; dekode render & unduhan semua jenis", async ({ page }) => {
    test.setTimeout(240_000);
    await loginUi(page);
    const cases: Array<[string, string, string[]]> = [
      ["2qr", seed.two.id, ["PESERTA", "PENGAJAR"]],
      ["3qr", seed.three.id, ["PESERTA", "PENGAJAR", "SEMINAR_KIT"]],
      ["4qr", seed.four.id, ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"]],
    ];
    for (const [key, id, types] of cases) {
      for (const t of ["light", "dark"] as const) {
        await at(page, 1440, t, `${BASE}/kegiatan/${id}`);
        for (const f of types) await expect(page.getByTestId(`access-${f}`)).toBeVisible();
        await expect(page.getByTestId("access-panel").locator("[data-testid=qr-matrix]")).toHaveCount(0);
        await expect(page.locator("main")).not.toContainText(DEV_TEXT);
        await shot(page, `c06-ringkasan-${key}-1440-${t}.png`);
        await at(page, 1440, t, `${BASE}/kegiatan/${id}?tab=absensi`);
        const order = await page.getByTestId("qr-grid").locator(":scope > article").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
        expect(order).toEqual(types.map((f) => `qr-${f}`));
        await shot(page, `c07-absensi-${key}-1440-${t}.png`);
      }
      for (const w of [390, 768]) {
        await at(page, w, "light", `${BASE}/kegiatan/${id}?tab=absensi`);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await shot(page, `c08-absensi-${key}-${w}-light.png`);
      }
    }
    // Status: kit besok → belum dibuka; empat jenis hari ini → dibuka.
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.three.id}?tab=absensi`);
    await expect(page.getByTestId("qr-SEMINAR_KIT").getByTestId("qr-status-badge")).toHaveText("Pengisian belum dibuka");
    await expect(page.getByTestId("qr-SEMINAR_KIT").getByTestId("qr-status")).toContainText("Sesi berikutnya:");
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.four.id}?tab=absensi`);
    for (const f of ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"]) {
      const card = page.getByTestId(`qr-${f}`);
      await expect(card.getByTestId("qr-status-badge")).toHaveText("Pengisian dibuka");
      const url = `${BASE}/h/${seed.four.tokens[f]}`;
      expect(decode(await card.getByTestId("qr-matrix").screenshot())).toBe(url);
      await page.getByTestId(`qr-download-${f}`).click();
      const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId(`qr-png-${f}`).click()]);
      expect(decode(readFileSync((await dl.path())!))).toBe(url);
    }
    // Grid dua kolom berimbang pada desktop.
    const a = await page.getByTestId("qr-PESERTA").boundingBox();
    const b = await page.getByTestId("qr-PENGAJAR").boundingBox();
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    expect(Math.abs(a!.width - b!.width)).toBeLessThan(2);
    await axe(page);
  });

  test("tab lengket tidak menimpa judul global saat scroll; fokus terlihat; keyboard antar-tab", async ({ page }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.four.id}`);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(300);
    const header = await page.locator("header").first().boundingBox();
    const tabs = await page.getByRole("tablist").boundingBox();
    expect(tabs!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
    await shot(page, "c09-ringkasan-scroll-tab-lengket-1440-light.png", false);
    await at(page, 390, "dark", `${BASE}/kegiatan/${seed.four.id}`);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(300);
    const h2 = await page.locator("header").first().boundingBox();
    const t2 = await page.getByRole("tablist").boundingBox();
    expect(t2!.y).toBeGreaterThanOrEqual(h2!.y + h2!.height);
    await shot(page, "c09-ringkasan-scroll-tab-lengket-390-dark.png", false);
    await page.getByTestId("tab-ringkasan").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("tab-partisipan")).toBeFocused();
  });

  test("Riwayat Aktivitas: pilih/hapus terpilih (lintas halaman), pilih seluruh hasil filter, Hapus Semua, kosong, aktivitas baru, penelusuran lengkap", async ({ page }) => {
    test.setTimeout(180_000);
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/riwayat`);
    await expect(page.getByTestId("log-toolbar")).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/uji coba/i);
    const total0 = Number((await page.getByTestId("log-count").innerText()).replace(/\D/g, ""));
    await expect(page.getByTestId("log-delete-selected")).toBeDisabled();
    // Pilih satu baris → indeterminate pada header.
    await page.getByTestId("log-row-select").first().check();
    expect(await page.getByTestId("log-select-page").evaluate((e) => (e as HTMLInputElement).indeterminate)).toBe(true);
    await expect(page.getByTestId("log-selected-count")).toHaveText("1 dipilih");
    // Lintas halaman: pilih satu di halaman 2 → "2 dipilih (1 di halaman lain)".
    await page.getByTestId("log-next").click();
    await expect(page).toHaveURL(/hal=2/);
    await page.getByTestId("log-row-select").first().check();
    await expect(page.getByTestId("log-selected-count")).toHaveText("2 dipilih (1 di halaman lain)");
    await shot(page, "c10-riwayat-pilih-lintas-halaman-1440-light.png");
    await page.getByTestId("log-delete-selected").click();
    const dlg = page.getByTestId("log-delete-dialog");
    await expect(dlg).toContainText("Hapus Riwayat Terpilih?");
    await expect(dlg).toContainText("Riwayat ini dihapus dari tampilan. Catatan audit yang dilindungi tetap tersimpan.");
    await expect(page.getByTestId("log-delete-count")).toHaveText("2");
    await expect(dlg.getByRole("button", { name: "Batal" })).toBeFocused();
    await page.getByTestId("log-delete-confirm").click();
    await expect(dlg.getByText("Alasan wajib diisi")).toBeVisible();
    await dlg.getByLabel("Alasan singkat *").fill("Entri percobaan");
    await shot(page, "c11-riwayat-dialog-hapus-terpilih-1440-light.png", false);
    await axe(page, "[data-testid=log-delete-dialog]");
    await page.getByTestId("log-delete-confirm").click();
    await expect(page.getByTestId("log-delete-dialog")).toHaveCount(0);
    await expect(page.getByTestId("log-toast")).toContainText("2 entri riwayat dihapus dari tampilan.");
    await expect(page.getByTestId("log-count")).toHaveText(`${total0 - 2} aktivitas`);
    await expect(page.getByTestId("log-selected-count")).toHaveText("Belum ada yang dipilih");
    // Pilih halaman → tawaran pilih seluruh hasil filter (jumlah akurat).
    await page.getByTestId("log-group").selectOption("AKSES");
    await expect(page).toHaveURL(/aksi=AKSES/);
    await page.getByTestId("log-select-page").check();
    const offer = page.getByTestId("log-select-filter-offer");
    if (await offer.isVisible()) {
      await page.getByTestId("log-select-filter").click();
      await expect(page.getByTestId("log-selected-count")).toContainText("hasil filter dipilih");
    }
    await page.getByTestId("log-delete-selected").click();
    await expect(page.getByTestId("log-delete-dialog")).toContainText(/hasil filter|Entri yang Anda pilih/);
    await page.getByTestId("log-delete-dialog").getByRole("button", { name: "Batal" }).click();
    // Hapus Semua dengan filter aktif → dijelaskan melampaui filter; peristiwa terlindungi tetap tampil.
    await page.getByTestId("log-delete-all").click();
    const all = page.getByTestId("log-delete-dialog");
    await expect(all).toContainText("Hapus Semua Riwayat?");
    await expect(all).toContainText("termasuk entri yang tidak tampil karena filter");
    await expect(all).toContainText("catatan terlindungi");
    await all.getByLabel("Alasan singkat *").fill("Bersihkan daftar percobaan");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "c12-riwayat-dialog-hapus-semua-1440-dark.png", false);
    await page.getByTestId("log-delete-confirm").click();
    await expect(page.getByTestId("log-delete-dialog")).toHaveCount(0);
    await expect(page.getByTestId("log-toast")).toContainText("entri riwayat dihapus dari tampilan.");
    await page.goto(`${BASE}/riwayat`);
    const rows = page.getByTestId("log-row");
    // Tersisa: peristiwa terlindungi (+ aktivitas sah yang tercatat SETELAH pembersihan, bila ada).
    await expect(rows.first()).toBeVisible();
    await expect(page.locator("main")).toContainText("Penahanan pemusnahan diaktifkan");
    expect(await page.getByTestId("log-row-select").count()).toBeLessThanOrEqual(3);
    await shot(page, "c13-riwayat-setelah-hapus-semua-1440-dark.png");
    // Aktivitas berikutnya tampil normal (logout/login tercatat sebagai Keluar/Masuk).
    await withDb((c) => c.query(`INSERT INTO "audit_log" ("actor_kind", "action", "entity_type") VALUES ('ADMIN', 'activity.publish', 'activity')`));
    await page.reload();
    await expect(page.getByTestId("log-row").first()).toContainText("Kegiatan dipublikasikan");
    // Penelusuran audit lengkap (hanya baca): entri tersembunyi bertanda, catatan pembersihan tampil.
    await page.getByTestId("log-trace").click();
    await expect(page).toHaveURL(/lengkap=1/);
    await expect(page.getByTestId("log-toolbar")).toHaveCount(0);
    await expect(page.locator("main")).toContainText("Dihapus dari tampilan");
    await expect(page.locator("main")).toContainText("Riwayat dibersihkan dari tampilan");
    await page.emulateMedia({ colorScheme: "light" });
    await shot(page, "c14-riwayat-penelusuran-lengkap-1440-light.png");
    await axe(page);
    // Seluler: toolbar membungkus, tanpa scroll horizontal.
    await at(page, 390, "light", `${BASE}/riwayat`);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "c15-riwayat-390-light.png");
  });

  test("isolasi sesi: cookie sesi terikat host — login di localhost tidak terkirim ke 127.0.0.1 (instance UAT memakai host berbeda)", async ({ page, context }) => {
    await loginUi(page);
    const port = new URL(BASE).port;
    const local = await context.cookies(`http://localhost:${port}`);
    const loop = await context.cookies(`http://127.0.0.1:${port}`);
    expect(local.some((c) => /ad_sess/.test(c.name))).toBe(true);
    expect(loop.some((c) => /ad_sess/.test(c.name))).toBe(false);
  });
});
