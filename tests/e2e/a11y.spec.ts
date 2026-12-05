/**
 * Aksesibilitas M1.1 (DEC-082): axe-core (WCAG 2.0/2.1/2.2 A & AA) + pemeriksaan keyboard,
 * fokus modal, indikator fokus, dan reduced motion. Hasil mentah tiap pemindaian disimpan di
 * var/test-artifacts/a11y/*.json. Lolos axe ≠ patuh WCAG penuh (pemeriksaan manual tetap diperlukan).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { excelJsWorkbook } from "../support/xlsx-fixtures";
import { BASE, SHOTS, loginUi, resetRateLimits } from "./helpers";

const OUT = path.join(process.cwd(), "var", "test-artifacts", "a11y");
mkdirSync(OUT, { recursive: true });
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function scan(page: Page, label: string, include?: string) {
  let builder = new AxeBuilder({ page }).withTags([...WCAG_TAGS, "best-practice"]);
  if (include) builder = builder.include(include);
  const r = await builder.analyze();
  const summarize = (items: typeof r.violations) =>
    items.map((v) => ({ id: v.id, impact: v.impact, tags: v.tags.filter((t) => t.startsWith("wcag") || t === "best-practice"), nodes: v.nodes.length, targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")) }));
  const wcagViolations = r.violations.filter((v) => v.tags.some((t) => WCAG_TAGS.includes(t)));
  const bestPractice = r.violations.filter((v) => !v.tags.some((t) => WCAG_TAGS.includes(t)));
  writeFileSync(
    path.join(OUT, `${label}.json`),
    JSON.stringify(
      {
        label,
        url: page.url(),
        axeVersion: r.testEngine.version,
        theme: await page.evaluate(() => (document.documentElement.classList.contains("dark") ? "dark" : "light")),
        viewport: page.viewportSize(),
        passes: r.passes.length,
        wcagViolations: summarize(wcagViolations),
        bestPracticeViolations: summarize(bestPractice),
        incomplete: summarize(r.incomplete),
      },
      null,
      2,
    ),
  );
  expect(wcagViolations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), `pelanggaran WCAG pada ${label}`).toEqual([]);
  expect(bestPractice.map((v) => v.id), `pelanggaran best-practice pada ${label}`).toEqual([]);
}

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => localStorage.setItem("absen-theme", t), theme);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark).*$/);
}

test.beforeEach(async () => {
  await resetRateLimits();
});

test.describe("axe-core — halaman publik", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const vp of [
      { name: "desktop", width: 1440, height: 900 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      test(`login ${theme} ${vp.name}`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto("/masuk");
        await useTheme(page, theme);
        await scan(page, `login-${theme}-${vp.name}`);
      });
    }
  }

  test("login: status galat validasi & pesan setelah keluar", async ({ page }) => {
    await page.goto("/masuk");
    await page.getByRole("button", { name: "Masuk" }).click();
    await expect(page.getByText("Username wajib diisi.")).toBeVisible();
    await scan(page, "login-validasi");
    await page.goto("/masuk?alasan=keluar");
    await expect(page.getByRole("status")).toBeVisible();
    await scan(page, "login-pesan-keluar");
  });
});

test.describe("axe-core — area admin", () => {
  test.beforeEach(async ({ page }) => {
    await loginUi(page);
    await expect(page).toHaveURL(`${BASE}/`);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`dashboard & pengaturan ${theme} (desktop)`, async ({ page }) => {
      await useTheme(page, theme);
      await scan(page, `dashboard-${theme}`);
      await page.goto("/pengaturan");
      if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
      else await expect(page.locator("html")).not.toHaveClass(/dark/);
      await scan(page, `pengaturan-${theme}`);
    });

    test(`sidebar diciutkan ${theme}`, async ({ page }) => {
      await useTheme(page, theme);
      await page.getByRole("button", { name: "Ciutkan sidebar" }).click();
      await expect(page.getByTestId("sidebar-desktop")).toHaveCSS("width", "72px");
      await scan(page, `sidebar-collapsed-${theme}`, '[data-testid="sidebar-desktop"]');
      await page.getByRole("button", { name: "Perluas sidebar" }).click();
    });

    test(`dialog konfirmasi keluarkan semua ${theme}`, async ({ page }) => {
      await page.goto("/pengaturan");
      await useTheme(page, theme);
      await page.getByRole("button", { name: "Keluarkan semua" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await page.waitForTimeout(300);
      await scan(page, `dialog-keluarkan-semua-${theme}`);
      if (theme === "dark") await page.screenshot({ path: path.join(SHOTS, "09b-dialog-konfirmasi-dark.png") });
      await page.keyboard.press("Escape");
    });

    test(`ponsel: dashboard & drawer ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await useTheme(page, theme);
      await scan(page, `mobile-dashboard-${theme}`);
      await page.getByRole("button", { name: "Buka menu navigasi" }).click();
      await expect(page.getByTestId("sidebar-drawer")).toBeVisible();
      await page.waitForTimeout(300);
      await scan(page, `mobile-drawer-${theme}`);
    });
  }
});

test.describe("axe-core — master data M2", () => {
  test.beforeEach(async ({ page }) => {
    await loginUi(page);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`halaman master ${theme} (desktop & ponsel)`, async ({ page }) => {
      await useTheme(page, theme);
      for (const p of ["/pegawai", "/eksternal", "/pegawai/impor", "/pengaturan"]) {
        await page.goto(p);
        await expect(page.locator("main#konten h1")).toBeVisible();
        await scan(page, `m2${p.replaceAll("/", "-")}-${theme}`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/pegawai");
      await scan(page, `m2-pegawai-mobile-${theme}`);
    });

    test(`formulir tambah & pratinjau impor ${theme}`, async ({ page }) => {
      await useTheme(page, theme);
      await page.goto("/pegawai");
      await page.getByRole("button", { name: "Tambah Pegawai" }).first().click();
      await page.getByTestId("person-form").getByRole("button", { name: "Simpan" }).click();
      await expect(page.getByText("Nama wajib diisi.")).toBeVisible();
      await page.waitForTimeout(300);
      await scan(page, `m2-form-validasi-${theme}`);
      await page.keyboard.press("Escape");
      await page.goto("/eksternal/impor");
      const buf = await excelJsWorkbook([
        ["Nama", "NIP", "Jabatan", "Instansi", "Golongan"],
        ["Aksesibilitas Sintetis", "", "Konsultan", "PT Contoh Sintetis", ""],
        ["", "123", "", "", "III/z"],
      ]);
      await page.getByTestId("import-file").setInputFiles({ name: "a11y.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: buf });
      await page.getByTestId("import-upload").click();
      await expect(page.getByTestId("preview-table")).toBeVisible();
      await scan(page, `m2-impor-pratinjau-${theme}`);
      await page.getByRole("button", { name: "Batalkan impor" }).click();
    });
  }
});

test.describe("Keyboard, fokus, reduced motion", () => {
  test("login dapat diselesaikan dengan keyboard; setiap elemen fokus punya indikator terlihat", async ({ page }) => {
    await page.goto("/masuk");
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const cs = getComputedStyle(el);
        return { name: el.getAttribute("aria-label") || el.id || el.textContent?.trim() || el.tagName, outline: cs.outlineStyle, outlineWidth: cs.outlineWidth };
      });
      if (!info) continue;
      seen.push(info.name);
      expect(info.outline, `indikator fokus ${info.name}`).not.toBe("none");
      expect(parseFloat(info.outlineWidth)).toBeGreaterThanOrEqual(2);
    }
    expect(seen).toEqual(expect.arrayContaining(["password", "Tampilkan password"]));
  });

  test("dialog konfirmasi: fokus masuk ke dialog, terkunci, Esc menutup dan fokus kembali ke pemicu", async ({ page }) => {
    await loginUi(page);
    await page.goto("/pengaturan");
    const trigger = page.getByRole("button", { name: "Keluarkan semua" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Batal" })).toBeFocused(); // aksi aman sebagai fokus awal
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    // Sesi tidak dicabut oleh pembatalan.
    expect((await page.request.get("/api/admin/session")).status()).toBe(200);
  });

  test("prefers-reduced-motion: transisi & animasi praktis dinonaktifkan", async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await resetRateLimits();
    await loginUi(page);
    const dur = await page.getByTestId("sidebar-desktop").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(dur)).toBeLessThan(0.001);
    await page.goto("/pengaturan");
    await page.getByRole("button", { name: "Keluarkan semua" }).click();
    const anim = await page.getByRole("alertdialog").evaluate((el) => getComputedStyle(el).animationDuration);
    expect(parseFloat(anim)).toBeLessThan(0.001);
    await ctx.close();
  });

  test("tanpa animasi berulang tak henti saat halaman diam", async ({ page }) => {
    await loginUi(page);
    const infinite = await page.evaluate(() =>
      document.getAnimations().filter((a) => {
        const t = a.effect?.getTiming();
        return t && t.iterations === Infinity;
      }).length,
    );
    expect(infinite).toBe(0);
  });
});
