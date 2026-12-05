import type { NonTrainingSource, PersonSnapshot, SignatureRecord, TrainingSource } from "../domain/build-model";
import type { PositionLevel } from "../domain/sorting";

/**
 * DATA SINTETIS untuk PoC PDF M1 — bukan data pegawai, bukan bukti kehadiran.
 * - Nama dirangkai dari daftar suku kata fiktif secara deterministik.
 * - NIP sintetis 18 digit memakai segmen TMT "2099xx" (masa depan) sehingga tidak
 *   mungkin sama dengan NIP nyata, sementara segmen tanggal lahir tetap valid untuk uji urutan.
 * - Tanda tangan berupa coretan uji bertanda "UJI" (lihat signatures.ts).
 */
export const SYNTHETIC_NOTICE = "DOKUMEN UJI — DATA SINTETIS — BUKAN BUKTI KEHADIRAN";

const FIRST = ["Andara", "Bimantara", "Citrawati", "Dirgantara", "Elvaretta", "Fadhilla", "Gandawasa", "Harnita", "Indraswari", "Jatmika", "Kirana", "Laksita", "Mahendra", "Nareswari", "Oktavira", "Prameswari", "Qonita", "Rasendriya", "Sekarlangit", "Tirtayasa", "Udayana", "Wiradana", "Yasmira", "Zahranita"];
const LAST = ["Adiwangsa", "Baskoro", "Cakrawala", "Danuarta", "Erlangga", "Fajrianto", "Gumelar", "Hadiprana", "Isnandar", "Jayanegara", "Kusumadewa", "Lesmana", "Mandalika", "Nugrahadi", "Purbasari", "Ratnasari", "Sasmita", "Tanuwijaya", "Utomo", "Wicaksana"];
const JABATAN = ["Analis Kebijakan Ahli Muda", "Pranata Komputer Ahli Pertama", "Penyusun Bahan Kebijakan", "Analis Sumber Daya Manusia Aparatur", "Perancang Peraturan Perundang-undangan Ahli Madya", "Pengelola Data Kepegawaian", "Arsiparis Terampil", "Penata Laksana Barang"];
const UNIT = ["Biro Sumber Daya Manusia Aparatur", "Pusat Perancangan Undang-Undang", "Biro Persidangan I", "Pusat Analisis Anggaran dan Akuntabilitas Keuangan Negara", "Biro Pemberitaan Parlemen", "Pusbangkom SDM Legislatif"];
const GRADES = ["IV/c", "IV/b", "IV/a", "III/d", "III/c", "III/b", "III/a", "II/d", "II/c", null] as const;

function nip(birth: string, serial: number, sex: 1 | 2): string {
  const b = birth.replace(/-/g, "");
  const tmt = `2099${String((serial % 12) + 1).padStart(2, "0")}`;
  return `${b}${tmt}${sex}${String(serial % 1000).padStart(3, "0")}`;
}

function birth(i: number): string {
  const y = 1966 + ((i * 7) % 32);
  const m = ((i * 5) % 12) + 1;
  const d = ((i * 11) % 27) + 1;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Roster deterministik dengan skenario panjang/tanpa NIP/eselon. */
export function syntheticRoster(prefix: string, count: number): PersonSnapshot[] {
  const people: PersonSnapshot[] = [];
  for (let i = 0; i < count; i++) {
    const first = FIRST[(i * 7 + prefix.length) % FIRST.length]!;
    const last = LAST[(i * 3 + 5) % LAST.length]!;
    const bd = birth(i + prefix.length);
    const level: PositionLevel | null = i === 3 ? "ESELON_II" : i === 8 ? "ESELON_III" : i === 12 || i === 20 ? "ESELON_IV" : null;
    people.push({
      id: `${prefix}-${String(i + 1).padStart(3, "0")}`,
      name: `${first} ${last}`,
      nip: nip(bd, i + 101, i % 2 === 0 ? 1 : 2),
      birthDate: null,
      positionLevel: level,
      rankGrade: GRADES[i % GRADES.length] ?? null,
      position:
        level === "ESELON_II"
          ? "Kepala Pusat Pengembangan Kompetensi Sumber Daya Manusia Legislatif"
          : level === "ESELON_III"
            ? "Kepala Bidang Pengembangan Kompetensi Teknis"
            : level === "ESELON_IV"
              ? "Kepala Subbagian Tata Usaha"
              : JABATAN[i % JABATAN.length]!,
      unit: UNIT[i % UNIT.length]!,
    });
  }
  // Skenario wajib M1 §22
  const longName = people[1]!;
  longName.name = "Dr. Ir. Raden Ayu Sekarlangit Prameswari Kusumaningtyas Wicaksananingrum, S.H., M.Kn., M.Si., M.A.P.";
  const noNip = people[4]!;
  noNip.nip = null;
  const longJob = people[6]!;
  longJob.position = "Pengembang Teknologi Pembelajaran Ahli Madya dengan Penugasan Administratif dan Pengembangan Kompetensi Teknis";
  const longUnit = people[9]!;
  longUnit.unit = "Bagian Perencanaan dan Pengembangan Kompetensi Sumber Daya Manusia pada Pusat Pengembangan Kompetensi Sumber Daya Manusia Legislatif";
  const sameName = people[14]!;
  sameName.name = people[15]!.name; // nama sama, orang berbeda (NIP berbeda)
  return people;
}

export type SignatureBank = { normal: Uint8Array[]; wide: Uint8Array; tall: Uint8Array };

function every<T>(list: T[], keep: (i: number) => boolean): T[] {
  return list.filter((_, i) => keep(i));
}

/** Pelatihan: 2 hari, 5 sesi (3 sesi di hari pertama), 36 peserta, 4 pengajar. */
export function trainingFixture(sig: SignatureBank): TrainingSource {
  const participants = syntheticRoster("pst", 36);
  const teachers: TrainingSource["teachers"] = [
    { id: "pgj-1", name: "Prof. Dr. Bimantara Hadiprana Jayanegara, S.Sos., M.Si.", nip: nip("1968-03-14", 901, 1), position: "Widyaiswara Ahli Utama", unit: "Pusbangkom SDM Legislatif", positionLevel: null, rankGrade: "IV/e" },
    { id: "pgj-2", name: "Kirana Laksita Purbasari, S.T., M.T.", nip: nip("1984-11-02", 902, 2), position: "Pranata Komputer Ahli Madya", unit: "Biro Teknologi Informasi Persidangan", positionLevel: null, rankGrade: "IV/a" },
    { id: "pgj-3", name: "Mahendra Udayana Tirtayasa, Ph.D.", nip: null, position: "Dosen Tamu dan Peneliti Senior Kebijakan Legislasi", unit: "Lembaga Kajian Kebijakan Publik dan Tata Kelola Pemerintahan Sintetis", positionLevel: null, rankGrade: null },
    { id: "pgj-4", name: "Nareswari Gumelar", nip: nip("1990-06-21", 904, 2), position: "Analis Kebijakan Ahli Muda", unit: "Pusat Perancangan Undang-Undang", positionLevel: null, rankGrade: "III/c" },
  ];
  const sessions: TrainingSource["sessions"] = [
    { id: "s1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Pengantar Analisis Kebijakan Publik" },
    { id: "s2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Teknik Penyusunan Naskah Akademik dan Pengelolaan Informasi Digital yang Berkelanjutan untuk Mendukung Fungsi Legislasi" },
    { id: "s3", date: "2026-12-07", start: "13:00", end: "15:15", title: "Metodologi Penelitian Hukum" },
    { id: "s4", date: "2026-12-08", start: "08:00", end: "10:15", title: "Pengantar Analisis Kebijakan Publik" },
    { id: "s5", date: "2026-12-08", start: "10:30", end: "12:00", title: "Studi Kasus Penyusunan Rancangan Undang-Undang" },
  ];
  const assignments: TrainingSource["assignments"] = [
    { sessionId: "s1", teacherId: "pgj-1", position: 1 },
    { sessionId: "s2", teacherId: "pgj-1", position: 1 },
    { sessionId: "s2", teacherId: "pgj-2", position: 2 },
    { sessionId: "s3", teacherId: "pgj-3", position: 1 },
    { sessionId: "s4", teacherId: "pgj-1", position: 1 },
    { sessionId: "s5", teacherId: "pgj-2", position: 1 },
    { sessionId: "s5", teacherId: "pgj-4", position: 2 },
  ];
  const participantRecords: SignatureRecord[] = [];
  sessions.forEach((s, si) => {
    // Sebagian peserta belum mengisi (TTD kosong), berbeda per sesi.
    every(participants, (i) => (i + si) % 5 !== 0).forEach((p, k) => {
      participantRecords.push({ sessionId: s.id, personId: p.id, signaturePng: sig.normal[(k + si) % sig.normal.length]! });
    });
  });
  // TTD rasio ekstrem (PDF-FX-08)
  participantRecords.push({ sessionId: "s3", personId: participants[2]!.id, signaturePng: sig.wide });
  participantRecords.push({ sessionId: "s3", personId: participants[3]!.id, signaturePng: sig.tall });

  const teacherRecords: SignatureRecord[] = [
    { sessionId: "s1", personId: "pgj-1", signaturePng: sig.normal[0]! },
    { sessionId: "s2", personId: "pgj-1", signaturePng: sig.normal[1]! },
    { sessionId: "s2", personId: "pgj-2", signaturePng: sig.normal[2]! },
    // s3/pgj-3 belum mengisi
    { sessionId: "s4", personId: "pgj-1", signaturePng: sig.normal[3]! },
    { sessionId: "s5", personId: "pgj-2", signaturePng: sig.wide },
    { sessionId: "s5", personId: "pgj-4", signaturePng: sig.tall },
  ];
  return {
    activityName: "Pelatihan Penyusunan Naskah Akademik Rancangan Undang-Undang",
    organizer: "Unit Penyelenggara Uji (Data Sintetis)",
    sessions,
    participants,
    teachers,
    assignments,
    participantRecords: dedupe(participantRecords),
    teacherRecords,
  };
}

/** Nonpelatihan mode HARIAN 2 hari, 30 peserta roster + 4 peserta tambahan (Lainnya). */
export function nonTrainingFixture(sig: SignatureBank): NonTrainingSource {
  const roster = syntheticRoster("npl", 30);
  const others: NonTrainingSource["others"] = [
    { id: "oth-1", name: "Yasmira Cakrawala Danuarta", nip: null, position: "Konsultan Tata Kelola Kelembagaan", unit: "Instansi Mitra Sintetis A", positionLevel: null, rankGrade: null },
    { id: "oth-2", name: "Wiradana Erlangga, S.E., Ak., CA.", nip: null, position: "Auditor Eksternal", unit: "Kantor Akuntan Publik Fiktif Wiradana dan Rekan", positionLevel: null, rankGrade: null },
    { id: "oth-3", name: "Elvaretta Isnandar", nip: nip("1979-01-30", 933, 2), position: "Analis Kebijakan Ahli Madya", unit: "Kementerian Sintetis Bidang Pendayagunaan Aparatur", positionLevel: null, rankGrade: "IV/a" },
    { id: "oth-4", name: "Gandawasa Lesmana", nip: null, position: "Narasumber Pendamping", unit: "Universitas Fiktif Nusantara", positionLevel: null, rankGrade: null },
  ];
  const sessions: NonTrainingSource["sessions"] = [
    { id: "h1", date: "2026-12-09", start: "09:00", end: "12:00" },
    { id: "h2", date: "2026-12-10", start: "13:30", end: "16:00" },
  ];
  const records: SignatureRecord[] = [];
  sessions.forEach((s, si) => {
    every(roster, (i) => (i + si) % 4 !== 1).forEach((p, k) =>
      records.push({ sessionId: s.id, personId: p.id, signaturePng: sig.normal[(k + 2 * si) % sig.normal.length]! }),
    );
  });
  // Peserta tambahan hanya tercetak pada hari mereka mengisi.
  records.push({ sessionId: "h1", personId: "oth-1", signaturePng: sig.normal[1]! });
  records.push({ sessionId: "h1", personId: "oth-2", signaturePng: sig.normal[4 % sig.normal.length]! });
  records.push({ sessionId: "h2", personId: "oth-3", signaturePng: sig.normal[2]! });
  records.push({ sessionId: "h2", personId: "oth-4", signaturePng: sig.normal[0]! });
  return {
    activityName: "Rapat Koordinasi Penyusunan Program Pengembangan Kompetensi Sumber Daya Manusia Tahun 2027",
    organizer: "Unit Penyelenggara Uji (Data Sintetis)",
    mode: "HARIAN",
    sessions,
    roster,
    others,
    records,
  };
}

function dedupe(records: SignatureRecord[]): SignatureRecord[] {
  const m = new Map<string, SignatureRecord>();
  for (const r of records) m.set(`${r.sessionId}/${r.personId}`, r);
  return [...m.values()];
}

/**
 * Closeout M2 (DEC-106): variasi panjang NIP yang mewakili sumber aktual (6, 8, 14, 16, 18 digit; nol di
 * depan) + batas teknis (24 & 32 digit) untuk uji regresi tata letak PDF. SINTETIS; tidak mengubah
 * fixture sampel M1 yang disetujui (DEC-078).
 */
export const NIP_VARIATION_VALUES = ["012345", "19650505", "19800101209901", "1980010120990112", "198001012099011001", "012345678901234567", "123456789012345678901234", "12345678901234567890123456789012"] as const;

export function nipVariationFixture(sig: SignatureBank): TrainingSource {
  const base = syntheticRoster("nipv", 18); // roster sintetis minimal 16 (skenario wajib M1)
  const participants = base.map((p, i) => ({ ...p, nip: i < NIP_VARIATION_VALUES.length ? NIP_VARIATION_VALUES[i]! : i === NIP_VARIATION_VALUES.length ? null : p.nip }));
  const teachers: TrainingSource["teachers"] = [
    { id: "nv-t1", name: "Prof. Dr. Bimantara Hadiprana Jayanegara, S.Sos., M.Si.", nip: "19650505", position: "Widyaiswara Ahli Utama", unit: "Pusbangkom SDM Legislatif", positionLevel: null, rankGrade: "IV/e" },
    { id: "nv-t2", name: "Kirana Laksita Purbasari, S.T., M.T.", nip: "12345678901234567890123456789012", position: "Pranata Komputer Ahli Madya", unit: "Biro Teknologi Informasi Persidangan", positionLevel: null, rankGrade: "IV/a" },
    { id: "nv-t3", name: "Nareswari Gumelar", nip: "198001012099011001", position: "Analis Kebijakan Ahli Muda", unit: "Pusat Perancangan Undang-Undang", positionLevel: null, rankGrade: "III/c" },
    { id: "nv-t4", name: "Mahendra Udayana Tirtayasa, Ph.D.", nip: "012345", position: "Dosen Tamu", unit: "Lembaga Kajian Sintetis", positionLevel: null, rankGrade: null },
  ];
  const sessions: TrainingSource["sessions"] = [
    { id: "v1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Pengantar Analisis Kebijakan Publik" },
    { id: "v2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Studi Kasus Penyusunan Rancangan Undang-Undang" },
  ];
  const assignments: TrainingSource["assignments"] = [
    { sessionId: "v1", teacherId: "nv-t1", position: 1 },
    { sessionId: "v1", teacherId: "nv-t2", position: 2 },
    { sessionId: "v2", teacherId: "nv-t3", position: 1 },
    { sessionId: "v2", teacherId: "nv-t4", position: 2 },
  ];
  const participantRecords: SignatureRecord[] = [];
  sessions.forEach((s, si) => participants.forEach((p, k) => participantRecords.push({ sessionId: s.id, personId: p.id, signaturePng: sig.normal[(k + si) % sig.normal.length]! })));
  const teacherRecords: SignatureRecord[] = assignments.map((a, k) => ({ sessionId: a.sessionId, personId: a.teacherId, signaturePng: sig.normal[k % sig.normal.length]! }));
  return {
    activityName: "Pelatihan Uji Variasi Panjang NIP",
    organizer: "Unit Penyelenggara Uji (Data Sintetis)",
    sessions,
    participants,
    teachers,
    assignments,
    participantRecords,
    teacherRecords,
  };
}
