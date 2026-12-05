import ExcelJS from "exceljs";
import type { PersonKind } from "@/shared/domain/administrative-sort";
import { PNS_GRADES, PPPK_GRADES } from "@/shared/domain/rank";
import { FIELD_LABEL, TEMPLATE_COLUMNS, type ImportField } from "../domain/import";

/**
 * Template impor XLSX (DEC-094, prompt M2 §18). ExcelJS hanya dipakai untuk MENULIS.
 * Kolom NIP berformat Teks ("@"). Contoh pada sheet Petunjuk SINTETIS (bukan data pegawai).
 */
const MAX_ROWS = 10_001;
const NAVY = "FF101D30";
const GOLD = "FFC5A66D";

/** API runtime ExcelJS 4.4.0 `worksheet.dataValidations.add(range, …)` tidak tercantum di definisi tipenya. */
type RangeValidations = { dataValidations: { add(range: string, validation: ExcelJS.DataValidation): void } };
function rangeValidations(ws: ExcelJS.Worksheet): RangeValidations["dataValidations"] {
  return (ws as unknown as RangeValidations).dataValidations;
}

const WIDTH: Record<ImportField, number> = { name: 42, nip: 22, rank: 12, position: 46, unit: 46, institution: 46 };

const SYNTHETIC: Record<PersonKind, Array<Record<ImportField, string>>> = {
  INTERNAL: [
    { name: "Dr. Contoh Sintetis Satu, S.H., M.H.", nip: "197001012099011001", rank: "IV/b", position: "Kepala Biro Contoh", unit: "Biro Contoh Sintetis", institution: "" },
    { name: "Contoh Sintetis Dua, S.Kom.", nip: "199205152099012002", rank: "III/a", position: "Pranata Komputer Ahli Pertama", unit: "Biro Contoh Sintetis", institution: "" },
    { name: "Contoh Sintetis Tiga", nip: "199803102099011003", rank: "V", position: "Pengadministrasi Perkantoran", unit: "Bagian Contoh Sintetis", institution: "" },
    { name: "Contoh Sintetis Empat", nip: "", rank: "", position: "Pramubakti", unit: "Bagian Contoh Sintetis", institution: "" },
  ],
  EXTERNAL: [
    { name: "Dr. Contoh Eksternal Satu, M.Si.", nip: "197512202099011004", rank: "IV/a", position: "Analis Kebijakan Ahli Madya", unit: "", institution: "Kementerian Contoh Sintetis" },
    { name: "Contoh Eksternal Dua, S.E.", nip: "", rank: "", position: "Konsultan", unit: "", institution: "Lembaga Contoh Sintetis" },
  ],
};

function guidance(kind: PersonKind): string[] {
  const org = kind === "INTERNAL" ? "Unit Kerja" : "Instansi";
  return [
    "PETUNJUK PENGISIAN",
    "",
    `1. Isi data mulai baris 2 pada sheet "Data". Jangan mengubah judul kolom pada baris 1.`,
    `2. Kolom: ${TEMPLATE_COLUMNS[kind].map((f) => FIELD_LABEL[f]).join(" | ")}. Urutan kolom boleh berbeda selama judulnya sama.`,
    `3. Wajib diisi: Nama, Jabatan, dan ${org}. NIP dan Golongan boleh kosong bagi yang memang tidak memilikinya.`,
    "4. NIP: angka saja (6–32 digit, tidak harus 18), diketik sebagai TEKS. Kolom NIP sudah berformat Teks — jangan diubah ke Angka/Number.",
    "   NIP yang tersimpan sebagai angka atau notasi ilmiah (mis. 1,99E+17) akan ditolak karena digitnya (termasuk nol di depan) dapat hilang.",
    "   Kosongkan, isi \"-\", atau isi \"0\" bila tidak memiliki NIP. Jangan membuat NIP fiktif.",
    "5. Golongan PNS: I/a s.d. IV/e (contoh III/a). Golongan PPPK: tanpa huruf, Romawi I s.d. XVII atau angka 1 s.d. 17 (contoh IX atau 9).",
    "   Golongan PPPK tidak disetarakan dengan golongan PNS.",
    kind === "INTERNAL"
      ? "6. Unit Kerja: pilih dari daftar bila tersedia. Unit baru akan ditampilkan di pratinjau dan memerlukan konfirmasi admin."
      : "6. Instansi: teks bebas (nama instansi asal).",
    "7. Nama, gelar, jabatan, dan unit kerja/instansi ditulis sesuai sumber resmi. Sistem tidak mengubah ejaan.",
    "8. Jangan memakai rumus. Sel berisi rumus akan ditolak.",
    "9. Impor ditahan seluruhnya bila masih ada GALAT, KONFLIK, atau GANDA DALAM BERKAS. Perbaiki berkas lalu unggah ulang.",
    "10. Data yang tidak tercantum di berkas TIDAK dinonaktifkan atau dihapus.",
    "",
    "CONTOH (DATA SINTETIS — jangan disalin ke sheet Data):",
  ];
}

export async function buildImportTemplate(kind: PersonKind, unitNames: string[] = []): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Absen Digital";
  wb.created = new Date(Date.UTC(2026, 0, 1));
  const cols = TEMPLATE_COLUMNS[kind];

  const data = wb.addWorksheet("Data", { views: [{ state: "frozen", ySplit: 1 }] });
  data.columns = cols.map((f) => ({ header: FIELD_LABEL[f], key: f, width: WIDTH[f], style: f === "nip" ? { numFmt: "@" } : {} }));
  const header = data.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
  header.border = { bottom: { style: "thin", color: { argb: GOLD } } };
  header.height = 22;
  const nipCol = cols.indexOf("nip") + 1;
  for (let r = 2; r <= MAX_ROWS; r++) data.getCell(r, nipCol).numFmt = "@";

  const ref = wb.addWorksheet("Referensi", { state: "hidden" });
  ref.getCell(1, 1).value = "Golongan";
  const grades = [...PNS_GRADES, ...PPPK_GRADES];
  grades.forEach((g, i) => (ref.getCell(i + 2, 1).value = g));
  const letter = (f: ImportField) => String.fromCharCode(64 + cols.indexOf(f) + 1);
  rangeValidations(data).add(`${letter("rank")}2:${letter("rank")}${MAX_ROWS}`, {
    type: "list",
    allowBlank: true,
    formulae: [`Referensi!$A$2:$A$${grades.length + 1}`],
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Golongan",
    error: "Gunakan golongan PNS (I/a–IV/e) atau PPPK (I–XVII).",
  });
  if (kind === "INTERNAL" && unitNames.length > 0) {
    ref.getCell(1, 2).value = "Unit Kerja";
    unitNames.forEach((u, i) => (ref.getCell(i + 2, 2).value = u));
    rangeValidations(data).add(`${letter("unit")}2:${letter("unit")}${MAX_ROWS}`, {
      type: "list",
      allowBlank: true,
      formulae: [`Referensi!$B$2:$B$${unitNames.length + 1}`],
      // Informasi saja: unit baru tetap dapat diketik dan akan dikonfirmasi di pratinjau.
      showErrorMessage: true,
      errorStyle: "information",
      errorTitle: "Unit Kerja",
      error: "Unit ini belum ada di referensi. Unit baru akan ditampilkan di pratinjau untuk dikonfirmasi.",
    });
  }

  const help = wb.addWorksheet("Petunjuk");
  help.getColumn(1).width = 4;
  const lines = guidance(kind);
  lines.forEach((t, i) => {
    const c = help.getCell(i + 1, 2);
    c.value = t;
    if (i === 0) c.font = { bold: true, size: 13, color: { argb: NAVY } };
  });
  const start = lines.length + 1;
  cols.forEach((f, i) => {
    const c = help.getCell(start, i + 2);
    c.value = FIELD_LABEL[f];
    c.font = { bold: true };
    help.getColumn(i + 2).width = Math.max(help.getColumn(i + 2).width ?? 10, WIDTH[f]);
  });
  SYNTHETIC[kind].forEach((row, r) => {
    cols.forEach((f, i) => {
      const c = help.getCell(start + 1 + r, i + 2);
      c.value = row[f];
      if (f === "nip") c.numFmt = "@";
    });
  });
  data.state = "visible";
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: "visible" }];
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
