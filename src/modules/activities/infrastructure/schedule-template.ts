import ExcelJS from "exceljs";

/**
 * Template impor jadwal (TD-M3-02). ExcelJS hanya untuk MENULIS. Empat kolom:
 * Tanggal | Waktu Mulai | Waktu Selesai | Mata Pelatihan. Contoh di sheet Petunjuk SINTETIS.
 */
const NAVY = "FF101D30";
const GOLD = "FFC5A66D";
const MAX_ROWS = 501;

export async function buildScheduleTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Absen Digital";
  const data = wb.addWorksheet("Jadwal", { views: [{ state: "frozen", ySplit: 1 }] });
  data.columns = [
    { header: "Tanggal", key: "date", width: 16, style: { numFmt: "yyyy-mm-dd" } },
    { header: "Waktu Mulai", key: "start", width: 14, style: { numFmt: "hh:mm" } },
    { header: "Waktu Selesai", key: "end", width: 14, style: { numFmt: "hh:mm" } },
    { header: "Mata Pelatihan", key: "title", width: 60, style: { numFmt: "@" } },
  ];
  const head = data.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
  head.border = { bottom: { style: "medium", color: { argb: GOLD } } };
  for (let r = 2; r <= MAX_ROWS; r++) {
    data.getCell(r, 1).numFmt = "yyyy-mm-dd";
    data.getCell(r, 2).numFmt = "hh:mm";
    data.getCell(r, 3).numFmt = "hh:mm";
    data.getCell(r, 4).numFmt = "@";
  }
  const help = wb.addWorksheet("Petunjuk");
  help.getColumn(1).width = 110;
  const lines = [
    "PETUNJUK PENGISIAN JADWAL MATA PELATIHAN",
    "",
    "1. Isi mulai baris 2 pada sheet \"Jadwal\". Jangan mengubah judul kolom pada baris 1.",
    "2. Tanggal: ketik sebagai tanggal Excel, atau teks 2026-12-07, atau teks 7 Desember 2026.",
    "   Format angka bergaris miring (07/12/2026) DITOLAK karena ambigu (hari/bulan). Tanggal harus dalam rentang kegiatan.",
    "3. Waktu Mulai dan Waktu Selesai dalam WIB, format JJ:MM (contoh 08:00). Waktu selesai harus setelah waktu mulai.",
    "4. Mata Pelatihan wajib diisi (maksimal 300 karakter). Tanpa rumus.",
    "5. Baris yang identik (tanggal, jam, dan mata pelatihan sama) ditolak. Mata pelatihan sama pada tanggal sama",
    "   di jam berbeda diperbolehkan sebagai sesi berbeda (dengan peringatan).",
    "6. Impor MENAMBAH sesi; jadwal yang sudah ada tidak diganti. Pengajar ditugaskan melalui aplikasi setelah impor.",
    "",
    "CONTOH (data sintetis — jangan disalin sebagai jadwal):",
    "Tanggal      | Waktu Mulai | Waktu Selesai | Mata Pelatihan",
    "2026-12-07   | 08:00       | 10:15         | Pengantar Analisis Kebijakan (Contoh)",
    "2026-12-07   | 10:30       | 12:00         | Pengantar Analisis Kebijakan (Contoh)",
    "2026-12-08   | 08:00       | 10:15         | Teknik Penulisan Naskah (Contoh)",
  ];
  lines.forEach((l, i) => {
    const c = help.getCell(i + 1, 1);
    c.value = l;
    if (i === 0) c.font = { bold: true, size: 13, color: { argb: NAVY } };
  });
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
