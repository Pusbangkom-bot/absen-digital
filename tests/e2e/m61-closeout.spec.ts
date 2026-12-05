/**
 * E2E M6.1 CLOSEOUT — batas Seminar Kit 15 × 80 di UI (hitungan, penghitung karakter, tombol tambah nonaktif, penolakan
 * server untuk baris terlalu tinggi), kunci lokasi Check-in (ikon + keterangan), dialog perubahan jadwal (sebelum →
 * sesudah + alasan), serta sapuan responsif 360/390/768/1024/1280/1440 px × terang/gelap untuk layar utama (tanpa
 * luapan horizontal) + screenshot representatif. DATA SINTETIS (DB uji).
 * Screenshot: docs/milestones/M6.1/screenshots/closeout/ (bukti M6.1 sebelumnya tidak ditimpa).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-closeout");
mkdirSync(SHOTS, { recursive: true });
const WIDTHS = [360, 390, 768, 1024, 1280, 1440] as const;
const SHOT_WIDTHS = new Set([390, 1440]);
type Theme = "light" | "dark";

type Seed = { training: { id: string }; kitToken: string; checkToken: string; plain: { id: string }; draft: { id: string } };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m61.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}
const shot = async (page: Page, name: string, fullPage = true) => {
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
};
async function overflow(page: Page): Promise<number> {
  const r = await page.evaluate(() => {
    const o = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const w = document.documentElement.clientWidth;
    const off = o > 0 ? [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 1).slice(-4).map((e) => `${e.tagName.toLowerCase()}.${String((e as HTMLElement).className).slice(0, 60)}[${Math.round(e.getBoundingClientRect().right)}]`) : [];
    return { o, off };
  });
  if (r.o > 0) console.warn(`luapan ${r.o}px: ${r.off.join(" | ")}`);
  return r.o;
}
async function theme(page: Page, t: Theme) {
  await page.emulateMedia({ colorScheme: t });
}

test.describe.configure({ mode: "serial" });

test.describe("M6.1 Closeout", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("Editor Seminar Kit: 'n dari 15 barang', penghitung karakter, batas 15 menonaktifkan tambah, baris terlalu tinggi ditolak server", async ({ page }) => {
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.draft.id}/wizard`);
    await page.getByTestId("aux-toggle-SEMINAR_KIT").check();
    const ed = page.getByTestId("kit-editor");
    await expect(ed).toBeVisible();
    await expect(page.getByTestId("kit-count")).toHaveText("1 dari 15 barang");
    const inputs = page.getByTestId("kit-item-input");
    await inputs.first().fill("Tas pelatihan");
    await expect(page.getByTestId("kit-char-count").first()).toHaveClass(/sr-only/);
    for (let i = 1; i < 15; i++) await page.getByTestId("kit-add").click();
    await expect(page.getByTestId("kit-count")).toHaveText("15 dari 15 barang");
    await expect(page.getByTestId("kit-add")).toBeDisabled();
    await expect(page.getByTestId("kit-max")).toHaveText("Batas 15 barang tercapai.");
    // Label sangat lebar (kapital W/M) 80 karakter × 15 → server menolak karena baris PDF tidak muat utuh.
    for (let i = 0; i < 15; i++) await inputs.nth(i).fill(`${String(i + 1).padStart(2, "0")} ${"WM".repeat(40)}`.slice(0, 80));
    await expect(page.getByTestId("kit-char-count").first()).toHaveText("80/80 karakter");
    await expect(page.getByTestId("kit-char-count").first()).not.toHaveClass(/sr-only/);
    // maxLength 80: ketikan ke-81 tidak masuk.
    await inputs.first().press("End");
    await inputs.first().pressSequentially("Z");
    await expect(inputs.first()).toHaveValue(`01 ${"WM".repeat(40)}`.slice(0, 80));
    await page.getByTestId("kit-save").click();
    await expect(page.getByTestId("kit-msg")).toContainText("terlalu panjang untuk dicetak utuh");
    expect(await withDb(async (c) => (await c.query(`select count(*)::int n from kit_version v join attendance_form f on f.id = v.form_id where f.activity_id = $1`, [seed.draft.id])).rows[0].n)).toBe(0);
    await shot(page, "c01-kit-batas-ditolak-1440-light.png");
    // 15 × 80 dengan kata biasa → diterima.
    for (let i = 0; i < 15; i++) await inputs.nth(i).fill(`${String(i + 1).padStart(2, "0")} Map dokumen plastik bening ukuran folio dengan kancing dan label nama kegiatan`.slice(0, 80));
    await page.getByTestId("kit-save").click();
    await expect(page.getByTestId("kit-msg")).toContainText("Versi 1");
    await shot(page, "c02-kit-15-barang-tersimpan-1440-light.png");
    await theme(page, "dark");
    await shot(page, "c03-kit-15-barang-tersimpan-1440-dark.png");
    await page.setViewportSize({ width: 360, height: 860 });
    await page.reload();
    await expect(page.getByTestId("kit-editor")).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "c04-kit-15-barang-360-dark.png");
  });

  test("Lokasi Check-in terkunci (ikon + keterangan, input nonaktif); dialog perubahan jadwal sebelum → sesudah + alasan wajib", async ({ page }) => {
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.training.id}?tab=pengaturan`);
    const loc = page.getByTestId("aux-location");
    await expect(page.getByTestId("aux-location-locked")).toHaveText("Lokasi tidak dapat diubah karena sudah terdapat catatan check-in.");
    await expect(loc.locator("svg.lucide-lock")).toHaveCount(1);
    await expect(loc.getByRole("textbox")).toBeDisabled();
    await loc.scrollIntoViewIfNeeded();
    await shot(page, "c05-lokasi-terkunci-1440-light.png", false);
    const win = page.getByTestId("aux-window-SEMINAR_KIT");
    await win.getByLabel("Jam selesai").fill("22:00");
    await expect(page.getByTestId("aux-window-save-SEMINAR_KIT")).toHaveText("Ubah jadwal…");
    await page.getByTestId("aux-window-save-SEMINAR_KIT").click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toContainText("Ubah jadwal pengisian?");
    await expect(page.getByTestId("aux-window-confirm")).toContainText("Sebelum");
    await expect(page.getByTestId("aux-window-confirm")).toContainText("22:00");
    await expect(page.getByTestId("aux-window-confirm")).toContainText("tidak diubah");
    await dlg.getByRole("button", { name: "Ubah jadwal" }).click();
    await expect(dlg.getByRole("alert")).toContainText("wajib diisi");
    await dlg.getByLabel("Alasan perubahan jadwal *").fill("Pembagian kit diperpanjang (uji sintetis)");
    await expect(dlg.getByRole("alert")).toHaveCount(0);
    await shot(page, "c06-dialog-ubah-jadwal-1440-light.png", false);
    await dlg.getByRole("button", { name: "Ubah jadwal" }).click();
    await expect(dlg).toHaveCount(0);
    await expect(win).toContainText("Jadwal pengisian diubah. Catatan yang sudah ada tidak berubah.");
    const audit = await withDb(async (c) => (await c.query(`select reason, changes from audit_log where activity_id = $1 and action = 'activity.aux.window' order by occurred_at desc limit 1`, [seed.training.id])).rows[0]);
    expect(audit.reason).toBe("Pembagian kit diperpanjang (uji sintetis)");
    expect(String(audit.changes.after)).toContain("22:00");
    await theme(page, "dark");
    await page.setViewportSize({ width: 390, height: 860 });
    await page.reload();
    await page.getByTestId("aux-location").scrollIntoViewIfNeeded();
    await shot(page, "c07-lokasi-terkunci-390-dark.png", false);
    await page.getByTestId("aux-window-SEMINAR_KIT").getByLabel("Jam selesai").fill("21:00");
    await page.getByTestId("aux-window-save-SEMINAR_KIT").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "c08-dialog-ubah-jadwal-390-dark.png", false);
    await page.getByRole("alertdialog").getByRole("button", { name: "Batal" }).click();
  });

  test("Sapuan responsif: layar utama pada 6 lebar × 2 tema tanpa luapan horizontal; screenshot 390 & 1440", async ({ page }) => {
    test.setTimeout(2_400_000);
    await loginUi(page);
    const id = seed.training.id;
    const screens: Array<{ key: string; go: () => Promise<void> }> = [
      { key: "wizard", go: async () => void (await page.goto(`${BASE}/kegiatan/${seed.draft.id}/wizard`)) },
      { key: "ringkasan", go: async () => void (await page.goto(`${BASE}/kegiatan/${id}`)) },
      { key: "partisipan", go: async () => void (await page.goto(`${BASE}/kegiatan/${id}?tab=partisipan`)) },
      { key: "pengaturan-kit", go: async () => void (await page.goto(`${BASE}/kegiatan/${id}?tab=pengaturan`)) },
      { key: "qr-empat", go: async () => void (await page.goto(`${BASE}/kegiatan/${id}?tab=absensi`)) },
      {
        key: "monitoring-kit",
        go: async () => {
          await page.goto(`${BASE}/kegiatan/${id}?tab=monitoring`);
          await page.getByTestId("mon-form").getByRole("button", { name: "Seminar Kit" }).click();
          await expect(page.getByTestId("aux-monitoring-SEMINAR_KIT")).toBeVisible();
        },
      },
      {
        key: "rekap-barang",
        go: async () => {
          await page.goto(`${BASE}/kegiatan/${id}?tab=monitoring`);
          await page.getByTestId("mon-form").getByRole("button", { name: "Seminar Kit" }).click();
          await page.getByTestId("aux-view").getByRole("button", { name: "Rekap Barang" }).click();
          await expect(page.getByTestId("aux-items")).toBeVisible();
        },
      },
      {
        key: "detail-ok-hapus",
        go: async () => {
          await page.goto(`${BASE}/kegiatan/${id}?tab=monitoring`);
          await page.getByTestId("mon-form").getByRole("button", { name: "Seminar Kit" }).click();
          await page.locator("[data-testid=aux-detail]:visible, [data-testid=aux-detail-card]:visible").first().click();
          await expect(page.getByTestId("detail-void")).toBeVisible();
        },
      },
      {
        key: "konfirmasi-hapus",
        go: async () => {
          await page.goto(`${BASE}/kegiatan/${id}?tab=monitoring`);
          await page.getByTestId("mon-form").getByRole("button", { name: "Seminar Kit" }).click();
          await page.locator("[data-testid=aux-detail]:visible, [data-testid=aux-detail-card]:visible").first().click();
          await page.getByTestId("detail-void").click();
          await page.getByTestId("void-reason-UJI_COBA").check();
          await expect(page.getByTestId("void-confirm")).toBeEnabled();
        },
      },
      { key: "dokumen", go: async () => void (await page.goto(`${BASE}/kegiatan/${id}?tab=dokumen`)) },
      { key: "publik-kit", go: async () => void (await page.goto(`${BASE}/h/${seed.kitToken}`)) },
      { key: "publik-checkin", go: async () => void (await page.goto(`${BASE}/h/${seed.checkToken}`)) },
    ];
    const problems: string[] = [];
    for (const t of ["light", "dark"] as const) {
      await theme(page, t);
      for (const s of screens) {
        for (const w of WIDTHS) {
          await page.setViewportSize({ width: w, height: w < 768 ? 860 : 900 });
          await s.go();
          await page.waitForLoadState("load");
          await page.waitForTimeout(250);
          const o = await overflow(page);
          if (o > 0) problems.push(`${s.key} ${w}px ${t}: meluap ${o}px`);
          if (SHOT_WIDTHS.has(w)) await shot(page, `s-${s.key}-${w}-${t}.png`, !/detail|konfirmasi/.test(s.key));
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test("Setelah Hapus Tanda Tangan: angka & daftar diperbarui (390 & 1440)", async ({ page }) => {
    await loginUi(page);
    await page.goto(`${BASE}/kegiatan/${seed.training.id}?tab=monitoring`);
    await page.getByTestId("mon-form").getByRole("button", { name: "Seminar Kit" }).click();
    const kit = page.getByTestId("aux-monitoring-SEMINAR_KIT");
    const h0 = Number(await kit.getByTestId("aux-H").textContent());
    await page.locator("[data-testid=aux-detail]:visible, [data-testid=aux-detail-card]:visible").first().click();
    await page.getByTestId("detail-void").click();
    await page.getByTestId("void-reason-UJI_COBA").check();
    await page.getByTestId("void-confirm").click();
    await expect(page.getByTestId("void-toast")).toBeVisible();
    await expect(kit.getByTestId("aux-H")).toHaveText(String(h0 - 1));
    await shot(page, "c09-setelah-hapus-1440-light.png");
    await theme(page, "dark");
    await page.setViewportSize({ width: 390, height: 860 });
    await page.reload();
    await page.getByTestId("mon-form").getByRole("button", { name: "Seminar Kit" }).click();
    await expect(kit.getByTestId("aux-H")).toHaveText(String(h0 - 1));
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "c10-setelah-hapus-390-dark.png");
  });
});
