/**
 * Regresi hidrasi (M2.0, KI-M11-01 / DEC-090).
 *
 * Akar masalah yang terbukti: konstanta skrip tema diimpor oleh Server Component dari modul
 * "use client", sehingga isi `<script>` di `<head>` menjadi *client reference* RSC. Bila chunk
 * modul tersebut belum termuat saat hidrasi dimulai, anak `<head>` tertangguhkan (suspend);
 * React 19 memutar ulang `<head>` dan penunjuk hidrasi tertinggal di `<meta charset>`, sehingga
 * elemen pertama `<body>` dinyatakan tidak cocok (#418).
 *
 * Uji ini membuat kondisi pemicu menjadi deterministik: chunk JS milik segmen layout/halaman
 * ditunda, sehingga hidrasi dimulai sebelum modul klien halaman tersedia.
 */
import { expect, test, type Page } from "@playwright/test";
import { loginUi, resetRateLimits } from "./helpers";

const ROW_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

function rscPayload(html: string): string {
  return [...html.matchAll(ROW_RE)].map((m) => JSON.parse(m[1]!) as string).join("");
}

/** Chunk JS milik segmen (layout admin & halaman) — bukan runtime/framework bersama. */
function segmentChunks(payload: string): string[] {
  const framework = new Set([...payload.matchAll(/^[67]:"(\/_next\/static\/chunks\/[^"]+)"/gm)].map((m) => m[1]!));
  const all = [...payload.matchAll(/"src":"(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map((m) => m[1]!);
  return [...new Set(all)].filter((c) => !framework.has(c));
}

async function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

test.beforeEach(async () => {
  await resetRateLimits();
});

test("payload RSC: isi skrip tema di <head> berupa string literal, bukan client reference", async ({ page }) => {
  await loginUi(page);
  for (const path of ["/", "/pengaturan", "/masuk"]) {
    const html = await (await page.request.get(path)).text();
    const payload = rscPayload(html);
    const htmlRow = /\["\$","html",null,\{[\s\S]*?"head",null,\{"children":(\[[\s\S]*?\])\}\]/.exec(payload);
    expect(htmlRow, `baris <html> pada ${path}`).not.toBeNull();
    expect(htmlRow![1], `anak <head> pada ${path}`).toContain('"__html":"(function(){');
    expect(htmlRow![1]).not.toMatch(/"__html":"\$/);
  }
});

for (const path of ["/pengaturan", "/"]) {
  test(`tanpa galat hidrasi #418 saat chunk segmen ${path} terlambat (tema gelap + sidebar ciut)`, async ({ page }) => {
    const errors = await collectErrors(page);
    await loginUi(page);
    await page.evaluate(() => {
      localStorage.setItem("absen-theme", "dark");
      localStorage.setItem("absen-sidebar", "collapsed");
    });
    const delayed = segmentChunks(rscPayload(await (await page.request.get(path)).text()));
    expect(delayed.length).toBeGreaterThan(0);
    for (const chunk of delayed) {
      await page.route(`**${chunk}`, async (route) => {
        await new Promise((r) => setTimeout(r, 1200));
        await route.continue();
      });
    }
    errors.length = 0;
    await page.goto(path);
    await expect(page.locator("main#konten h1")).toBeVisible();
    await page.waitForTimeout(800);
    expect(errors.filter((e) => /#418|hydrat/i.test(e)), "galat hidrasi").toEqual([]);
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveAttribute("data-sidebar", "collapsed");
    await expect(page.getByTestId("sidebar-desktop")).toHaveCSS("width", "72px");
  });
}

test("muat ulang & buka langsung berulang: tema dan sidebar konsisten, tanpa galat hidrasi", async ({ browser }) => {
  for (const [theme, collapsed] of [
    ["dark", true],
    ["light", false],
    ["dark", false],
    ["light", true],
  ] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors = await collectErrors(page);
    await loginUi(page);
    await page.evaluate(
      ([t, c]) => {
        localStorage.setItem("absen-theme", t);
        if (c) localStorage.setItem("absen-sidebar", "collapsed");
        else localStorage.removeItem("absen-sidebar");
      },
      [theme, collapsed] as const,
    );
    for (const path of ["/pengaturan", "/", "/pengaturan"]) {
      await page.goto(path);
      await page.reload();
      await expect(page.locator("main#konten h1")).toBeVisible();
      if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
      else await expect(page.locator("html")).not.toHaveClass(/dark/);
      if (collapsed) await expect(page.locator("html")).toHaveAttribute("data-sidebar", "collapsed");
      else await expect(page.locator("html")).not.toHaveAttribute("data-sidebar", "collapsed");
    }
    expect(errors.filter((e) => /#418|hydrat/i.test(e))).toEqual([]);
    await ctx.close();
  }
});
