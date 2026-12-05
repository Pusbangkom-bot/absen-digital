/** Unit M6.1 — validasi kit/jendela/kesiapan, penamaan PDF, waktu jendela, sel checklist (escape), hitung halaman. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { auxReadiness, kitExceedsLimits, KIT_LIMITS, labelKey, validateKitItems, validateWindow } from "@/modules/activities/domain/auxiliary";
import { KIT_PDF_COLUMNS, kitPrintFit, labelLines } from "@/modules/activities/domain/kit-layout";
import { isAuxForm } from "@/modules/activities/domain/categories";
import { countPages } from "@/modules/documents/application/sectioned-render";
import type { DocumentModel } from "@/modules/documents/domain/model";
import { auxActivityName, kitColumns, windowTime } from "@/modules/documents/domain/operational";
import { renderDocumentHtml } from "@/modules/documents/infrastructure/html-template";

describe("kit & jendela", () => {
  it("validasi daftar barang", () => {
    expect(validateKitItems([]).ok).toBe(false);
    expect(validateKitItems([{ label: "  " }]).ok).toBe(false);
    expect(validateKitItems([{ label: "Tas" }, { label: " tas " }]).ok).toBe(false);
    expect(validateKitItems([{ label: "x".repeat(KIT_LIMITS.labelMax + 1) }]).ok).toBe(false);
    expect(validateKitItems(Array.from({ length: KIT_LIMITS.maxItems + 1 }, (_, i) => ({ label: `B${i}` }))).ok).toBe(false);
    expect(validateKitItems([{ label: "Tas pelatihan" }, { label: "Pulpen" }]).ok).toBe(true);
  });
  it("batas Closeout PO: 15 barang × 80 karakter (batas tepat diterima, lebih ditolak)", () => {
    expect(KIT_LIMITS).toEqual({ maxItems: 15, labelMax: 80 });
    const at = (i: number) => `${String(i + 1).padStart(2, "0")} Map dokumen plastik bening ukuran folio dengan kancing dan label nama kegiatan`.slice(0, 80);
    const fifteen = Array.from({ length: 15 }, (_, i) => ({ label: at(i) }));
    expect(fifteen.every((x) => x.label.length === 80)).toBe(true);
    expect(validateKitItems(fifteen).ok).toBe(true);
    expect(validateKitItems([...fifteen, { label: "Pulpen" }]).ok).toBe(false);
    expect(validateKitItems([{ label: "y".repeat(80) }]).ok).toBe(true);
    const r = validateKitItems([{ label: "y".repeat(81) }]);
    expect(r.ok === false && r.errors.item0).toBe("Maksimal 80 karakter.");
  });
  it("nama ganda konsisten: huruf besar/kecil, spasi, tanda baca, diakritik", () => {
    expect(labelKey("Map A4")).toBe(labelKey(" map-a4. "));
    expect(labelKey("Café")).toBe(labelKey("cafe"));
    expect(labelKey("Pulpen")).not.toBe(labelKey("Pulpen 2"));
    const r = validateKitItems([{ label: "Map A4" }, { label: "Pulpen" }, { label: "MAP-A4" }]);
    expect(r.ok === false && r.errors.item2).toBe("Nama barang sama dengan barang 1.");
  });
  it("tinggi baris PDF diperhitungkan (bukan hanya jumlah & panjang)", () => {
    // 15 × 80 huruf campuran muat di kedua orientasi.
    const mixed = Array.from({ length: 15 }, (_, i) => `${String(i + 1).padStart(2, "0")} Map dokumen plastik bening ukuran folio dengan kancing dan label nama kegiatan`.slice(0, 80));
    expect(kitPrintFit(mixed).ok).toBe(true);
    // Glyph sangat lebar (W/M) 15 × 80 tidak muat → ditolak dengan pesan jelas, tidak dipotong.
    const wide = Array.from({ length: 15 }, (_, i) => `${String(i + 1).padStart(2, "0")} ${"WM".repeat(40)}`.slice(0, 80));
    const v = validateKitItems(wide.map((label) => ({ label })));
    expect(v.ok).toBe(false);
    expect(v.ok === false && v.message).toMatch(/terlalu panjang untuk dicetak utuh/);
    expect(kitExceedsLimits(wide)).toBe(true);
    expect(kitExceedsLimits(mixed)).toBe(false);
    expect(kitExceedsLimits(Array.from({ length: 16 }, (_, i) => `B${i}`))).toBe(true);
    // Opsi A (PO, Final Recovery): muat Portrait tetapi tidak Landscape → TETAP ditolak; pesan menyebut orientasi,
    // persentase peringkasan, dan nomor barang terpanjang.
    const caps = Array.from({ length: 15 }, (_, i) => `${String(i + 1).padStart(2, "0")} MAP DOKUMEN PLASTIK BENING UKURAN FOLIO DENGAN KANCING DAN LABEL NAMA KEGIATAN`.slice(0, 80));
    expect(kitPrintFit(caps).results.map((r) => r.fits)).toEqual([true, false]);
    const vc = validateKitItems(caps.map((label) => ({ label })));
    expect(vc.ok).toBe(false);
    expect(vc.ok === false && vc.message).toMatch(/A4 Landscape \(perlu sekitar \d+% lebih ringkas\)\. Persingkat nama barang terpanjang \(barang [\d, ]+\)/);
    expect(validateKitItems(caps.slice(0, 11).map((label) => ({ label }))).ok).toBe(true);
    // Pembungkusan kata: kata terlalu panjang dipecah per karakter.
    expect(labelLines("Pulpen", 200)).toBe(1);
    expect(labelLines("x".repeat(80), 100)).toBeGreaterThan(3);
  });
  it("jendela: H-1 & lintas tengah malam boleh; terbalik/31+ hari ditolak", () => {
    expect(validateWindow({ startDate: "2026-12-06", startTime: "14:00", endDate: "2026-12-07", endTime: "10:00" }).ok).toBe(true);
    expect(validateWindow({ startDate: "2026-12-06", startTime: "14:00", endDate: "2026-12-06", endTime: "14:00" }).ok).toBe(false);
    expect(validateWindow({ startDate: "2026-12-01", startTime: "00:00", endDate: "2027-01-02", endTime: "00:00" }).ok).toBe(false);
    expect(validateWindow({ startDate: "2026-02-30", startTime: "00:00", endDate: "2026-03-01", endTime: "00:00" }).ok).toBe(false);
  });
  it("kesiapan & jenis", () => {
    expect(auxReadiness({ type: "CHECKIN", enabled: true, hasWindow: true, location: null, kitItemCount: 0 }).ready).toBe(false);
    expect(auxReadiness({ type: "SEMINAR_KIT", enabled: true, hasWindow: true, location: null, kitItemCount: 1 }).ready).toBe(true);
    // Konfigurasi lama di luar batas: tidak dibuka sampai versi baru disimpan.
    expect(auxReadiness({ type: "SEMINAR_KIT", enabled: true, hasWindow: true, location: null, kitItemCount: 20, kitOverLimit: true }).ready).toBe(false);
    expect(isAuxForm("SEMINAR_KIT") && isAuxForm("CHECKIN") && !isAuxForm("PESERTA")).toBe(true);
  });
});

describe("dokumen", () => {
  it("nama kegiatan tanpa 'Pelatihan' ganda", () => {
    expect(auxActivityName("SEMINAR_KIT", "Pelatihan Kepemimpinan")).toBe("Penerimaan Seminar Kit Pelatihan Kepemimpinan");
    expect(auxActivityName("CHECKIN", "  Orientasi   Pegawai ")).toBe("Check-in Bungalow/Wisma Pelatihan Orientasi Pegawai");
  });
  it("waktu jendela satu hari & lintas hari", () => {
    expect(windowTime({ date: "2026-12-06", endDate: "2026-12-06", start: "07:00", end: "10:00" })).toMatch(/^07[.:]00/);
    expect(windowTime({ date: "2026-12-06", endDate: "2026-12-07", start: "14:00", end: "10:00" })).toBe("14:00 (6 Des) - 10:00 (7 Des)");
  });
  it("kolom kit = 100%; sel checklist SVG ter-escape; judul & legenda", () => {
    for (const o of ["portrait", "landscape"] as const) {
      expect(kitColumns(o).reduce((a, c) => a + c.widthPct, 0)).toBe(100);
      expect(Object.values(KIT_PDF_COLUMNS[o]).reduce((a, b) => a + b, 0)).toBe(100);
    }
    const model: DocumentModel = {
      orientation: "portrait",
      variant: "SEMINAR_KIT",
      sections: [
        {
          key: "s",
          title: "DAFTAR PENERIMAAN SEMINAR KIT",
          note: "Centang: diterima; kotak kosong: belum dikonfirmasi diterima.",
          identity: [{ label: "Nama Kegiatan", value: "Penerimaan Seminar Kit Pelatihan X" }],
          columns: kitColumns("portrait"),
          rows: [{ no: 1, cells: { nama: "A", nip: "-", jabatan: "J", unit: "U" }, kit: [{ label: "<b>Tas</b>", checked: true }, { label: "Pulpen", checked: false }] }],
        },
      ],
    } as unknown as DocumentModel;
    const html = renderDocumentHtml(model, { kopPng: new Uint8Array(readFileSync("assets/kop-surat.png")) }, { documentTitle: "x" });
    expect(html).toContain("DAFTAR PENERIMAAN SEMINAR KIT");
    expect(html).not.toContain(">DAFTAR HADIR<");
    expect(html).toContain("&lt;b&gt;Tas&lt;/b&gt;");
    expect((html.match(/<svg class="cb"/g) ?? []).length).toBe(2);
    expect((html.match(/<polyline/g) ?? []).length).toBe(1);
    expect(html).toContain('class="note"');
  });
  it("hitung halaman tanpa parse penuh", () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Pages /Kids [2 0 R 3 0 R] >>\n2 0 obj << /Type /Page >>\n3 0 obj << /Type/Page >>\n", "latin1");
    expect(countPages(pdf)).toBe(2);
  });
  it("Closeout: tidak ada pengecualian baris terbelah (semua baris break-inside: avoid)", () => {
    const model = { orientation: "landscape", variant: "SEMINAR_KIT", sections: [{ key: "s", title: "DAFTAR PENERIMAAN SEMINAR KIT", identity: [], columns: kitColumns("landscape"), rows: [{ no: 1, cells: {}, kit: Array.from({ length: 15 }, () => ({ label: "x".repeat(80), checked: true })) }] }] } as unknown as DocumentModel;
    const html = renderDocumentHtml(model, { kopPng: new Uint8Array(readFileSync("assets/kop-surat.png")) }, { documentTitle: "x" });
    expect(html).not.toContain('class="split"');
    expect(html).not.toMatch(/break-inside:\s*auto/);
    expect(html).toContain("table.grid tr { break-inside: avoid;");
  });
});
