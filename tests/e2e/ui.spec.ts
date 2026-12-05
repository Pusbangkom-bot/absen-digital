import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BASE, SHOTS, loginUi, resetRateLimits, withDb } from "./helpers";

test.beforeEach(async ({ page }) => {
  await resetRateLimits();
  await loginUi(page);
  await expect(page).toHaveURL(`${BASE}/`);
});

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => localStorage.setItem("absen-theme", t), theme);
  await page.reload();
}

test.describe("Floating Sidebar & navigasi", () => {
  test("struktur menu sesuai arahan PO; menu belum tersedia jelas non-aktif", async ({ page }) => {
    const sidebar = page.getByTestId("sidebar-desktop");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByText("Ruang Kerja", { exact: true })).toBeVisible();
    await expect(sidebar.getByText("Administrasi", { exact: true })).toBeVisible();
    // M8 §5.3: tiga kelompok — Ruang Kerja, Data Master, Administrasi.
    await expect(sidebar.getByText("Data Master", { exact: true })).toBeVisible();
    const order = await sidebar.locator("nav li").allInnerTexts();
    expect(order.map((t) => t.split("\n")[0]!.trim())).toEqual([
      "Dashboard",
      "Kegiatan",
      "Monitoring",
      "Dokumen & Arsip",
      "Database Pegawai",
      "Database Eksternal",
      "Riwayat Aktivitas",
      "Pengaturan",
    ]);
    await expect(sidebar.getByText("Administrator", { exact: true })).toBeVisible();
    await expect(sidebar.getByText("Pusbangkom SDM Legislatif")).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "Keluar" })).toBeVisible();
    // Aktif
    await expect(sidebar.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    // M2: Database Pegawai & Eksternal aktif; M3: Kegiatan aktif; M5: Monitoring aktif; M6: Dokumen & Arsip aktif;
    // M7 (Master Prompt M7 §10, lampiran UIUX §8): Riwayat Aktivitas aktif — seluruh menu kini tautan, tanpa "Segera".
    for (const label of ["Kegiatan", "Database Pegawai", "Database Eksternal", "Monitoring", "Dokumen & Arsip", "Riwayat Aktivitas", "Pengaturan"]) {
      await expect(sidebar.getByRole("link", { name: label })).toHaveCount(1);
      await expect(sidebar.locator('[aria-disabled="true"]', { hasText: label })).toHaveCount(0);
    }
    // Tidak ada lagi menu "belum tersedia".
    await expect(sidebar.locator('[aria-disabled="true"]')).toHaveCount(0);
    await expect(sidebar.getByText("Segera")).toHaveCount(0);
    // Tidak ada menu Manajemen Pengguna
    await expect(page.getByText(/Manajemen Pengguna|\bPengguna\b|\bPeran\b|\bGrup\b/)).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOTS, "05-sidebar-expanded.png"), clip: { x: 0, y: 0, width: 320, height: 900 } });
  });

  test("collapse/expand tersimpan di perangkat dan konten tidak tertumpuk", async ({ page }) => {
    const sidebar = page.getByTestId("sidebar-desktop");
    await page.getByRole("button", { name: "Ciutkan sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", "72px");
    const main = page.locator("main#konten");
    const sbBox = (await sidebar.boundingBox())!;
    const mainBox = (await main.boundingBox())!;
    expect(mainBox.x).toBeGreaterThanOrEqual(sbBox.x + sbBox.width);
    await page.screenshot({ path: path.join(SHOTS, "06-sidebar-collapsed.png") });
    await page.reload();
    await expect(sidebar).toHaveCSS("width", "72px");
    // Tooltip label pada mode ikon (hover)
    await sidebar.getByRole("link", { name: "Pengaturan" }).hover();
    await expect(page.getByRole("tooltip", { name: "Pengaturan" })).toBeVisible();
    await page.getByRole("button", { name: "Perluas sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", "260px");
    const mainBox2 = (await main.boundingBox())!;
    const sbBox2 = (await sidebar.boundingBox())!;
    expect(mainBox2.x).toBeGreaterThanOrEqual(sbBox2.x + sbBox2.width);
  });

  test("navigasi keyboard: skip link, fokus terlihat, Enter membuka Pengaturan", async ({ page }) => {
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Lewati ke konten utama" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    // Tab maju (interaksi keyboard nyata) sampai tautan Pengaturan terfokus; catat urutan fokus.
    // M3: menu Kegiatan kini aktif sehingga menambah satu tab stop.
    const link = page.getByTestId("sidebar-desktop").getByRole("link", { name: "Pengaturan" });
    const focusOrder: string[] = [];
    for (let i = 0; i < 20 && !(await link.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press("Tab");
      focusOrder.push(await page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || "").trim()));
    }
    expect(focusOrder).toContain("Dashboard");
    expect(focusOrder).toContain("Kegiatan");
    expect(focusOrder).toContain("Pengaturan");
    await expect(link).toBeFocused();
    const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe("none");
    await page.screenshot({ path: path.join(SHOTS, "07-keyboard-focus.png"), clip: { x: 0, y: 0, width: 320, height: 600 } });
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${BASE}/pengaturan`);
    await expect(link).toHaveAttribute("aria-current", "page");
  });
});

test.describe("Light & Dark Mode", () => {
  test("dashboard light & dark; preferensi tersimpan; tanpa kedipan tema", async ({ page }) => {
    await setTheme(page, "light");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect(page.getByRole("heading", { name: "Tidak ada kegiatan hari ini" })).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, "03-dashboard-light.png"), fullPage: true });

    await page.getByRole("button", { name: "Gunakan mode gelap" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem("absen-theme"))).toBe("dark");
    await page.waitForTimeout(400); // transisi tema 180 ms
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(8, 15, 28)"); // Midnight Navy (background-deep)
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, "04-dashboard-dark.png"), fullPage: true });

    // Tanpa kedipan: kelas .dark sudah ada sebelum skrip aplikasi/hidrasi berjalan.
    await page.route("**/_next/static/**/*.js", (r) => r.abort());
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.unroute("**/_next/static/**/*.js");
  });

  test("halaman Pengaturan: pilihan tema & tabel sesi (light/dark)", async ({ page }) => {
    await page.goto("/pengaturan");
    await expect(page.getByRole("radiogroup", { name: "Tema tampilan" })).toBeVisible();
    await page.getByRole("radio", { name: "Gelap" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, "08-pengaturan-dark.png"), fullPage: true });
    await page.getByRole("radio", { name: "Terang" }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect(page.getByText("Perangkat ini", { exact: true })).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, "08b-pengaturan-light.png"), fullPage: true });
  });

  test("pilihan tema: radiogroup dengan navigasi panah (roving tabindex)", async ({ page }) => {
    await page.goto("/pengaturan");
    await page.getByRole("radio", { name: "Terang" }).click();
    const terang = page.getByRole("radio", { name: "Terang" });
    await expect(terang).toHaveAttribute("tabindex", "0");
    await expect(page.getByRole("radio", { name: "Gelap" })).toHaveAttribute("tabindex", "-1");
    await terang.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Gelap" })).toBeFocused();
    await expect(page.getByRole("radio", { name: "Gelap" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Ikuti Sistem" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Terang" })).toBeFocused();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  });

  test("tema & status sidebar dipulihkan bila atribut <html> dikosongkan (mitigasi React #418, M1.1)", async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem("absen-theme", "dark");
      localStorage.setItem("absen-sidebar", "collapsed");
    });
    await page.goto("/pengaturan");
    await expect(page.locator("html")).toHaveClass(/dark/);
    // Simulasi pemulihan hidrasi React 19 yang mengosongkan atribut elemen <html>.
    await page.evaluate(() => {
      document.documentElement.removeAttribute("class");
      document.documentElement.removeAttribute("data-sidebar");
    });
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveAttribute("data-sidebar", "collapsed");
    await expect(page.getByTestId("sidebar-desktop")).toHaveCSS("width", "72px");
    await page.evaluate(() => localStorage.removeItem("absen-sidebar"));
  });

  test("login dark mode", async ({ page, context }) => {
    await setTheme(page, "dark");
    await context.clearCookies();
    await page.goto("/masuk");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.screenshot({ path: path.join(SHOTS, "01b-login-dark.png"), fullPage: true });
  });
});

test.describe("Responsif", () => {
  for (const width of [360, 768, 1024, 1440]) {
    test(`lebar ${width}px tanpa scroll horizontal`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const p of ["/", "/pengaturan", "/pegawai", "/eksternal", "/pegawai/impor"]) {
        await page.goto(p);
        if (width === 360 && p === "/") await page.screenshot({ path: path.join(SHOTS, "10-mobile-360-dashboard.png"), fullPage: true });
        if (width === 360 && p === "/pengaturan") await page.screenshot({ path: path.join(SHOTS, "10b-mobile-360-pengaturan.png"), fullPage: true });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${p} @${width}`).toBeLessThanOrEqual(0);
      }
    });
  }

  test("ponsel: drawer navigasi dengan fokus terkunci dan Esc menutup", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("sidebar-desktop")).toBeHidden();
    await page.getByRole("button", { name: "Buka menu navigasi" }).click();
    const drawer = page.getByTestId("sidebar-drawer");
    await expect(drawer).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, "11-mobile-drawer.png") });
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await page.getByRole("button", { name: "Buka menu navigasi" }).click();
    await page.getByTestId("sidebar-drawer").getByRole("link", { name: "Pengaturan" }).click();
    await expect(page).toHaveURL(`${BASE}/pengaturan`);
    await expect(page.getByTestId("sidebar-drawer")).toBeHidden();
  });

  test("login ponsel", async ({ page, context }) => {
    await context.clearCookies();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/masuk");
    await page.screenshot({ path: path.join(SHOTS, "12-mobile-login.png"), fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("Konten tanpa data palsu & tanpa fitur out-of-scope", () => {
  test("dashboard: empty state nyata, tanpa angka statistik fiktif, tanpa istilah terlarang", async ({ page }) => {
    const text = await page.locator("main").innerText();
    // M8: Dashboard operasional — empty state nyata; tanpa "Alur administrasi"/"diaktifkan secara bertahap".
    expect(text).toContain("Tidak ada kegiatan hari ini");
    expect(text).not.toMatch(/Alur administrasi|diaktifkan secara bertahap|\bSegera\b/i);
    for (const banned of [/\bJP\b/, /Ekspor Excel/i, /\bPeran\b/, /\bGrup\b/, /Check-?in/i, /Guest/i, /Seminar Kit/i]) expect(text).not.toMatch(banned);
  });

  test("M1.1 (DEC-086): Dashboard tanpa kartu Sesi Login; informasi sesi tetap di Pengaturan", async ({ page }) => {
    const text = await page.locator("main").innerText();
    for (const gone of ["Sesi login", "Perangkat aktif", "Berakhir paling lambat", "Batas tidak aktif", "Kelola sesi"]) expect(text).not.toContain(gone);
    await expect(page.getByTestId("active-session-count")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Kelola sesi" })).toHaveCount(0);
    // M8: tanpa angka fiktif — angka hanya pada KPI & Akses Cepat dan harus = data nyata di DB.
    const kpi = await page.getByTestId("dashboard-kpi").innerText();
    const quick = await page.getByTestId("dashboard-quick").innerText();
    const stray = text.replace(kpi, "").replace(quick, "").replace(/\d{1,2} \w+ \d{4}/, "").match(/\b\d{2,}\b/g);
    expect(stray).toBeNull();
    const counts = await withDb((c) => c.query(`SELECT (SELECT count(*) FROM person WHERE kind='INTERNAL' AND status='ACTIVE')::int AS i, (SELECT count(*) FROM activity WHERE status='DRAF' AND deleted_at IS NULL AND trial_marked_at IS NULL)::int AS d`));
    const nf = new Intl.NumberFormat("id-ID");
    expect(quick).toContain(`${nf.format(counts.rows[0].i)} pegawai aktif`);
    expect(quick).toContain(`${nf.format(counts.rows[0].d)} draf belum dipublikasikan`);
    for (const id of ["kpi-today", "kpi-open", "kpi-missing", "kpi-final"]) await expect(page.getByTestId(id)).toBeVisible();
    await page.goto("/pengaturan");
    await expect(page.getByTestId("active-session-count")).toHaveText(/^\d+$/);
    await expect(page.getByRole("button", { name: "Keluarkan semua" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Daftar perangkat dengan sesi aktif" })).toBeVisible();
  });

  test("M1.1 (DEC-085): Pengaturan tanpa bagian Password Administrator & tanpa perintah terminal", async ({ page }) => {
    await page.goto("/pengaturan");
    const text = await page.locator("main").innerText();
    expect(text).not.toMatch(/Password administrator/i);
    expect(text).not.toMatch(/npm run|admin:password|skrip lokal/i);
    await expect(page.getByRole("heading", { name: "Tampilan" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sesi login" })).toBeVisible();
    for (const opt of ["Terang", "Gelap", "Ikuti Sistem"]) await expect(page.getByRole("radio", { name: opt })).toBeVisible();
  });
});
