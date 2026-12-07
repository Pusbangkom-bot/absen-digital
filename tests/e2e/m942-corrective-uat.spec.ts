/**
 * E2E M9.4.2 (WP-2, WP-3, WP-4) — Regresi Terfokus pada Production Build:
 * - WP-3: Light & Dark mode → Cetak (tab terpisah & same-tab Back/Forward) → Cancel → Save as PDF → Cetak berulang
 *   → verifikasi ZERO perubahan warna/tema/font & ZERO kebutuhan refresh manual.
 * - WP-2: Sidebar "Arsip" (tanpa "Dokumen & Arsip"), tanpa Dokumen Aktif di pusat Arsip, shortcut Dokumen di Monitoring,
 *   redirect `/arsip` → `/dokumen`, preservasi arsip historis pasca-Reopen.
 * - Cakupan dokumen: Pelatihan (Peserta, Pengajar, Seminar Kit, Check-in) + FGD (Narasumber) + Arsip historis.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BASE, loginUi, resetRateLimits } from "./helpers";

const EVIDENCE_SHOTS = path.resolve(process.cwd(), "..", "..", "evidence", "m9.4.2", "screenshots");
mkdirSync(EVIDENCE_SHOTS, { recursive: true });

type SeedM942 = { trainingId: string; fgdId: string };

function runSeed(mode: "seed" | "cleanup"): SeedM942 | null {
  const out = execFileSync(process.execPath, [path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"), "tests/e2e/seed-m942.ts", mode], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
  return mode === "seed" ? (JSON.parse(out) as SeedM942) : null;
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(EVIDENCE_SHOTS, name), fullPage: true });
}

async function readAdminStyleSnapshot(page: Page) {
  return page.evaluate(() => {
    const htmlStyle = getComputedStyle(document.documentElement);
    const bodyStyle = getComputedStyle(document.body);
    const sidebarEl = document.querySelector("aside");
    const cardEl = document.querySelector('[data-testid="document-panel"]');
    const tabListEl = document.querySelector('[role="tablist"]');
    return {
      isDark: document.documentElement.classList.contains("dark"),
      hasPrintAttr: document.documentElement.hasAttribute("data-print-page"),
      leakedPrintLinks: document.querySelectorAll('link[data-print-stylesheet="1"]').length,
      htmlBg: htmlStyle.backgroundColor,
      bodyBg: bodyStyle.backgroundColor,
      bodyColor: bodyStyle.color,
      bodyFont: bodyStyle.fontFamily,
      bodyFontSize: bodyStyle.fontSize,
      sidebarBg: sidebarEl ? getComputedStyle(sidebarEl).backgroundColor : null,
      cardBg: cardEl ? getComputedStyle(cardEl).backgroundColor : null,
      cardColor: cardEl ? getComputedStyle(cardEl).color : null,
      tabListBg: tabListEl ? getComputedStyle(tabListEl).backgroundColor : null,
    };
  });
}

test.describe.configure({ mode: "serial" });

test.describe("M9.4.2 — Corrective UAT (Print Isolation, Theme Integrity, Simplified Arsip)", () => {
  let seed: SeedM942;

  test.beforeAll(() => {
    seed = runSeed("seed")!;
  });
  test.afterAll(() => {
    runSeed("cleanup");
  });
  test.beforeEach(async () => {
    await resetRateLimits();
  });

  test("WP-2 & WP-3: Light/Dark mode → print tab terpisah → cancel/PDF/berulang → same-tab Back/Forward → Monitoring/Arsip/Reopen", async ({ page }) => {
    test.setTimeout(240_000);
    await loginUi(page);

    // 1. WP-2: Verifikasi Sidebar 'Arsip' (tanpa 'Dokumen & Arsip') dan redirect kompatibilitas `/arsip` → `/dokumen`.
    const nav = page.getByRole("navigation").first();
    await expect(nav).toContainText("Kegiatan");
    await expect(nav).toContainText("Monitoring");
    await expect(nav).toContainText("Arsip");
    await expect(nav).not.toContainText("Dokumen & Arsip");

    await page.goto(`${BASE}/arsip`);
    await expect(page).toHaveURL(/\/dokumen$/);
    await expect(page.getByTestId("archive-center")).toBeVisible();
    await expect(page.getByTestId("doc-view-dokumen")).toHaveCount(0);
    await expect(page.getByTestId("dc-table")).toHaveCount(0);

    // 2. WP-2: Monitoring memiliki shortcut Dokumen langsung ke Workspace Tab Dokumen tanpa menduplikasi pusat dokumen.
    await page.goto(`${BASE}/monitoring`);
    await expect(page.getByTestId("mc-table")).toContainText("Pelatihan M942 Lengkap (Sintetis)");
    await shot(page, "m942-01-monitoring-shortcut.png");
    await page.getByTestId("mc-row").filter({ hasText: "Pelatihan M942 Lengkap (Sintetis)" }).getByTestId("mc-docs").click();
    await expect(page).toHaveURL(new RegExp(`/kegiatan/${seed.trainingId}.*tab=dokumen`));
    await expect(page.getByTestId("document-panel")).toBeVisible();

    // 3. WP-3 (Light Mode): Cetak Peserta pada tab terpisah → Cancel → Save as PDF → Tutup Tab → warna tetap identik.
    await page.evaluate(() => {
      localStorage.setItem("absen-theme", "light");
      document.documentElement.classList.remove("dark");
    });
    await page.reload();
    await expect(page.getByTestId("document-panel")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 120));
    const scrollBeforeLight = await page.evaluate(() => window.scrollY);
    const beforeLight = await readAdminStyleSnapshot(page);
    expect(beforeLight.isDark).toBe(false);
    expect(beforeLight.bodyBg).not.toBe("rgb(233, 238, 245)");

    const [pLight] = await Promise.all([page.context().waitForEvent("page"), page.getByTestId("doc-print-PESERTA").click()]);
    await pLight.waitForLoadState("domcontentloaded");
    await expect(pLight.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    // Simulasi Print → Cancel & cetak ulang beberapa kali
    await pLight.evaluate(() => {
      (window as unknown as { __c?: number }).__c = 0;
      window.print = () => {
        (window as unknown as { __c?: number }).__c = ((window as unknown as { __c?: number }).__c ?? 0) + 1;
      };
    });
    await pLight.getByTestId("print-trigger").click();
    await pLight.getByTestId("print-trigger").click();
    expect(await pLight.evaluate(() => (window as unknown as { __c?: number }).__c)).toBe(2);
    // Simulasi Save as PDF (automated Chromium print-to-PDF)
    await pLight.emulateMedia({ media: "print" });
    const pdf1 = await pLight.pdf({ preferCSSPageSize: true, printBackground: true, format: "A4", displayHeaderFooter: false });
    expect(pdf1.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    await pLight.emulateMedia({ media: "screen" });
    // Tutup tab cetak aman
    await pLight.getByTestId("print-close").click();
    await expect.poll(() => pLight.isClosed(), { timeout: 5_000 }).toBe(true);

    // Verifikasi halaman admin Light Mode tetap utuh (computed style & scroll position) tanpa refresh manual.
    const afterLight = await readAdminStyleSnapshot(page);
    expect(afterLight).toEqual(beforeLight);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeLight);

    // 4. WP-3 (Dark Mode): Beralih ke Mode Gelap lewat tombol UI nyata → cetak Pengajar, Seminar Kit, dan Check-in berulang pada tab terpisah → ZERO perubahan warna!
    await page.getByRole("button", { name: "Gunakan mode gelap" }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await page.waitForTimeout(260);
    await expect(page.getByTestId("document-panel")).toBeVisible();
    const beforeDark = await readAdminStyleSnapshot(page);
    expect(beforeDark.isDark).toBe(true);
    expect(beforeDark.htmlBg).not.toBe("rgb(233, 238, 245)");
    expect(beforeDark.bodyBg).not.toBe("rgb(233, 238, 245)");
    await shot(page, "m942-02-dark-before-print.png");

    for (const kind of ["PENGAJAR", "SEMINAR_KIT", "CHECKIN"] as const) {
      const [tab] = await Promise.all([page.context().waitForEvent("page"), page.getByTestId(`doc-print-${kind}`).click()]);
      await tab.waitForLoadState("domcontentloaded");
      await expect(tab.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
      await tab.emulateMedia({ media: "print" });
      expect(await tab.evaluate(() => getComputedStyle(document.querySelector('[data-testid="print-sheet"]')!).backgroundColor)).toBe("rgb(255, 255, 255)");
      await tab.emulateMedia({ media: "screen" });
      await tab.close();
    }

    const afterDarkTabs = await readAdminStyleSnapshot(page);
    expect(afterDarkTabs).toEqual(beforeDark);
    await shot(page, "m942-03-dark-after-print-tabs.png");

    // 5. WP-3 (Same-Tab Navigation + Browser Back/Forward Stress Test dalam Dark Mode):
    // Buktikan walau pengguna membuka /cetak/dokumen di tab yang SAMA lalu klik Kembali / Back / Forward,
    // TIDAK ADA kebocoran stylesheet #e9eef5 maupun Arial 12px ke halaman admin!
    const directPrintHref = await page.getByTestId("doc-print-PESERTA").getAttribute("href");
    expect(directPrintHref).toBeTruthy();
    await page.goto(`${BASE}${directPrintHref!}`);
    await expect(page.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await page.getByTestId("print-back").click();
    await expect(page).toHaveURL(new RegExp(`/kegiatan/${seed.trainingId}.*tab=dokumen`));
    await expect(page.getByTestId("document-panel")).toBeVisible();

    const afterSameTabReturn = await readAdminStyleSnapshot(page);
    expect(afterSameTabReturn).toEqual(beforeDark);
    expect(afterSameTabReturn.hasPrintAttr).toBe(false);
    expect(afterSameTabReturn.leakedPrintLinks).toBe(0);

    // Uji fallback aman tombol Tutup Tab apabila browser menolak window.close() (tab tunggal):
    await page.goto(`${BASE}${directPrintHref!}`);
    await expect(page.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await page.evaluate(() => {
      window.close = () => {
        /* simulasi browser menolak window.close() */
      };
    });
    await page.getByTestId("print-close").click();
    await expect(page).toHaveURL(new RegExp(`/kegiatan/${seed.trainingId}.*tab=dokumen`), { timeout: 10_000 });
    await expect(page.getByTestId("document-panel")).toBeVisible();
    expect(await readAdminStyleSnapshot(page)).toEqual(beforeDark);

    // Uji Browser Back → masuk print lagi → Browser Forward → kembali ke admin (tanpa refresh!)
    await page.goBack();
    await expect(page).toHaveURL(/\/cetak\/dokumen/);
    await expect(page.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/kegiatan/${seed.trainingId}.*tab=dokumen`));
    await expect(page.getByTestId("document-panel")).toBeVisible();
    const afterBackForward = await readAdminStyleSnapshot(page);
    expect(afterBackForward).toEqual(beforeDark);
    await shot(page, "m942-04-dark-after-back-forward.png");

    // 6. FGD Narasumber + Finalisasi + Arsip + Reopen preservasi arsip historis.
    await page.goto(`${BASE}/kegiatan/${seed.fgdId}?tab=dokumen`);
    await expect(page.getByTestId("doc-card-NARASUMBER")).toBeVisible();
    const [naraTab] = await Promise.all([page.context().waitForEvent("page"), page.getByTestId("doc-print-NARASUMBER").click()]);
    await naraTab.waitForLoadState("domcontentloaded");
    await expect(naraTab.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await expect(naraTab.getByTestId("print-sheet")).toContainText("Narasumber FGD M942");
    await naraTab.close();

    // Finalisasi FGD → keluar dari Monitoring → muncul di Arsip (`/dokumen`) → cetak ulang di tab baru
    await page.goto(`${BASE}/kegiatan/${seed.fgdId}`);
    await page.getByTestId("finalize-open").click();
    await page.locator("#finalize-reason").fill("Finalisasi FGD M942 E2E");
    await page.getByTestId("finalize-typed").fill("FINAL");
    await page.getByTestId("finalize-confirm").click();
    await expect(page.getByTestId("finalize-success")).toBeVisible({ timeout: 20_000 });

    await page.goto(`${BASE}/monitoring`);
    await expect(page.locator("body")).not.toContainText("FGD M942 Narasumber (Sintetis)");

    await page.goto(`${BASE}/dokumen`);
    await expect(page.getByTestId("archive-center")).toContainText("FGD M942 Narasumber (Sintetis)");
    await shot(page, "m942-05-arsip-simplified-dark.png");
    const [archTab] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByTestId("archive-row").filter({ hasText: "FGD M942 Narasumber (Sintetis)" }).first().getByTestId("archive-center-print").click(),
    ]);
    await archTab.waitForLoadState("domcontentloaded");
    await expect(archTab.getByTestId("print-sheet")).toHaveAttribute("data-ready", "1", { timeout: 30_000 });
    await expect(archTab.getByTestId("print-source-badge")).toContainText("Arsip Snapshot · Versi 1");
    await archTab.close();

    // Reopen FGD → arsip historis v1 tetap tersedia di menu Arsip!
    await page.goto(`${BASE}/kegiatan/${seed.fgdId}`);
    await page.getByTestId("reopen-open").click();
    await page.locator("#reopen-reason").fill("Reopen uji preservasi arsip M942");
    await page.getByTestId("reopen-typed").fill("BUKA");
    await page.getByTestId("reopen-confirm").click();
    await expect(page.getByTestId("finalize-open")).toBeVisible({ timeout: 20_000 });

    await page.goto(`${BASE}/dokumen`);
    await expect(page.getByTestId("archive-center")).toContainText("FGD M942 Narasumber (Sintetis)");
    await expect(page.getByTestId("archive-center")).toContainText("Versi 1 · Sebelumnya");
  });
});
