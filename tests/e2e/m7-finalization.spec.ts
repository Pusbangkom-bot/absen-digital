/**
 * E2E M7 — Finalization, Archive & Correction lewat BROWSER (build produksi, DB uji, DATA SINTETIS):
 * finalisasi (dialog FINAL, job persisten, progres) → arsip privat (unduh = byte persis) → Buka Kembali (gate ditutup)
 * → finalisasi ulang (Versi 2, Versi 1 Digantikan); Izinkan Isi Ulang → halaman publik koreksi → TTD baru → terpakai;
 * Otorisasi Uji Coba Lama (bukti PO, tanpa terminal) → Hapus Dokumen → Hapus Kegiatan → QR 404; kegiatan resmi
 * berarsip ditolak; Tujuan Kegiatan (wizard); Lainnya; Retensi; Riwayat Aktivitas; Pusat Arsip; axe & responsif.
 * Screenshot: docs/milestones/M7/screenshots/ (terang/gelap/ponsel).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m7");
mkdirSync(SHOTS, { recursive: true });
type Seed = { final: { id: string }; correction: { id: string; p1: string; s1: string }; official: { id: string; token: string }; other: { id: string }; draft: { id: string } };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m7.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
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
async function draw(page: Page) {
  const c = page.getByTestId("signature-canvas");
  await c.scrollIntoViewIfNeeded();
  const box = (await c.boundingBox())!;
  for (let s = 0; s < 2; s++) {
    await page.mouse.move(box.x + 30, box.y + 50 + s * 40);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 30 + i * ((box.width - 60) / 12), box.y + 50 + s * 40 + Math.sin(i) * 25, { steps: 2 });
    await page.mouse.up();
  }
}
async function downloadSha(page: Page, testId: string): Promise<string> {
  const dl = page.waitForEvent("download");
  await page.getByTestId(testId).click();
  const d = await dl;
  const buf = await (await d.createReadStream()).toArray();
  return createHash("sha256").update(Buffer.concat(buf as Buffer[])).digest("hex");
}

test.describe.configure({ mode: "serial" });

test.describe("M7 — finalisasi, arsip, koreksi, uji coba", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("finalisasi lewat browser → arsip 8 dokumen; unduh = byte arsip; Buka Kembali; finalisasi ulang → Versi 2", async ({ page }) => {
    test.setTimeout(240_000);
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.final.id}`);
    await expect(page.getByTestId("finalization-panel")).toBeVisible();
    await expect(page.getByTestId("finalize-blockers")).toHaveCount(0);
    await shot(page, "m7-01-ringkasan-siap-final-1440-light.png");
    await page.getByTestId("finalize-open").click();
    const dlg = page.getByTestId("finalize-dialog");
    await expect(dlg).toContainText("8 dokumen final");
    await expect(page.getByTestId("finalize-summary")).toContainText("3 dari 6 isian");
    const axe = await new AxeBuilder({ page }).include("[data-testid=finalize-dialog]").analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await expect(page.getByTestId("finalize-confirm")).toBeDisabled();
    await dlg.getByLabel("Alasan finalisasi *").fill("Kegiatan selesai; seluruh sesi berakhir");
    await page.getByTestId("finalize-typed").fill("FINAL");
    await shot(page, "m7-02-dialog-finalisasi-1440-light.png", false);
    await page.getByTestId("finalize-confirm").click();
    await expect(page.getByTestId("finalize-progress").or(page.getByTestId("finalize-success"))).toBeVisible({ timeout: 30_000 });
    if (await page.getByTestId("finalize-progress").isVisible()) await shot(page, "m7-03-progres-finalisasi-1440-light.png", false);
    await expect(page.getByTestId("finalize-success")).toBeVisible({ timeout: 180_000 });
    await expect(page.getByTestId("finalization-panel")).toContainText("Final · Versi 1");
    // Kartu QR kegiatan final: tidak lagi menerima pengisian (token tetap).
    await page.reload();
    await expect(page.getByTestId("access-PESERTA")).toContainText("Final");
    await page.getByTestId("tab-absensi").click();
    await expect(page.getByTestId("qr-status").first()).toContainText("Kegiatan telah final. QR tidak lagi menerima pengisian.");
    await expect(page.getByTestId("qr-status-badge").first()).toHaveText("Final");
    await page.getByTestId("qr-status").first().scrollIntoViewIfNeeded();
    await shot(page, "m7-04b-qr-final-1440-light.png", false);
    await at(page, 768, "dark", `${BASE}/kegiatan/${seed.final.id}`);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "m7-04c-final-768-dark.png");
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.final.id}`);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "m7-04-final-versi-1-1440-dark.png");
    // Arsip: unduh dua kali = byte identik dengan hash tersimpan; tidak ada kartu unduhan dinamis.
    await page.getByTestId("archive-open").click();
    await expect(page.getByTestId("archive-panel")).toBeVisible();
    await expect(page.getByTestId("document-panel")).toHaveCount(0);
    const a = await downloadSha(page, "archive-download-PESERTA-portrait-v1");
    const b = await downloadSha(page, "archive-download-PESERTA-portrait-v1");
    const db = await withDb((c) => c.query(`SELECT a.sha256 FROM document_archive a JOIN document_archive_version v ON v.id = a.version_id WHERE a.activity_id = $1 AND a.kind = 'PESERTA' AND a.orientation = 'portrait' AND v.version_no = 1`, [seed.final.id]));
    expect([a, b]).toEqual([db.rows[0].sha256, db.rows[0].sha256]);
    await shot(page, "m7-05-arsip-final-1440-dark.png");
    await at(page, 390, "light", `${BASE}/kegiatan/${seed.final.id}?tab=dokumen`);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, "m7-05b-arsip-final-390-light.png");
    // Buka Kembali.
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.final.id}`);
    await page.getByTestId("reopen-open").click();
    await expect(page.getByTestId("reopen-dialog")).toContainText("Arsip final Versi 1 tetap tersimpan");
    await page.getByTestId("reopen-dialog").getByLabel("Alasan membuka kembali *").fill("Koreksi nama mata pelatihan");
    await page.getByTestId("reopen-typed").fill("BUKA");
    await shot(page, "m7-06-dialog-buka-kembali-1440-light.png", false);
    await page.getByTestId("reopen-confirm").click();
    await expect(page.getByTestId("finalize-open")).toBeVisible({ timeout: 20_000 });
    const gates = await withDb((c) => c.query(`SELECT count(*) FILTER (WHERE mode <> 'PAKSA_TUTUP')::int open FROM session_form_policy WHERE activity_id = $1`, [seed.final.id]));
    expect(gates.rows[0].open).toBe(0);
    await page.getByTestId("tab-dokumen").click();
    await expect(page.getByTestId("document-panel")).toBeVisible();
    await expect(page.getByTestId("archive-panel")).toContainText("Arsip final sebelumnya");
    await shot(page, "m7-07-dibuka-kembali-arsip-sebelumnya-1440-light.png");
    // Finalisasi ulang → Versi 2; Versi 1 Digantikan & byte tetap.
    await page.getByTestId("tab-ringkasan").click();
    await page.getByTestId("finalize-open").click();
    await page.getByTestId("finalize-dialog").getByLabel("Alasan finalisasi *").fill("Finalisasi ulang setelah koreksi");
    await page.getByTestId("finalize-typed").fill("final");
    await page.getByTestId("finalize-confirm").click();
    await expect(page.getByTestId("finalization-panel")).toContainText("Final · Versi 2", { timeout: 180_000 });
    await page.getByTestId("archive-open").click();
    await page.getByTestId("archive-history-toggle").click();
    await expect(page.getByTestId("archive-version-1")).toContainText("Digantikan");
    expect(await downloadSha(page, "archive-download-PESERTA-portrait-v1")).toBe(db.rows[0].sha256);
    await shot(page, "m7-08-riwayat-versi-1440-light.png");
  });

  test("Izinkan Isi Ulang → tautan koreksi publik (sasaran tetap, TTD baru) → terpakai; sesi umum tetap tertutup", async ({ page, browser }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.correction.id}?tab=monitoring`);
    await page.getByTestId("mon-session").selectOption(seed.correction.s1);
    await page.getByRole("button", { name: "Detail Peserta Arsip Satu" }).first().click();
    await expect(page.getByTestId("refill-section")).toBeVisible();
    await page.getByTestId("refill-open").click();
    // TD-M7-03 (keputusan PO): pilihan 1/6/12/24 jam, bawaan 24 jam.
    expect(await page.getByTestId("refill-hours").locator("option").evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))).toEqual(["1", "6", "12", "24"]);
    await expect(page.getByTestId("refill-hours")).toHaveValue("24");
    await page.getByTestId("refill-section").getByLabel("Alasan *").fill("Salah memilih sesi; isi ulang");
    await page.getByTestId("refill-create").click();
    await expect(page.getByTestId("refill-link")).toBeVisible();
    await expect(page.getByTestId("refill-status")).toHaveText("Aktif");
    await expect(page.getByTestId("refill-replace")).toBeVisible();
    await shot(page, "m7-09-izinkan-isi-ulang-1440-light.png", false);
    const link = (await page.getByTestId("refill-link").locator("p.font-mono").textContent())!.trim();
    const pub = await (await browser.newContext({ viewport: { width: 390, height: 860 }, colorScheme: "dark" })).newPage();
    await pub.goto(link);
    await expect(pub.getByTestId("correction-form")).toContainText("Peserta Arsip Satu");
    await expect(pub.getByTestId("pick-name")).toHaveCount(0);
    await shot(pub, "m7-10-koreksi-publik-390-dark.png");
    await pub.getByTestId("correction-submit").click();
    await expect(pub.getByTestId("correction-error")).toContainText("tanda tangani");
    await draw(pub);
    await pub.getByTestId("correction-submit").click();
    await expect(pub.getByTestId("correction-success")).toBeVisible();
    await pub.reload();
    await expect(pub.getByTestId("correction-inactive")).toContainText("sudah dipakai");
    await shot(pub, "m7-11-koreksi-terpakai-390-dark.png");
    const r = await withDb((c) => c.query(`SELECT count(*) FILTER (WHERE status = 'ACTIVE' AND correction_grant_id IS NOT NULL)::int ok, count(*) FILTER (WHERE status = 'VOIDED')::int v FROM attendance_record WHERE activity_id = $1 AND roster_entry_id = $2`, [seed.correction.id, seed.correction.p1]));
    expect(r.rows[0]).toEqual({ ok: 1, v: 1 });
    expect((await pub.request.get(`${BASE}/k/${"x".repeat(43)}`)).status()).toBe(404);
  });

  test("M8: kegiatan resmi yang pernah final (dibuka kembali, semua TTD dibatalkan) → Hapus Kegiatan langsung; arsip tetap di Pusat Arsip; QR 404", async ({ page }) => {
    await loginUi(page);
    await at(page, 1440, "light", `${BASE}/kegiatan/${seed.official.id}?tab=dokumen`);
    // Tidak ada tombol Hapus per kartu PDF; satu pintasan Hapus Kegiatan yang menjelaskan dampak seluruh kegiatan.
    await expect(page.getByTestId("doc-delete-PESERTA")).toHaveCount(0);
    await expect(page.getByTestId("doc-delete-section")).toContainText("menghapus seluruh kegiatan");
    await page.getByTestId("doc-delete-activity").click();
    const dlg = page.getByTestId("delete-activity-dialog");
    await expect(dlg).toContainText("Hapus Kegiatan?");
    await expect(page.getByTestId("delete-mode-logical")).toContainText("versi arsip final tetap dapat ditemukan di Pusat Arsip");
    await expect(page.getByTestId("delete-cancel")).toBeFocused();
    await expect(page.getByTestId("delete-confirm")).toBeDisabled();
    await page.getByLabel("Alasan penghapusan *").fill("Kegiatan dicatat ulang");
    // Tunggu tombol aktif & transisi warna selesai (axe memindai keadaan akhir, bukan tengah transisi).
    await expect(page.getByTestId("delete-confirm")).toBeEnabled();
    await page.waitForTimeout(400);
    const axe = await new AxeBuilder({ page }).include("[data-testid=delete-activity-dialog]").analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} — ${n.failureSummary ?? ""}`).join(" | ")}`)).toEqual([]);
    await shot(page, "m8-hapus-pernah-final-1440-light.png", false);
    await page.getByTestId("delete-confirm").click();
    await expect(page).toHaveURL(/\/kegiatan(\?|$)/);
    await expect(page.getByText("Kegiatan berhasil dihapus.", { exact: false })).toBeVisible();
    expect((await page.request.get(`${BASE}/h/${seed.official.token}`)).status()).toBe(404);
    await at(page, 1440, "light", `${BASE}/dokumen?tampil=arsip&q=Pelatihan%20Resmi%20Berarsip`);
    await expect(page.getByTestId("archive-deleted").first()).toBeVisible();
    await shot(page, "m8-arsip-kegiatan-dihapus-1440-light.png");
    const audit = await withDb((c) => c.query(`SELECT count(*)::int n FROM audit_log WHERE activity_id = $1 AND action = 'activity.delete_logical'`, [seed.official.id]));
    expect(audit.rows[0].n).toBe(1);
  });

  test("Lainnya; Retensi; Riwayat Aktivitas; Pusat Arsip; responsif", async ({ page }) => {
    await loginUi(page);
    // Lainnya.
    await at(page, 1440, "dark", `${BASE}/kegiatan/${seed.other.id}?tab=monitoring`);
    await page.getByRole("button", { name: "Detail Tamu Undangan Sintetis" }).first().click();
    await expect(page.getByTestId("other-status")).toHaveText("Perlu verifikasi");
    await page.getByTestId("other-review").click();
    await page.getByTestId("other-resolution").getByLabel("Alasan *").fill("Narasumber undangan resmi");
    await page.getByTestId("other-submit").click();
    await expect(page.getByTestId("other-status")).toHaveText("Terverifikasi");
    await shot(page, "m7-18-lainnya-terverifikasi-1440-dark.png", false);
    // Retensi.
    await at(page, 1440, "light", `${BASE}/pengaturan#retensi`);
    await expect(page.getByTestId("retention-status")).toHaveText("Belum ditetapkan");
    await expect(page.getByTestId("retention-auto")).toHaveText("Pemusnahan otomatis: Nonaktif");
    await page.getByTestId("retention-policy").scrollIntoViewIfNeeded();
    await shot(page, "m7-19-retensi-belum-ditetapkan-1440-light.png", false);
    // Riwayat & Pusat Arsip.
    for (const t of ["light", "dark"] as const) {
      for (const w of [390, 768, 1440]) {
        await at(page, w, t, `${BASE}/riwayat?aksi=FINALISASI`);
        await expect(page.getByTestId("log-row").first()).toBeVisible();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await shot(page, `m7-20-riwayat-finalisasi-${w}-${t}.png`);
        await at(page, w, t, `${BASE}/dokumen?tampil=arsip`);
        await expect(page.getByTestId("archive-row").first()).toBeVisible();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await shot(page, `m7-21-pusat-arsip-${w}-${t}.png`);
      }
    }
  });
});
