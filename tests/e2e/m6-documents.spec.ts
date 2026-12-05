/**
 * E2E M6 — Dokumen & Arsip, tab Dokumen (unduh PDF dinamis), Compact Attendance Progress, riwayat buka/tutup,
 * penyempurnaan Monitoring (1024 px, matriks mobile), dialog scroll-lock ber-nonce (RSK-49), HTTP 404.
 * DATA SINTETIS (DB uji). Screenshot: docs/milestones/M6/screenshots/. PDF unduhan: var/test-artifacts/m6-e2e/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m6");
const DL = path.join(process.cwd(), "var", "test-artifacts", "m6-e2e");
const AXE_OUT = path.join(process.cwd(), "var", "test-artifacts", "a11y");
for (const d of [SHOTS, DL, AXE_OUT]) mkdirSync(d, { recursive: true });

const shot = async (page: Page, name: string, fullPage = true) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
};
async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  writeFileSync(path.join(AXE_OUT, `m6-${label}.json`), JSON.stringify({ label, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) })), passes: r.passes.length }, null, 2));
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
}
async function noBodyOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { timeout: 5_000 }).toBeLessThanOrEqual(0);
}

type Seed = { training: { id: string; sessions: Record<string, string> }; meeting: { id: string }; once: { id: string }; noTeacher: { id: string }; draft: { id: string }; gone: { id: string } };
function runSeed(mode: "seed" | "cleanup"): Seed | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m6.ts", mode], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
  return mode === "seed" ? (JSON.parse(out) as Seed) : null;
}

test.describe.configure({ mode: "serial" });

test.describe("M6 Dokumen, progres, riwayat, penyempurnaan", () => {
  let seed: Seed;
  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => runSeed("cleanup"));
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("Dokumen & Arsip: menu aktif, tanpa draf/terhapus, filter 2 baris, terang/gelap, 1440→360 tanpa overflow", async ({ page }) => {
    await loginUi(page);
    await page.getByRole("link", { name: "Dokumen & Arsip" }).first().click();
    await expect(page).toHaveURL(/\/dokumen$/);
    await expect(page.getByRole("heading", { name: "Dokumen Kegiatan", level: 1 })).toBeVisible();
    await expect(page.getByText("Unduh daftar hadir kegiatan berdasarkan data kehadiran terkini.")).toBeVisible();
    const rows = page.getByTestId("dc-row");
    await expect(rows).toHaveCount(4);
    const text = await page.getByTestId("dc-table").textContent();
    expect(text).not.toContain("Draf Tidak Diterbitkan");
    expect(text).not.toContain("Kegiatan Terhapus Logis");
    await expect(rows.filter({ hasText: "FGD Koordinasi" })).toContainText("Harian · 2 bagian");
    await expect(rows.filter({ hasText: "Rapat Kerja Tahunan" })).toContainText("Sekali · 1 bagian");
    await expect(rows.filter({ hasText: "Pelatihan Microsoft Office" })).toContainText("7 sesi · 3 hari");
    await shot(page, "01-dokumen-arsip-1440-light.png");
    await axe(page, "dokumen-light");
    await page.getByTestId("dc-from").fill("2026-12-14");
    await expect(page.getByTestId("dc-row")).toHaveCount(2);
    await expect(page.getByTestId("dc-period")).toContainText("14/12/2026");
    await page.getByTestId("dc-search").fill("tidak ada yang cocok");
    await expect(page.getByText("Tidak ada kegiatan yang cocok")).toBeVisible();
    await shot(page, "02-dokumen-arsip-kosong.png");
    await page.getByRole("button", { name: "Reset filter" }).first().click();
    await expect(page.getByTestId("dc-row")).toHaveCount(4);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await shot(page, "03-dokumen-arsip-1440-dark.png");
    await axe(page, "dokumen-dark");
    for (const w of [1280, 1024, 768, 390, 360]) {
      await page.setViewportSize({ width: w, height: 900 });
      await noBodyOverflow(page);
      await shot(page, `04-dokumen-arsip-${w}-dark.png`);
    }
  });

  test("Tab Dokumen pelatihan: dua kartu, orientasi, unduh Peserta (Portrait) & Pengajar (Landscape) = attachment PDF, tanpa tab baru/print", async ({ page, context }) => {
    await loginUi(page);
    await page.goto(`/dokumen`);
    await page.getByTestId("dc-row").filter({ hasText: "Pelatihan Microsoft Office" }).getByTestId("dc-open").click();
    await expect(page).toHaveURL(/tab=dokumen/);
    await expect(page.getByTestId("back-monitoring")).toHaveText(/Kembali ke Dokumen & Arsip/);
    const panel = page.getByTestId("document-panel");
    await expect(panel.getByTestId("doc-card-PESERTA")).toContainText("Per sesi mata pelatihan · 7 sesi");
    await expect(panel.getByTestId("doc-card-PENGAJAR")).toContainText("Per hari pelaksanaan · 3 hari");
    await expect(panel.getByTestId("doc-card-PENGAJAR")).toContainText("1 sesi belum memiliki pengajar");
    await expect(panel).toContainText("Dokumen ini belum merupakan arsip final.");
    expect(await page.content()).not.toMatch(/data:image\/png;base64/); // tanpa pratinjau/TTD di UI
    await shot(page, "05-tab-dokumen-pelatihan-light.png");
    await axe(page, "tab-dokumen-light");

    const reqs: Array<{ method: string; body: string | null }> = [];
    page.on("request", (r) => {
      if (r.url().includes("/documents") && r.method() === "POST") reqs.push({ method: r.method(), body: r.postData() });
    });
    const [dl1] = await Promise.all([page.waitForEvent("download"), page.getByTestId("doc-download-PESERTA").click()]);
    expect(dl1.suggestedFilename()).toMatch(/^Daftar-Hadir-Peserta_Pelatihan-Microsoft-Office-Lanjutan.*_2026-12-07_A4-Portrait\.pdf$/);
    const p1 = path.join(DL, "e2e-peserta-portrait.pdf");
    await dl1.saveAs(p1);
    expect(readFileSync(p1).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    await expect(page.getByTestId("doc-status-PESERTA")).toHaveText(/PDF siap diunduh/);
    await page.getByTestId("doc-orientation").getByText("Landscape").click();
    const [dl2] = await Promise.all([page.waitForEvent("download"), page.getByTestId("doc-download-PENGAJAR").click()]);
    expect(dl2.suggestedFilename()).toMatch(/_A4-Landscape\.pdf$/);
    await dl2.saveAs(path.join(DL, "e2e-pengajar-landscape.pdf"));
    expect(reqs.map((r) => JSON.parse(r.body ?? "{}"))).toEqual([
      { kind: "PESERTA", orientation: "portrait" },
      { kind: "PENGAJAR", orientation: "landscape" },
    ]);
    expect(context.pages()).toHaveLength(1);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "06-tab-dokumen-pelatihan-dark-landscape.png");
    await axe(page, "tab-dokumen-dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await noBodyOverflow(page);
    await shot(page, "07-tab-dokumen-390.png");
  });

  test("Tab Dokumen: nonpelatihan satu kartu; pengajar tanpa penugasan = empty state jujur; galat render → pesan aman + Coba lagi", async ({ page }) => {
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.meeting.id}?tab=dokumen`);
    await expect(page.getByTestId("doc-card-UMUM")).toContainText("Harian · 2 bagian");
    await expect(page.getByTestId("doc-card-PESERTA")).toHaveCount(0);
    await shot(page, "08-tab-dokumen-nonpelatihan-harian.png");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("doc-download-UMUM").click()]);
    await dl.saveAs(path.join(DL, "e2e-nonpelatihan-harian-portrait.pdf"));
    await page.goto(`/kegiatan/${seed.once.id}?tab=dokumen`);
    await expect(page.getByTestId("doc-card-UMUM")).toContainText("Sekali untuk seluruh kegiatan");
    await page.goto(`/kegiatan/${seed.noTeacher.id}?tab=dokumen`);
    await expect(page.getByTestId("doc-card-PENGAJAR")).toContainText("Belum ada pengajar yang ditugaskan");
    await expect(page.getByTestId("doc-download-PENGAJAR")).toBeDisabled();
    await shot(page, "09-tab-dokumen-pengajar-belum-ditugaskan.png");
    // Simulasi galat server (route intercept) — tidak ada berkas korup, pesan aman, Coba lagi, orientasi tetap.
    await page.getByTestId("doc-orientation").getByText("Landscape").click();
    await page.route("**/api/admin/activities/*/documents", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "PDF_RENDER_FAILED", message: "Dokumen PDF gagal dibuat. Silakan coba lagi." } }) }) : route.continue(),
    );
    await page.getByTestId("doc-download-PESERTA").click();
    await expect(page.getByTestId("doc-status-PESERTA")).toHaveText("Dokumen PDF gagal dibuat. Silakan coba lagi.");
    await expect(page.getByTestId("doc-download-PESERTA")).toHaveText(/Coba lagi/);
    await expect(page.getByTestId("doc-orientation-landscape")).toBeChecked();
    await shot(page, "10-tab-dokumen-galat-coba-lagi.png");
    await page.unroute("**/api/admin/activities/*/documents");
  });

  test("Keamanan unduh: anonim 401, tanpa CSRF 403, draf 409, terhapus 404; respons attachment no-store private", async ({ page, playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: BASE });
    expect((await anon.post(`/api/admin/activities/${seed.training.id}/documents`, { data: { kind: "PESERTA" }, headers: { Origin: BASE } })).status()).toBe(401);
    expect((await anon.get(`/api/admin/documents`)).status()).toBe(401);
    await loginUi(page);
    expect((await page.request.post(`/api/admin/activities/${seed.training.id}/documents`, { data: { kind: "PESERTA" }, headers: { Origin: BASE } })).status()).toBe(403);
    // Tanpa header CSRF dari dalam halaman → 403 (bukan PDF kosong).
    const res = await page.evaluate(async (ids) => {
      const out: Record<string, number> = {};
      for (const [k, id] of Object.entries(ids)) {
        const r = await fetch(`/api/admin/activities/${id}/documents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "PESERTA" }) });
        out[k] = r.status;
      }
      return out;
    }, { draft: seed.draft.id, gone: seed.gone.id });
    expect(res).toEqual({ draft: 403, gone: 403 });
    // Dengan CSRF (dari tombol UI) — status melalui intersepsi respons.
    await page.goto(`/kegiatan/${seed.training.id}?tab=dokumen`);
    const [resp] = await Promise.all([page.waitForResponse((r) => r.url().includes("/documents") && r.request().method() === "POST"), page.getByTestId("doc-download-PESERTA").click()]);
    expect(resp.status()).toBe(200);
    expect(resp.headers()["content-type"]).toBe("application/pdf");
    expect(resp.headers()["cache-control"]).toBe("no-store, private");
    expect(resp.headers()["content-disposition"]).toMatch(/^attachment; filename="Daftar-Hadir-Peserta_/);
    expect(resp.url()).not.toMatch(/nip|nama|token/i);
    // Draf & terhapus melalui API ber-CSRF: ambil token dari header permintaan UI yang barusan.
    const token = resp.request().headers()["x-csrf-token"]!;
    for (const [id, expected] of [[seed.draft.id, 409], [seed.gone.id, 404]] as const) {
      const r = await page.request.post(`/api/admin/activities/${id}/documents`, { data: { kind: "PESERTA" }, headers: { Origin: BASE, "X-CSRF-Token": token } });
      expect(r.status()).toBe(expected);
      expect(r.headers()["content-type"]).toContain("application/json");
    }
  });

  test("Compact Attendance Progress: Partisipan n/N sesi, Pengajar n/N sesi mengajar, nonpelatihan n/N hari; desktop & 390", async ({ page }) => {
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.training.id}?tab=partisipan`);
    await expect(page.getByTestId("progress-note")).toContainText("seluruh sesi terjadwal");
    const firstRow = page.getByTestId("roster-progress").first();
    await expect(firstRow).toContainText(/\d+\/7 sesi/);
    await expect(page.getByText(/Sudah mengisi \d+×/)).toHaveCount(0);
    await expect(page.locator("[data-testid=roster-progress]").filter({ hasText: "2/7 sesi" }).first()).toBeVisible();
    await expect(page.locator("[data-testid=roster-progress]").filter({ hasText: "0/7 sesi" }).first()).toBeVisible();
    await shot(page, "11-partisipan-progres-light.png");
    await axe(page, "partisipan-progres");
    await page.goto(`/kegiatan/${seed.training.id}?tab=pengajar`);
    await expect(page.getByTestId("roster-progress").first()).toContainText(/sesi mengajar/);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "12-pengajar-progres-dark.png");
    await page.goto(`/kegiatan/${seed.meeting.id}?tab=partisipan`);
    await expect(page.getByTestId("roster-progress").first()).toContainText(/\/2 hari/);
    await expect(page.getByText("Isian tambahan (Lainnya)").first()).toBeVisible();
    await shot(page, "13-partisipan-nonpelatihan-harian-dark.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/kegiatan/${seed.training.id}?tab=partisipan`);
    await expect(page.getByTestId("roster-progress-mobile").first()).toBeVisible();
    await noBodyOverflow(page);
    await shot(page, "14-partisipan-progres-390.png");
  });

  test("Riwayat buka/tutup: dialog read-only, alasan & sumber, fokus kembali, scroll-lock tanpa pelanggaran CSP (RSK-49)", async ({ page }) => {
    const csp: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to apply inline style/i.test(m.text())) csp.push(m.text().slice(0, 160));
    });
    await loginUi(page);
    await page.goto(`/kegiatan/${seed.training.id}?tab=absensi`);
    const rows = page.getByTestId("gate-row");
    await expect(rows.first()).toBeVisible();
    const trigger = rows.nth(2).getByTestId("gate-history-open");
    await trigger.click();
    const dlg = page.getByTestId("gate-history");
    await expect(dlg).toBeVisible();
    await expect(dlg.getByTestId("gate-events-PESERTA")).toContainText("Ditutup manual");
    await expect(dlg.getByTestId("gate-events-PESERTA")).toContainText("Dibuka manual");
    await expect(dlg).toContainText("Alasan: Uji coba QR sebelum hari pelaksanaan");
    await expect(dlg).toContainText("Jadwal efektif");
    // Scroll-lock aktif: style ber-nonce diterapkan (body tidak dapat digulir).
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");
    await shot(page, "15-riwayat-buka-tutup-light.png", false);
    await axe(page, "riwayat-dialog");
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe("hidden");
    await page.emulateMedia({ colorScheme: "dark" });
    await trigger.click();
    await expect(dlg).toBeVisible();
    await shot(page, "16-riwayat-buka-tutup-dark.png", false);
    await page.keyboard.press("Escape");
    expect(csp).toEqual([]);
    // Monitoring mengenali sesi s3 yang pernah dibuka manual lalu ditutup (bukan "Belum dibuka").
    await page.goto(`/kegiatan/${seed.training.id}?tab=monitoring&sesi=${seed.training.sessions.s3}`);
    await expect(page.getByTestId("monitoring-panel")).toContainText("Ditutup");
  });

  test("Monitoring: filter 1024 dua baris & label tanggal utuh, kartu adaptif; matriks 390 sticky nama, petunjuk geser, judul mapel dapat dibuka", async ({ page }) => {
    await loginUi(page);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto("/monitoring?dari=2026-12-07");
    await expect(page.getByTestId("mc-period")).toContainText("Dari tanggal");
    await expect(page.getByTestId("mc-period")).toContainText("07/12/2026");
    await noBodyOverflow(page);
    await expect(page.getByTestId("mc-card").first()).toBeVisible();
    await shot(page, "17-monitoring-center-1024-light.png");
    await axe(page, "monitoring-1024");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "18-monitoring-center-1024-dark.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/kegiatan/${seed.training.id}?tab=monitoring`);
    await page.getByTestId("mon-mode").getByRole("button", { name: "Matriks" }).click();
    await expect(page.getByTestId("matrix-swipe-hint")).toBeVisible();
    await expect(page.getByTestId("matrix-range")).toHaveText("Sesi 1–2 dari 7");
    const title = page.getByTestId("matrix-title").first();
    await title.focus();
    await page.keyboard.press("Enter");
    await expect(title).toHaveAttribute("aria-expanded", "true");
    // Kolom nama tetap terlihat saat matriks digeser horizontal.
    const region = page.getByRole("region", { name: /Matriks kehadiran/ });
    await region.evaluate((el) => el.scrollTo({ left: 400 }));
    const nameCell = page.getByTestId("matrix-row").first().locator("th").first();
    const box = await nameCell.boundingBox();
    const rbox = await region.boundingBox();
    expect(Math.abs((box?.x ?? 0) - (rbox?.x ?? 0))).toBeLessThan(3);
    await noBodyOverflow(page);
    await shot(page, "19-matriks-390-dark.png");
    await page.getByTestId("matrix-groups").getByRole("button", { name: /berikutnya/i }).click();
    await expect(page.getByTestId("matrix-range")).toHaveText("Sesi 3–4 dari 7");
    await expect(page.getByTestId("matrix-footer").first()).not.toHaveText("0/0");
    await page.setViewportSize({ width: 360, height: 800 });
    await noBodyOverflow(page);
    await shot(page, "20-matriks-360-kelompok-2.png");
  });

  test("HTTP 404 aktual: kegiatan terhapus/tidak dikenal/ID rusak (langsung & navigasi klien); tanpa sesi → login (tanpa bocor)", async ({ page, playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: BASE, maxRedirects: 0 });
    const r0 = await anon.get(`/kegiatan/${seed.gone.id}`);
    expect([302, 303, 307, 308]).toContain(r0.status());
    expect(await r0.text()).not.toContain("Kegiatan Terhapus Logis");
    await loginUi(page);
    for (const url of [`/kegiatan/${seed.gone.id}`, "/kegiatan/00000000-0000-7000-8000-000000000000", "/kegiatan/bukan-uuid", `/kegiatan/${seed.gone.id}/wizard`]) {
      const r = await page.goto(url);
      expect(r?.status(), url).toBe(404);
      await expect(page.getByRole("heading", { level: 1 })).toContainText("tidak ditemukan");
      expect(await page.content()).not.toContain("Kegiatan Terhapus Logis");
    }
    await shot(page, "21-http-404-kegiatan.png");
    expect((await page.request.get(`/api/admin/activities/${seed.gone.id}`)).status()).toBe(404);
    expect((await page.request.get(`/api/admin/activities/${seed.gone.id}/documents`)).status()).toBe(404);
    // Navigasi klien (soft navigation): daftar dimuat, kegiatan dihapus logis di DB uji, lalu tautan diklik.
    await page.goto("/dokumen?q=Rapat%20Kerja");
    await expect(page.getByTestId("dc-row")).toHaveCount(1);
    await withDb((c) => c.query(`UPDATE "activity" SET "deleted_at" = now(), "deleted_reason" = 'Uji navigasi klien 404' WHERE "id" = $1`, [seed.once.id]));
    await page.getByTestId("dc-open").click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("tidak ditemukan");
    expect(await page.content()).not.toContain("Rapat Kerja Tahunan (Sintetis)</h1>");
    // Halaman yang ada tetap 200.
    expect((await page.goto(`/kegiatan/${seed.training.id}`))?.status()).toBe(200);
    expect((await page.goto(`/kegiatan`))?.status()).toBe(200);
  });
});
