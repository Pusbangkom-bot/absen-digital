/**
 * Gate publikasi (DEC-112 / Master Prompt M3 §14). Fungsi murni: menerima ringkasan kegiatan dari server
 * dan menghasilkan GALAT (memblok) serta PERINGATAN (boleh dipublikasikan setelah diakui).
 * Peringatan diakui lewat `ackKey`: bila data berubah sehingga daftar peringatan berbeda, admin harus
 * meninjau ulang (server membandingkan kunci yang dikirim dengan kunci terbaru).
 */
import { formTypesFor, type ActivityKind, type FormType } from "./categories";
import { analyzeSchedule, type ScheduleItem } from "./schedule";
import { dayDiff, isValidDate, MAX_ACTIVITY_DAYS } from "./time";

export type PublishSnapshot = {
  kind: ActivityKind;
  /** Kode kategori baku (mis. "FGD") untuk aturan daftar hadir Narasumber. */
  categoryCode?: string | null;
  name: string;
  /** M8: Kegiatan Lainnya tanpa Bentuk Kegiatan. */
  activityFormRequired?: boolean;
  organizer: { id: string; active: boolean } | null;
  startDate: string | null;
  endDate: string | null;
  attendanceMode: "SEKALI" | "HARIAN" | null;
  allowOther: boolean;
  datesReviewed: boolean;
  forms: FormType[];
  sessions: ScheduleItem[];
  participants: number;
  /** M9.4.1: jumlah narasumber aktif pada FGD bila form NARASUMBER diaktifkan. */
  speakers?: number;
  /** Sesi aktif tanpa pengajar aktif (pelatihan). */
  sessionsWithoutTeacher: string[];
  maxTolerance: { before: number; after: number };
  /** M6.1 Closeout: daftar barang Seminar Kit aktif melampaui batas 15 × 80 / tinggi baris PDF. */
  auxKitOverLimit?: boolean;
};

export type PublishIssue = { code: string; message: string; step: 1 | 2 | 3 | 4; sessionIds?: string[] };
export type PublishEvaluation = { errors: PublishIssue[]; warnings: PublishIssue[]; ackKey: string };

/** FNV-1a 32-bit — kunci deterministik ringkas untuk pengakuan peringatan (bukan keamanan). */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function evaluatePublish(s: PublishSnapshot): PublishEvaluation {
  const errors: PublishIssue[] = [];
  const warnings: PublishIssue[] = [];
  if (!s.name.trim()) errors.push({ code: "NAME", message: "Nama kegiatan wajib diisi.", step: 1 });
  if (s.activityFormRequired) errors.push({ code: "ACTIVITY_FORM", message: "Isi Bentuk Kegiatan untuk jenis Kegiatan Lainnya (mis. Benchmarking, Pendampingan, Studi Banding).", step: 1 });
  if (!s.organizer) errors.push({ code: "ORGANIZER", message: "Unit penyelenggara wajib dipilih.", step: 1 });
  else if (!s.organizer.active) errors.push({ code: "ORGANIZER_INACTIVE", message: "Unit penyelenggara sudah nonaktif. Pilih unit penyelenggara yang aktif.", step: 1 });
  const datesOk = isValidDate(s.startDate) && isValidDate(s.endDate);
  if (!datesOk) errors.push({ code: "DATES", message: "Tanggal mulai dan selesai wajib diisi.", step: 1 });
  else if (s.startDate! > s.endDate!) errors.push({ code: "DATES_ORDER", message: "Tanggal selesai tidak boleh sebelum tanggal mulai.", step: 1 });
  else if (dayDiff(s.startDate!, s.endDate!) + 1 > MAX_ACTIVITY_DAYS) errors.push({ code: "DATES_RANGE", message: `Rentang kegiatan maksimal ${MAX_ACTIVITY_DAYS} hari.`, step: 1 });
  if (s.auxKitOverLimit) errors.push({ code: "AUX_KIT_LIMIT", message: "Daftar barang Seminar Kit melampaui batas (15 barang, 80 karakter, muat dicetak). Perbarui daftar barang di bagian Administrasi pendukung.", step: 4 });
  if (!s.datesReviewed) errors.push({ code: "DATES_REVIEW", message: "Kegiatan hasil duplikasi: tinjau dan konfirmasi tanggal serta jadwal terlebih dahulu.", step: 1 });

  const sortedForms = [...s.forms].sort().join(",");
  const expectedTraining = formTypesFor("PELATIHAN").slice().sort().join(",");
  const nonTrainingOnlyUmum = s.kind === "NONPELATIHAN" && sortedForms === "UMUM";
  const nonTrainingWithSpeaker = s.kind === "NONPELATIHAN" && sortedForms === ["NARASUMBER", "UMUM"].join(",");
  const formsValid = s.kind === "PELATIHAN" ? sortedForms === expectedTraining : nonTrainingOnlyUmum || nonTrainingWithSpeaker;
  if (!formsValid) errors.push({ code: "FORMS", message: "Struktur daftar hadir tidak sesuai jenis kegiatan.", step: 1 });

  if (s.kind === "NONPELATIHAN" && !s.attendanceMode) errors.push({ code: "MODE", message: "Pilih frekuensi daftar hadir (sekali atau harian).", step: 3 });
  if (s.sessions.length === 0) errors.push({ code: "SESSIONS", message: s.kind === "PELATIHAN" ? "Tambahkan minimal satu sesi mata pelatihan." : "Lengkapi jadwal daftar hadir.", step: 3 });
  if (datesOk) {
    const out = s.sessions.filter((x) => x.localDate < s.startDate! || x.endLocalDate > s.endDate!);
    if (out.length) errors.push({ code: "SESSION_RANGE", message: `${out.length} sesi berada di luar rentang tanggal kegiatan.`, step: 3, sessionIds: out.map((x) => x.id) });
  }
  const analysis = analyzeSchedule(s.sessions, s.maxTolerance);
  for (const ids of analysis.identical) errors.push({ code: "SESSION_IDENTICAL", message: "Terdapat sesi identik (tanggal, jam, dan mata pelatihan sama).", step: 3, sessionIds: ids });

  if (s.kind === "PELATIHAN" && s.participants < 1) errors.push({ code: "PARTICIPANTS", message: "Pelatihan memerlukan minimal satu peserta.", step: 2 });
  if (s.kind === "NONPELATIHAN" && s.participants < 1) {
    if (s.allowOther) warnings.push({ code: "EMPTY_ROSTER_OTHER", message: "Daftar peserta masih kosong. Peserta akan mengisi melalui pilihan Lainnya.", step: 2 });
    else errors.push({ code: "PARTICIPANTS", message: "Tambahkan minimal satu peserta atau aktifkan pilihan Lainnya.", step: 2 });
  }

  if (s.kind === "PELATIHAN" && s.sessionsWithoutTeacher.length) {
    warnings.push({ code: "TEACHER_MISSING", message: `${s.sessionsWithoutTeacher.length} sesi belum memiliki pengajar. Publikasi tetap diperbolehkan.`, step: 3, sessionIds: [...s.sessionsWithoutTeacher].sort() });
  }
  if (nonTrainingWithSpeaker && (s.speakers ?? 0) < 1) {
    warnings.push({ code: "SPEAKER_MISSING", message: "Daftar narasumber masih kosong. Anda dapat menambahkan narasumber sekarang atau setelah publikasi, atau menonaktifkan daftar hadir narasumber bila tidak diperlukan.", step: 2 });
  }
  for (const w of analysis.warnings) {
    if (w.type === "SAME_TITLE_SAME_DAY") {
      warnings.push({ code: "SAME_TITLE", message: `"${w.title}" terjadwal lebih dari sekali pada tanggal yang sama. Setiap slot diperlakukan sebagai sesi berbeda.`, step: 3, sessionIds: w.sessionIds });
    } else {
      warnings.push({ code: w.byTolerance ? "OVERLAP_TOLERANCE" : "OVERLAP", message: w.byTolerance ? "Jendela absensi dua sesi bertumpang tindih karena toleransi buka/tutup." : "Dua sesi bertumpang tindih waktunya.", step: w.byTolerance ? 4 : 3, sessionIds: w.sessionIds });
    }
  }
  if (s.kind === "NONPELATIHAN" && s.attendanceMode === "SEKALI" && datesOk && s.startDate !== s.endDate) {
    warnings.push({ code: "SEKALI_MULTIDAY", message: "Mode satu kali pada kegiatan beberapa hari membuka satu jendela absensi kontinu dari waktu mulai hingga waktu selesai. Gunakan mode harian bila memerlukan jeda antarhari.", step: 3 });
  }
  const ackKey = fnv1a(warnings.map((w) => `${w.code}:${(w.sessionIds ?? []).join(",")}`).join("|"));
  return { errors, warnings, ackKey };
}
