/**
 * E2E M2 — Master Database & Import (build produksi, DB uji, data SINTETIS).
 * Screenshot bukti: docs/milestones/M2/screenshots/closeout/ (closeout M2; M2 asli tidak ditimpa).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { excelJsWorkbook, type EjCell } from "../support/xlsx-fixtures";
import { BASE, loginUi, resetRateLimits, withDb } from "./helpers";

// Closeout M2: bukti baru di subfolder agar screenshot tinjauan M2 tidak tertimpa.
const SHOTS = path.join(process.cwd(), "var", "test-artifacts", "screenshots", "regresi-m2");
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string, fullPage = true) => page.screenshot({ path: path.join(SHOTS, name), fullPage });

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** NIP sintetis: TMT mustahil 2099. */
const nip = (y: number, m: number, d: number, seq: number, g = 1) => `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}209901${g}${String(seq).padStart(3, "0")}`;

const UNITS = ["Biro Perencanaan Sintetis", "Biro Umum Sintetis", "Pusat Data Sintetis", "Bagian Tata Usaha Sintetis"];
const FIRST = ["Andika", "Bunga", "Cahya", "Dimas", "Eka", "Fajar", "Gita", "Hendra", "Indah", "Joko", "Kirana", "Laras", "Made", "Nanda", "Oki", "Putri", "Raka", "Sekar", "Tegar", "Utari"];
const LAST = ["Pratama", "Lestari", "Wibowo", "Anggraini", "Saputra", "Kusuma", "Permata", "Nugroho", "Wardani", "Hidayat"];

function internalRows(): EjCell[][] {
  const rows: EjCell[][] = [["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"]];
  const spec: Array<[string, string]> = [
    ["Kepala Biro Perencanaan Sintetis", "IV/c"],
    ["Plt. Kepala Pusat Data Sintetis", "IV/b"],
    ["Kepala Bagian Program Sintetis", "IV/a"],
    ["Kepala Subbagian Anggaran Sintetis", "III/d"],
    ["Kepala Subbagian Umum Sintetis", "III/c"],
    ["Analis Kebijakan Ahli Madya", "IV/b"],
    ["Pranata Komputer Ahli Muda", "III/c"],
    ["Perencana Ahli Pertama", "III/a"],
    ["Pengadministrasi Perkantoran", "II/c"],
    ["Operator Layanan Operasional", "V"],
    ["Penata Layanan Operasional", "VII"],
    ["Pengolah Data dan Informasi", "IX"],
  ];
  for (let i = 0; i < 36; i++) {
    const [title, grade] = spec[i % spec.length]!;
    const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 3) % LAST.length]}${i % 4 === 0 ? ", S.E., M.M." : i % 5 === 0 ? ", S.Kom." : ""}`;
    rows.push([i + 1, name, i === 35 ? "-" : nip(1965 + (i % 30), 1 + (i % 12), 1 + (i % 27), i), i === 35 ? "" : grade, i === 35 ? "Pramubakti" : title, UNITS[i % UNITS.length]!]);
  }
  return rows;
}

async function uploadFile(page: Page, name: string, buffer: Buffer) {
  await page.getByTestId("import-file").setInputFiles({ name, mimeType: XLSX, buffer });
  await page.getByTestId("import-upload").click();
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => localStorage.setItem("absen-theme", t), theme);
}

function hydrationErrors(page: Page) {
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && /#418|hydrat/i.test(m.text())) errs.push(m.text());
  });
  return errs;
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async () => {
  await resetRateLimits();
});

test.describe("keamanan API master", () => {
  test("tanpa sesi: API 401, halaman dialihkan ke /masuk; mutasi tanpa CSRF/Origin ditolak", async ({ page, request }) => {
    expect((await request.get("/api/admin/master/persons?kind=INTERNAL")).status()).toBe(401);
    expect((await request.get("/api/admin/master/template?kind=INTERNAL")).status()).toBe(401);
    expect((await request.post("/api/admin/master/import?kind=INTERNAL", { data: Buffer.from("x"), headers: { Origin: BASE } })).status()).toBe(401);
    await page.goto("/pegawai");
    await expect(page).toHaveURL(/\/masuk/);
    await loginUi(page);
    const noCsrf = await page.request.post("/api/admin/master/persons", { data: { kind: "EXTERNAL", name: "X", nip: null, positionTitle: "Y", institution: "Z", rank: null }, headers: { Origin: BASE } });
    expect(noCsrf.status()).toBe(403);
    const badOrigin = await page.request.post("/api/admin/master/organizers", { data: { name: "X" }, headers: { Origin: "https://contoh-jahat.invalid" } });
    expect(badOrigin.status()).toBe(403);
    const list = await page.request.get("/api/admin/master/persons?kind=INTERNAL");
    expect(list.status()).toBe(200);
    expect(list.headers()["cache-control"]).toContain("no-store");
  });
});

test.describe("Database Pegawai — impor & tampilan", () => {
  test("empty state, unduh template, wizard impor → konfirmasi unit → simpan", async ({ page }) => {
    const errs = hydrationErrors(page);
    await loginUi(page);
    await page.goto("/pegawai");
    await expect(page.getByRole("heading", { name: "Database Pegawai", level: 1 })).toBeVisible();
    await expect(page.getByText("Belum ada data pegawai")).toBeVisible();
    await shot(page, "01-pegawai-empty-light.png");

    const dl = page.waitForEvent("download");
    await page.getByRole("link", { name: "Unduh Template" }).click();
    expect((await dl).suggestedFilename()).toBe("Template_Database_Pegawai.xlsx");

    await page.getByRole("link", { name: "Impor Excel" }).first().click();
    await expect(page.getByRole("heading", { name: "Impor Database Pegawai" })).toBeVisible();
    await shot(page, "05-impor-langkah1-unggah.png");
    await uploadFile(page, "pegawai-sintetis.xlsx", await excelJsWorkbook(internalRows(), { textColumns: [3] }));
    await expect(page.getByTestId("preview-table")).toBeVisible();
    await expect(page.getByTestId("count-NEW")).toContainText("36");
    await expect(page.getByTestId("import-readiness")).toHaveText(/Impor ditahan/);
    await expect(page.getByTestId("import-blockers")).toContainText("unit kerja baru belum dikonfirmasi");
    await shot(page, "06-impor-pratinjau-unit-baru.png");
    await page.getByTestId("confirm-units").check();
    await expect(page.getByTestId("import-readiness")).toHaveText(/Siap disimpan/);
    await page.getByTestId("import-commit").click();
    await page.getByRole("button", { name: "Ya, simpan semua" }).click();
    await expect(page.getByTestId("import-result")).toBeVisible();
    await expect(page.getByTestId("import-result")).toContainText("36");
    await shot(page, "07-impor-hasil.png");
    expect(errs).toEqual([]);
  });

  test("berkas bermasalah: GALAT, GANDA DALAM BERKAS, NIP angka → impor ditahan, alasan per baris", async ({ page }) => {
    await loginUi(page);
    await page.goto("/pegawai/impor");
    const rows: EjCell[][] = [
      ["Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"],
      ["Baris Valid Sintetis", nip(1980, 1, 1, 901), "III/a", "Analis", UNITS[0]!],
      ["NIP Kurang Digit", "19800", "III/a", "Analis", UNITS[0]!],
      ["Golongan Salah", nip(1981, 2, 2, 902), "III/z", "Analis", UNITS[0]!],
      ["", nip(1982, 3, 3, 903), "III/a", "", UNITS[0]!],
      ["Ganda Satu", nip(1983, 4, 4, 904), "III/a", "Analis", UNITS[1]!],
      ["Ganda Dua", nip(1983, 4, 4, 904), "III/a", "Analis", UNITS[1]!],
      ["NIP Sebagai Angka", 198505052099019050, "III/b", "Analis", UNITS[1]!],
    ];
    await uploadFile(page, "bermasalah-sintetis.xlsx", await excelJsWorkbook(rows));
    await expect(page.getByTestId("import-blockers")).toBeVisible();
    await expect(page.getByTestId("count-ERROR")).toContainText("4");
    await expect(page.getByTestId("count-DUPLICATE_IN_FILE")).toContainText("2");
    await expect(page.getByTestId("import-commit")).toBeDisabled();
    await page.getByRole("button", { name: "Tampilkan baris bermasalah" }).click();
    await expect(page.getByTestId("row-3")).toContainText("NIP harus 6–32 digit (terbaca 5 digit)");
    await expect(page.getByTestId("row-8")).toContainText("tersimpan sebagai angka");
    await expect(page.getByTestId("row-6")).toContainText("baris 7");
    await shot(page, "08-impor-validasi-bermasalah.png");
    await page.getByRole("button", { name: "Batalkan impor" }).click();
    await expect(page.getByTestId("import-upload")).toBeVisible();
    const persons = await withDb((c) => c.query(`SELECT count(*)::int n FROM person WHERE full_name = 'Baris Valid Sintetis'`));
    expect(persons.rows[0].n).toBe(0);
  });

  test("daftar: urutan administratif, pencarian, filter, paginasi, light/dark, ponsel", async ({ page }) => {
    const errs = hydrationErrors(page);
    await loginUi(page);
    await page.goto("/pegawai?per=25");
    await expect(page.getByTestId("directory-count")).toHaveText("36 pegawai");
    const firstRow = page.getByTestId("person-table").locator("tbody tr").first();
    await expect(firstRow).toContainText("Kepala Biro Perencanaan Sintetis");
    await shot(page, "02-pegawai-light.png");
    // Pencarian NIP: hasil ditemukan, tetapi NIP TIDAK masuk URL (prompt M2 §17).
    const targetNip = nip(1965, 1, 1, 0);
    await page.getByTestId("directory-search").fill(targetNip);
    await expect(page.getByTestId("directory-count")).toHaveText("1 pegawai");
    await expect(page.getByTestId("person-table")).toContainText(targetNip);
    expect(page.url()).not.toMatch(/\d{6,}/);
    await page.getByTestId("directory-search").fill("tata usaha");
    await expect(page.getByTestId("directory-count")).toHaveText("9 pegawai");
    await page.getByTestId("directory-search").fill("");
    await expect(page.getByTestId("directory-count")).toHaveText("36 pegawai");
    await page.getByLabel("Filter golongan").selectOption("PPPK");
    await expect(page.getByTestId("directory-count")).toHaveText("8 pegawai");
    await page.getByLabel("Filter golongan").selectOption("");
    await page.getByLabel("Filter tingkat jabatan").selectOption("ESELON_IV");
    await expect(page.getByTestId("directory-count")).toHaveText("6 pegawai");
    await page.getByRole("button", { name: "Hapus filter" }).click();
    await page.getByRole("button", { name: "Halaman berikutnya" }).click();
    await expect(page).toHaveURL(/hal=2/);
    await expect(page.getByText("Menampilkan 26–36 dari 36")).toBeVisible();
    await page.getByRole("button", { name: "Nama A–Z" }).click();
    await expect(page).toHaveURL(/urut=name/);
    await expect(page).not.toHaveURL(/hal=2/);

    await setTheme(page, "dark");
    await page.goto("/pegawai");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await shot(page, "03-pegawai-dark.png");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/pegawai");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shot(page, "04-pegawai-mobile-dark.png");
    await setTheme(page, "light");
    await page.reload();
    await shot(page, "04b-pegawai-mobile-light.png");
    expect(errs).toEqual([]);
  });

  // Regresi M6.1 Final Recovery: dua perubahan filter beruntun sebelum navigasi pertama selesai
  // (server lambat) tidak boleh membawa parameter basi (gol=PPPK) ke navigasi kedua.
  test("filter beruntun saat server lambat: parameter filter sebelumnya tidak terbawa", async ({ page }) => {
    await loginUi(page);
    await page.goto("/pegawai?gol=PPPK");
    await expect(page.getByTestId("directory-count")).toHaveText("8 pegawai");
    await page.route("**/pegawai?**", async (route) => {
      if (route.request().headers()["rsc"]) await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.getByLabel("Filter golongan").selectOption("");
    await page.getByLabel("Filter tingkat jabatan").selectOption("ESELON_IV");
    await expect(page).toHaveURL(/tingkat=ESELON_IV/, { timeout: 10_000 });
    await expect(page.getByTestId("directory-count")).toHaveText("6 pegawai", { timeout: 10_000 });
    expect(page.url()).not.toMatch(/gol=/);
    await page.unroute("**/pegawai?**");
  });

  test("input manual: validasi per field (nilai dipertahankan), tambah, ubah, nonaktif, hapus", async ({ page }) => {
    await loginUi(page);
    await page.goto("/pegawai");
    await page.getByRole("button", { name: "Tambah Pegawai" }).click();
    const form = page.getByTestId("person-form");
    await form.getByLabel("Nama lengkap dan gelar *").fill("Manual Sintetis, S.H.");
    await form.getByLabel("NIP").fill("12345");
    await form.getByRole("button", { name: "Simpan" }).click();
    await expect(form.getByText("NIP harus 6–32 digit (terbaca 5 digit).")).toBeVisible();
    await expect(form.getByText("Jabatan wajib diisi.")).toBeVisible();
    await expect(form.getByText("Unit Kerja wajib dipilih.")).toBeVisible();
    await expect(form.getByLabel("Nama lengkap dan gelar *")).toHaveValue("Manual Sintetis, S.H.");
    await shot(page, "09-form-validasi.png", false);
    await form.getByLabel("NIP").fill(nip(1979, 9, 9, 777));
    await form.getByLabel("Golongan").selectOption("PNS:IV/a");
    await form.getByLabel("Jabatan *").fill("Kepala Bagian Humas Sintetis");
    await expect(form.getByLabel("Tingkat jabatan (pengurutan)")).toContainText("terdeteksi Eselon III");
    await form.getByRole("combobox", { name: "Unit Kerja *" }).fill("umum");
    await page.getByRole("option", { name: "Biro Umum Sintetis" }).click();
    await form.getByRole("button", { name: "Simpan" }).click();
    await expect(page.getByRole("status").filter({ hasText: "ditambahkan" })).toBeVisible();
    await page.getByTestId("directory-search").fill("manual sintetis");
    await expect(page.getByTestId("directory-count")).toHaveText("1 pegawai");

    // Ubah
    await page.getByRole("button", { name: "Aksi untuk Manual Sintetis, S.H." }).first().click();
    await page.getByRole("menuitem", { name: "Ubah data" }).click();
    await page.getByTestId("person-form").getByLabel("Jabatan *").fill("Kepala Bagian Humas dan Protokol Sintetis");
    await page.getByTestId("person-form").getByRole("button", { name: "Simpan" }).click();
    await expect(page.getByRole("status").filter({ hasText: "disimpan" })).toBeVisible();

    // Konflik versi: data diubah perangkat lain saat formulir terbuka.
    await page.getByRole("button", { name: "Aksi untuk Manual Sintetis, S.H." }).first().click();
    await page.getByRole("menuitem", { name: "Ubah data" }).click();
    await withDb((c) => c.query(`UPDATE person SET version = version + 1 WHERE full_name = 'Manual Sintetis, S.H.'`));
    await page.getByTestId("person-form").getByRole("button", { name: "Simpan" }).click();
    await expect(page.getByTestId("person-form").getByText(/diubah dari perangkat lain/)).toBeVisible();
    await page.getByRole("button", { name: "Muat versi terbaru" }).click();
    await page.getByTestId("person-form").getByRole("button", { name: "Simpan" }).click();
    await expect(page.getByRole("status").filter({ hasText: "disimpan" })).toBeVisible();

    // Nonaktif → hapus permanen (belum pernah dirujuk)
    await page.getByRole("button", { name: "Aksi untuk Manual Sintetis, S.H." }).first().click();
    await page.getByRole("menuitem", { name: "Nonaktifkan" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Nonaktifkan" }).click();
    await expect(page.getByTestId("person-table").getByText("Nonaktif")).toBeVisible();
    await page.getByRole("button", { name: "Aksi untuk Manual Sintetis, S.H." }).first().click();
    await page.getByRole("menuitem", { name: "Hapus permanen…" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("belum pernah digunakan");
    await shot(page, "10-konfirmasi-hapus.png", false);
    await page.getByRole("alertdialog").getByRole("button", { name: "Hapus permanen" }).click();
    await expect(page.getByTestId("directory-count")).toHaveText("0 pegawai");
    const audit = await withDb((c) => c.query(`SELECT action FROM audit_log WHERE action LIKE 'master.person.%' ORDER BY id`));
    expect(audit.rows.map((r: { action: string }) => r.action)).toEqual(expect.arrayContaining(["master.person.create", "master.person.update", "master.person.deactivate", "master.person.delete"]));
  });
});

test.describe("Database Eksternal & Pengaturan", () => {
  test("eksternal: non-ASN tanpa NIP/golongan; tampilan instansi", async ({ page }) => {
    const errs = hydrationErrors(page);
    await loginUi(page);
    await page.goto("/eksternal");
    await expect(page.getByRole("heading", { name: "Database Eksternal", level: 1 })).toBeVisible();
    for (const [name, nipValue, rank, title, inst] of [
      ["Narasumber Sintetis Satu", "", "", "Konsultan Kebijakan", "PT Contoh Sintetis"],
      ["Dr. Dosen Sintetis, M.Si.", nip(1972, 5, 5, 811), "PNS:IV/b", "Lektor Kepala", "Universitas Contoh Sintetis"],
      ["Pejabat Daerah Sintetis", nip(1970, 6, 6, 812), "PNS:IV/c", "Kepala Biro Organisasi", "Pemerintah Provinsi Contoh"],
    ] as const) {
      await page.getByRole("button", { name: "Tambah Data" }).first().click();
      const form = page.getByTestId("person-form");
      await form.getByLabel("Nama lengkap dan gelar *").fill(name);
      if (nipValue) await form.getByLabel("NIP (bila ada)").fill(nipValue);
      if (rank) await form.getByLabel("Golongan (bila ada)").selectOption(rank);
      await form.getByLabel("Jabatan *").fill(title);
      await form.getByLabel("Instansi *").fill(inst);
      await form.getByRole("button", { name: "Simpan" }).click();
      await expect(form).toBeHidden();
    }
    await expect(page.getByTestId("directory-count")).toHaveText("3 data eksternal");
    const names = await page.getByTestId("person-table").locator("tbody tr td:nth-child(2)").allInnerTexts();
    expect(names).toEqual(["Pejabat Daerah Sintetis", "Dr. Dosen Sintetis, M.Si.", "Narasumber Sintetis Satu"]);
    await shot(page, "11-eksternal-light.png");
    await setTheme(page, "dark");
    await page.reload();
    await shot(page, "12-eksternal-dark.png");
    await setTheme(page, "light");
    expect(errs).toEqual([]);
  });

  test("pengaturan: unit penyelenggara (tambah, unik, ubah, nonaktif) & referensi unit kerja", async ({ page }) => {
    await loginUi(page);
    await page.goto("/pengaturan");
    const org = page.getByTestId("organizer-manager");
    for (const n of ["Pusat Pengembangan Kompetensi Sintetis", "Biro Pelatihan Sintetis"]) {
      await org.getByRole("button", { name: "Tambah unit penyelenggara" }).click();
      await page.getByLabel("Nama unit *").fill(n);
      await page.getByRole("button", { name: "Simpan" }).click();
      await expect(org.getByText(n)).toBeVisible();
    }
    await org.getByRole("button", { name: "Tambah unit penyelenggara" }).click();
    await page.getByLabel("Nama unit *").fill("biro  PELATIHAN sintetis");
    await page.getByRole("button", { name: "Simpan" }).click();
    await expect(page.getByText(/sudah ada/).first()).toBeVisible();
    await page.getByRole("button", { name: "Batal" }).click();
    await org.getByRole("button", { name: "Nonaktifkan Biro Pelatihan Sintetis" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Nonaktifkan" }).click();
    await expect(org.getByRole("row", { name: /Biro Pelatihan Sintetis/ })).toContainText("Nonaktif");
    await expect(page.getByTestId("work-unit-manager")).toContainText("Biro Perencanaan Sintetis");
    await page.getByRole("heading", { name: "Unit Penyelenggara" }).scrollIntoViewIfNeeded();
    await shot(page, "13-pengaturan-unit.png");
    const audit = await withDb((c) => c.query(`SELECT count(*)::int n FROM audit_log WHERE action LIKE 'master.organizer.%'`));
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(3);
  });

  test("dashboard menampilkan ringkasan master nyata; menu master aktif tanpa label Segera", async ({ page }) => {
    await loginUi(page);
    // M8: ringkasan master ringkas di Akses Cepat Dashboard (jumlah pegawai aktif nyata).
    await expect(page.getByTestId("dashboard-quick")).toContainText("pegawai aktif");
    const sidebar = page.getByTestId("sidebar-desktop");
    await expect(sidebar.getByRole("link", { name: "Database Pegawai" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Database Eksternal" })).toBeVisible();
    await expect(sidebar.getByText("Kegiatan")).toBeVisible();
    await expect(page.getByText("Sesi login", { exact: true })).toHaveCount(0);
    await shot(page, "14-dashboard-master.png");
  });
});
