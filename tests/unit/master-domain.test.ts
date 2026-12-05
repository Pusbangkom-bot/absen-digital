/** Domain master data M2 — data SINTETIS. */
import { describe, expect, it } from "vitest";
import { detectPositionLevel } from "@/modules/master-data/domain/position-level";
import { parseNip, validatePerson, tidyText, searchKey, unitNameKey } from "@/modules/master-data/domain/identity";
import { birthDateIsoFromNip, maskNip } from "@/shared/domain/nip";
import { parseRank, PNS_GRADES, PPPK_GRADES } from "@/shared/domain/rank";
import { synthNip } from "../support/xlsx-fixtures";

describe("golongan PNS & PPPK (DEC-092)", () => {
  it("PNS: bentuk kanonik, kapitalisasi dinormalkan, batas huruf per ruang", () => {
    expect(parseRank("III/a")).toMatchObject({ ok: true, rank: { scheme: "PNS", grade: "III/a" }, changed: false });
    expect(parseRank("IV/A")).toMatchObject({ ok: true, rank: { scheme: "PNS", grade: "IV/a" }, changed: true });
    expect(parseRank(" ii / c ")).toMatchObject({ ok: true, rank: { scheme: "PNS", grade: "II/c" } });
    expect(parseRank("IV/e")).toMatchObject({ ok: true, rank: { grade: "IV/e" } });
    expect(parseRank("III/e").ok).toBe(false);
    expect(parseRank("I/e").ok).toBe(false);
    expect(PNS_GRADES).toHaveLength(17);
  });
  it("PPPK: Romawi I–XVII, tidak disetarakan dengan PNS", () => {
    expect(parseRank("IX")).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: "IX" } });
    expect(parseRank("v")).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: "V" }, changed: true });
    expect(parseRank("XVII")).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: "XVII" } });
    expect(parseRank("XVIII").ok).toBe(false);
    expect(PPPK_GRADES).toHaveLength(17);
  });
  it("I–IV tanpa huruf dibaca PPPK dan ditandai untuk ditampilkan", () => {
    for (const g of ["I", "II", "III", "IV"]) expect(parseRank(g)).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: g }, ambiguousRoman: true });
    expect(parseRank("IX")).toMatchObject({ ambiguousRoman: false });
  });
  it("kosong, '-', '0' → tanpa golongan; teks lain → galat (tidak ditebak)", () => {
    for (const v of ["", "-", "0", null]) expect(parseRank(v)).toMatchObject({ ok: true, rank: null });
    for (const v of ["Penata (III/c)", "3a", "Gol III"]) expect(parseRank(v).ok).toBe(false);
  });
});

describe("klasifikasi golongan OD-30 (DEC-105)", () => {
  it("PNS selalu berakhiran huruf a–e", () => {
    for (const g of ["I/a", "II/d", "III/c", "IV/e", "iv/b"]) expect(parseRank(g)).toMatchObject({ ok: true, rank: { scheme: "PNS" } });
  });
  it("Romawi tanpa huruf → PPPK, termasuk I dan III", () => {
    for (const g of ["I", "III", "V", "VII", "IX", "X", "XVII"]) expect(parseRank(g)).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: g } });
    expect(parseRank("I")).toMatchObject({ ambiguousRoman: true });
    expect(parseRank("III")).toMatchObject({ ambiguousRoman: true });
  });
  it("angka Arab tanpa huruf → PPPK (dinormalkan ke Romawi, ditandai berubah)", () => {
    expect(parseRank("9")).toEqual({ ok: true, rank: { scheme: "PPPK", grade: "IX" }, changed: true, ambiguousRoman: false });
    expect(parseRank("1")).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: "I" } });
    expect(parseRank("17")).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: "XVII" } });
    expect(parseRank(" 5 ")).toMatchObject({ ok: true, rank: { scheme: "PPPK", grade: "V" } });
  });
  it("kosong/'-'/'0' TIDAK otomatis PPPK; angka di luar 1–17 dan nilai tak dikenal → galat", () => {
    for (const v of ["", "-", "0", null, undefined]) expect(parseRank(v)).toMatchObject({ ok: true, rank: null });
    for (const v of ["18", "09", "00", "IV/f", "III/", "/a", "Gol. 3", "PPPK", "V/a", "XVIII", "3.0", "1e1"]) {
      const r = parseRank(v);
      expect(r.ok, v).toBe(false);
    }
  });
});

describe("NIP (FR-MD-07, DEC-096, DEC-106)", () => {
  const nip = synthNip("1985-07-21", 12);
  it("18 digit tersimpan identik sebagai string", () => {
    expect(parseNip(nip)).toEqual({ ok: true, nip, note: null });
    expect(typeof (parseNip(nip) as { nip: string }).nip).toBe("string");
  });
  it("kosong, '-', '0' → NULL", () => {
    for (const v of ["", " ", "-", "0", null]) expect(parseNip(v)).toEqual({ ok: true, nip: null, note: null });
  });
  it("spasi dihapus dan dicatat; pemisah lain ditolak", () => {
    const spaced = `${nip.slice(0, 8)} ${nip.slice(8, 14)} ${nip.slice(14, 15)} ${nip.slice(15)}`;
    expect(parseNip(spaced)).toEqual({ ok: true, nip, note: "Spasi di dalam NIP dihapus." });
    expect(parseNip(`${nip.slice(0, 8)}.${nip.slice(8)}`).ok).toBe(false);
    expect(parseNip(`${nip.slice(0, 8)}-${nip.slice(8)}`).ok).toBe(false);
  });
  it("DEC-106: panjang 6–32 digit diterima identik (tidak harus 18) — tanpa potong/padding", () => {
    for (const len of [6, 8, 9, 14, 16, 17, 18, 20, 32]) {
      const v = "1234567890".repeat(4).slice(0, len);
      expect(parseNip(v), String(len)).toEqual({ ok: true, nip: v, note: null });
    }
    // Nol di depan dipertahankan apa adanya.
    expect(parseNip("00123456")).toEqual({ ok: true, nip: "00123456", note: null });
    expect(parseNip("012345678901234567")).toEqual({ ok: true, nip: "012345678901234567", note: null });
  });
  it("di luar 6–32 digit → galat dengan panjang terbaca (tidak dipotong, tidak ditambah nol)", () => {
    const r5 = parseNip("12345");
    expect(r5).toMatchObject({ ok: false });
    expect((r5 as { reason: string }).reason).toContain("terbaca 5 digit");
    const r33 = parseNip("1".repeat(33));
    expect((r33 as { reason: string }).reason).toContain("terbaca 33 digit");
  });
  it("huruf dan notasi ilmiah → galat tanpa merekonstruksi digit", () => {
    expect(parseNip("1,98507E+17")).toMatchObject({ ok: false });
    expect((parseNip("1.98507E+17") as { reason: string }).reason).toMatch(/notasi ilmiah/);
    expect(parseNip(`${nip.slice(0, 17)}X`).ok).toBe(false);
  });
  it("tanggal lahir hanya dari NIP 18 digit dengan tanggal kalender sah", () => {
    expect(birthDateIsoFromNip(nip)).toBe("1985-07-21");
    expect(birthDateIsoFromNip("198502300099011001")).toBeNull(); // 30 Februari
    expect(birthDateIsoFromNip("198513010099011001")).toBeNull(); // bulan 13
    expect(birthDateIsoFromNip("19850721")).toBeNull();
  });
  it("DEC-106: usia tidak dikarang dari NIP non-18 digit walau diawali tanggal sah", () => {
    for (const v of ["19850721", "1985072120", "19850721209901", "1985072120990112", "19850721209901100199"]) expect(birthDateIsoFromNip(v), v).toBeNull();
  });
  it("masking hanya menyisakan 4 digit terakhir (semua panjang)", () => {
    expect(maskNip(nip)).toBe(`${"*".repeat(14)}${nip.slice(-4)}`);
    expect(maskNip("12345678")).toBe("****5678");
    expect(maskNip("123456")).toBe("**3456");
    expect(maskNip(null)).toBe("-");
  });
});

describe("deteksi tingkat jabatan (DEC-091, pola Formulirku)", () => {
  it.each([
    ["Sekretaris Jenderal", "ESELON_I"],
    ["Deputi Bidang Contoh", "ESELON_I"],
    ["Inspektur Utama", "ESELON_I"],
    ["Kepala Biro Contoh", "ESELON_II"],
    ["Kepala Pusat Contoh", "ESELON_II"],
    ["Inspektur I", "ESELON_II"],
    ["Kepala Bagian Contoh", "ESELON_III"],
    ["Kepala Bidang Contoh", "ESELON_III"],
    ["Kepala Subbagian Contoh", "ESELON_IV"],
    ["Kepala Sub Bagian Contoh", "ESELON_IV"],
    ["Analis Kebijakan Ahli Utama", "NON_ESELON"],
    ["Pranata Komputer Ahli Madya", "NON_ESELON"],
    ["Pengadministrasi Perkantoran", "NON_ESELON"],
  ])("%s → %s", (title, level) => {
    expect(detectPositionLevel(title).level).toBe(level);
  });
  it("Plt./Plh./Pj. diperlakukan seperti jabatan yang diemban dan ditandai", () => {
    expect(detectPositionLevel("Plt. Kepala Biro Contoh")).toEqual({ level: "ESELON_II", actingPrefix: true });
    expect(detectPositionLevel("Plh Kepala Bagian Contoh")).toEqual({ level: "ESELON_III", actingPrefix: true });
    expect(detectPositionLevel("Pelaksana Tugas Kepala Pusat Contoh")).toEqual({ level: "ESELON_II", actingPrefix: true });
  });
  it("awalan golongan gaya Formulirku dibuang sebelum deteksi", () => {
    expect(detectPositionLevel("III/b - Kepala Bagian Contoh").level).toBe("ESELON_III");
  });
  it("DEC-102: 'Kepala Badan Keahlian' = Eselon I (ditetapkan PO), termasuk Plt./kapitalisasi/spasi", () => {
    expect(detectPositionLevel("Kepala Badan Keahlian")).toEqual({ level: "ESELON_I", actingPrefix: false });
    expect(detectPositionLevel("  KEPALA   BADAN  KEAHLIAN ").level).toBe("ESELON_I");
    expect(detectPositionLevel("Plt. Kepala Badan Keahlian")).toEqual({ level: "ESELON_I", actingPrefix: true });
  });
  it("DEC-102: TIDAK digeneralisasi — 'Kepala Badan …' lain tetap Non-Eselon (koreksi manual admin)", () => {
    for (const t of ["Kepala Badan Contoh", "Kepala Badan Urusan Rumah Tangga", "Kepala Badan", "Kepala Badan KeahlianContoh"]) {
      expect(detectPositionLevel(t).level, t).toBe("NON_ESELON");
    }
    // Jabatan yang hanya MEMUAT frasa (bukan diawali) tidak ikut.
    expect(detectPositionLevel("Sekretaris Kepala Badan Keahlian").level).toBe("NON_ESELON");
    expect(detectPositionLevel("Tenaga Ahli Kepala Badan Keahlian").level).toBe("NON_ESELON");
  });
});

describe("validasi identitas (manual = impor)", () => {
  it("wajib: nama, jabatan, unit (internal) / instansi (eksternal)", () => {
    const r = validatePerson({ kind: "INTERNAL", name: " ", nip: null, positionTitle: "", unitName: "", rank: null });
    expect(r).toEqual({ ok: false, errors: { name: "Nama wajib diisi.", positionTitle: "Jabatan wajib diisi.", unit: "Unit Kerja wajib dipilih." } });
    const e = validatePerson({ kind: "EXTERNAL", name: "Contoh", nip: null, positionTitle: "Konsultan", institution: "", rank: null });
    expect(e).toMatchObject({ ok: false, errors: { institution: "Instansi wajib diisi." } });
  });
  it("eksternal non-ASN: NIP & golongan tidak wajib", () => {
    const r = validatePerson({ kind: "EXTERNAL", name: "Contoh Non ASN", nip: "-", positionTitle: "Narasumber", institution: "Lembaga Contoh", rank: "" });
    expect(r).toMatchObject({ ok: true, value: { nip: null, rank: null, positionLevel: "NON_ESELON", birthDate: null } });
  });
  it("nama & gelar panjang dipertahankan apa adanya (hanya spasi dirapikan)", () => {
    const name = "Prof. Dr. Ir. Contoh Nama Sangat Panjang Sekali Sintetis, S.H., M.H., M.Kn., Ph.D.";
    const r = validatePerson({ kind: "INTERNAL", name: `  ${name.replace(", M.H.", ",  M.H.")} `, nip: null, positionTitle: "Analis", unitName: "Biro Contoh", rank: "IV/a" });
    expect(r.ok && r.value.name).toBe(name);
    expect(r.ok && r.value.notes).toContain("Spasi berlebih pada Nama dirapikan.");
    expect(validatePerson({ kind: "INTERNAL", name: "x".repeat(201), nip: null, positionTitle: "A", unitName: "B", rank: null })).toMatchObject({ ok: false, errors: { name: expect.stringContaining("200") } });
  });
  it("koreksi manual tingkat jabatan menang atas deteksi", () => {
    const r = validatePerson({ kind: "INTERNAL", name: "Contoh", nip: null, positionTitle: "Kepala Badan Contoh", unitName: "Badan Contoh", rank: "IV/c", positionLevelOverride: "ESELON_I" });
    expect(r).toMatchObject({ ok: true, value: { positionLevel: "ESELON_I", positionLevelSource: "MANUAL", detectedLevel: "NON_ESELON" } });
  });
  it("normalisasi pencarian tidak mengubah tampilan", () => {
    expect(searchKey("  Ádì  SÉTIAWAN ")).toBe("adi setiawan");
    expect(tidyText("  Biro   Umum ")).toBe("Biro Umum");
    expect(unitNameKey("Biro  UMUM ")).toBe(unitNameKey("biro umum"));
  });
});
