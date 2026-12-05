/**
 * E2E M8 Final Recovery lewat BROWSER (build uji, DB uji, DATA SINTETIS):
 *  A. Jadwal Penerimaan Seminar Kit pada pelatihan TERPUBLIKASI yang belum punya jadwal: Simpan jadwal → alasan diminta
 *     (aturan server sejak publikasi) → tersimpan → terbaca konsisten di Pengaturan, Ringkasan, Jadwal, QR & Absensi,
 *     Finalisasi (bukan "belum diatur") setelah reload & login ulang; penolakan server SELALU tampil (tanpa sukses palsu).
 *  B. Monitoring Matriks 1/2/5/10/20/30 sesi: proporsi, jendela sesi, total Isian tetap, tanpa tumpang tindih sticky.
 * Screenshot: docs/milestones/M8/screenshots/final-recovery/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m8r");
mkdirSync(SHOTS, { recursive: true });
type Seed = Record<"kit" | "mat1" | "mat2" | "mat5" | "mat10" | "mat20" | "mat30" | "nonHarian", { id: string }>;
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m8r.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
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
async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
}
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: "serial" });

test.describe("M8 Final Recovery", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("A. Jadwal Seminar Kit pertama kali pada pelatihan terpublikasi: tersimpan & terbaca konsisten (reload, login ulang)", async ({ page }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.kit.id}`);
    await expect(page.getByTestId("aux-summary")).toContainText("Belum diatur");
    await expect(page.getByTestId("finalization-panel")).toContainText("Jadwal Penerimaan Seminar Kit belum diatur");
    await shot(page, "r01-kit-sebelum-ringkasan-1440-light.png");
    await page.getByTestId("tab-pengaturan").click();
    const win = page.getByTestId("aux-window-SEMINAR_KIT");
    await win.getByLabel("Tanggal mulai").fill(wib(0));
    await win.getByLabel("Jam mulai").fill("13:00");
    await win.getByLabel("Tanggal selesai").fill(wib(1));
    await win.getByLabel("Jam selesai").fill("09:00");
    await page.getByTestId("aux-window-save-SEMINAR_KIT").click();
    // Kegiatan sudah dipublikasikan → alasan diminta dalam satu dialog (sebelum: Belum diatur → sesudah).
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toBeVisible();
    await expect(page.getByTestId("aux-window-confirm")).toContainText("Belum diatur");
    await dlg.getByRole("button", { name: "Simpan jadwal" }).click();
    await expect(dlg.getByText(/Alasan perubahan jadwal wajib diisi/)).toBeVisible(); // penolakan tampil, tidak senyap
    await dlg.getByLabel("Alasan perubahan jadwal *").fill("Penerimaan kit H-1 di sekretariat");
    await shot(page, "r02-kit-dialog-alasan-1440-light.png", false);
    await dlg.getByRole("button", { name: "Simpan jadwal" }).click();
    await expect(dlg).toHaveCount(0);
    await expect(win).toContainText("Jadwal pengisian disimpan.");
    await expect(page.getByTestId("aux-issues-SEMINAR_KIT")).toHaveCount(0);
    // DB: satu jendela aktif tersimpan.
    const rows = await withDb((c) => c.query(`SELECT count(*)::int n FROM "session" s JOIN "attendance_form" f ON f.id = s.aux_form_id WHERE f.activity_id = $1 AND f.form_type = 'SEMINAR_KIT' AND s.status = 'ACTIVE'`, [seed.kit.id]));
    expect(rows.rows[0].n).toBe(1);
    // Konsisten di semua bagian tanpa muat ulang manual.
    await page.getByTestId("tab-ringkasan").click();
    await expect(page.getByTestId("aux-summary")).not.toContainText("Belum diatur");
    await expect(page.getByTestId("aux-summary")).toContainText("13:00");
    await expect(page.getByTestId("finalization-panel")).not.toContainText("belum diatur");
    await shot(page, "r03-kit-sesudah-ringkasan-1440-light.png");
    // Reload + login ulang.
    await page.reload();
    await expect(page.getByTestId("aux-summary")).toContainText("13:00");
    await page.context().clearCookies();
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.kit.id}?tab=absensi`);
    await expect(page.getByTestId("qr-SEMINAR_KIT").getByTestId("qr-status-badge")).not.toHaveText("Belum siap");
    await page.goto(`${BASE}/kegiatan/${seed.kit.id}?tab=jadwal`);
    await expect(page.locator("main")).toContainText("13:00");
    await page.goto(`${BASE}/kegiatan/${seed.kit.id}?tab=pengaturan`);
    await expect(page.getByTestId("aux-window-SEMINAR_KIT").getByLabel("Jam mulai")).toHaveValue("13:00");
    // Jadwal tidak sah ditolak dengan pesan field; tidak ada sukses palsu.
    await page.getByTestId("aux-window-SEMINAR_KIT").getByLabel("Jam selesai").fill("08:00");
    await page.getByTestId("aux-window-SEMINAR_KIT").getByLabel("Tanggal selesai").fill(wib(0));
    await page.getByTestId("aux-window-save-SEMINAR_KIT").click();
    const d2 = page.getByRole("alertdialog");
    await d2.getByLabel("Alasan perubahan jadwal *").fill("Coba jadwal terbalik");
    await d2.getByRole("button", { name: "Ubah jadwal" }).click();
    await expect(page.getByTestId("aux-window-SEMINAR_KIT")).toContainText(/selesai|sesudah|setelah/i);
    await expect(page.getByTestId("aux-window-SEMINAR_KIT")).not.toContainText("Jadwal pengisian diubah.");
    await axe(page);
  });

  test("B. Monitoring Matriks 1/2/5/10/20/30 sesi: proporsional, kolom adaptif, Isian tetap, tanpa luapan & tanpa tab menimpa header", async ({ page }) => {
    test.setTimeout(360_000);
    await loginUi(page);
    const cases: Array<[keyof Seed, number]> = [["mat1", 1], ["mat2", 2], ["mat5", 5], ["mat10", 10], ["mat20", 20], ["mat30", 30]];
    for (const [key, n] of cases) {
      for (const w of [360, 390, 768, 1024, 1280, 1440, 1920]) {
        const theme = w === 390 || w === 1920 ? "dark" : "light";
        await at(page, w, theme, `${BASE}/kegiatan/${seed[key].id}?tab=monitoring`);
        await page.getByTestId("mon-mode").getByRole("button", { name: "Matriks" }).click();
        await expect(page.getByTestId("matrix-row").first()).toBeVisible();
        const visible = await page.getByTestId("matrix-col").count();
        expect(visible).toBeGreaterThanOrEqual(Math.min(n, 2));
        expect(visible).toBeLessThanOrEqual(Math.min(n, 8));
        await expect(page.getByTestId("matrix-range")).toHaveText(`Sesi 1–${visible} dari ${n}`);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        // Proporsi: kolom Nama tidak menyerap sisa lebar (≤ 260 px), tabel tidak meregang melebihi isinya.
        const nameW = (await page.locator("[data-testid=matrix-scroll] thead th").first().boundingBox())!.width;
        expect(nameW).toBeLessThanOrEqual(262);
        if (w >= 1024) {
          const tableW = (await page.locator("[data-testid=matrix-scroll] table").boundingBox())!.width;
          const panelW = (await page.getByTestId("monitoring-panel").boundingBox())!.width;
          if (n <= 2 && w >= 1280) expect(tableW).toBeLessThan(panelW - 100); // tidak meregang selebar panel lebar
          expect(nameW).toBeLessThanOrEqual(tableW * 0.4 + 1); // Nama tidak menyerap sebagian besar tabel
          if (w >= 1280) expect(visible).toBeGreaterThanOrEqual(Math.min(n, 4)); // desktop lebar: minimal 4 sesi bila tersedia
          else expect(visible).toBeGreaterThanOrEqual(Math.min(n, 3));
        }
        if ([1, 5, 30].includes(n) && [390, 1440].includes(w)) await shot(page, `r1${n === 1 ? "1" : n === 5 ? "2" : "3"}-matriks-${n}sesi-${w}-${theme}.png`);
      }
    }
    // 30 sesi @1440: pindah kelompok (tombol & lompat) — Isian per orang tidak berubah; posisi bertahan saat lebar berubah.
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.mat30.id}?tab=monitoring`);
    await page.getByTestId("mon-mode").getByRole("button", { name: "Matriks" }).click();
    const isian0 = await page.getByTestId("matrix-isian").first().innerText();
    const per = await page.getByTestId("matrix-col").count();
    await page.getByTestId("matrix-next").click();
    await expect(page.getByTestId("matrix-range")).toHaveText(`Sesi ${per + 1}–${2 * per} dari 30`);
    expect(await page.getByTestId("matrix-isian").first().innerText()).toBe(isian0);
    await page.getByTestId("matrix-jump").selectOption({ index: (await page.getByTestId("matrix-jump").locator("option").count()) - 1 });
    await expect(page.getByTestId("matrix-range")).toContainText("dari 30");
    await expect(page.getByTestId("matrix-range")).toContainText("–30 dari 30");
    expect(await page.getByTestId("matrix-isian").first().innerText()).toBe(isian0);
    await expect(page.locator('[data-status="DIBATALKAN"]').first()).toBeVisible();
    await page.getByTestId("matrix-jump").selectOption({ index: 1 });
    await expect(page.getByTestId("matrix-range")).toHaveText(`Sesi ${per + 1}–${2 * per} dari 30`);
    const firstShown = Number(((await page.getByTestId("matrix-range").innerText()).match(/Sesi (\d+)/) ?? [])[1]);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.waitForTimeout(600);
    const after = (await page.getByTestId("matrix-range").innerText()).match(/Sesi (\d+)–(\d+)/)!;
    expect(Number(after[1])).toBeLessThanOrEqual(firstShown);
    expect(Number(after[2])).toBeGreaterThanOrEqual(firstShown);
    // Gulir halaman: pita tab lengket tepat di bawah header (tidak menimpa), latar pita hampir opak.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(600);
    await expect(page.getByTestId("matrix-row").first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    const header = (await page.locator("header").first().boundingBox())!;
    const band = (await page.getByTestId("workspace-tabs-bar").boundingBox())!;
    expect(band.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
    expect(band.y).toBeLessThanOrEqual(header.y + header.height + 1); // tanpa celah: konten tidak tampak di antara header & tab
    const bg = await page.getByTestId("workspace-tabs-bar").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toMatch(/rgba\(.*, 0(\.\d+)?\)$|transparent/); // pita opak
    await shot(page, "r14-matriks-30sesi-tergulir-1440-light.png", false);
    await page.emulateMedia({ colorScheme: "dark" });
    await at(page, 390, "dark", `${BASE}/kegiatan/${seed.mat30.id}?tab=monitoring`);
    await page.getByTestId("mon-mode").getByRole("button", { name: "Matriks" }).click();
    await expect(page.getByTestId("matrix-row").first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    const h2 = (await page.locator("header").first().boundingBox())!;
    const b2 = (await page.getByTestId("workspace-tabs-bar").boundingBox())!;
    expect(b2.y).toBeGreaterThanOrEqual(h2.y + h2.height - 1);
    expect(b2.y).toBeLessThanOrEqual(h2.y + h2.height + 1);
    await shot(page, "r15-matriks-30sesi-tergulir-390-dark.png", false);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.kit.id}`);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    await shot(page, "r16-ringkasan-tergulir-1440-light.png", false);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.mat5.id}?tab=monitoring`);
    await page.getByTestId("mon-mode").getByRole("button", { name: "Matriks" }).click();
    await axe(page);
  });
});
