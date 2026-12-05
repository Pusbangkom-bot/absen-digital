import { hariTanggalIndonesia, rentangWaktu } from "@/shared/time";
import { trainingActivityName } from "./activity-name";
import type { ColumnDef, DocumentModel, DocumentRow, DocumentSection, Orientation } from "./model";
import { sortParticipants, type SortablePerson } from "./sorting";

/** Label identitas tanggal pada semua jenis PDF — satu baris (DEC-080, menggantikan "Hari, Tanggal"). */
export const LABEL_HARI_TANGGAL = "Hari & Tanggal";

/**
 * Pembangun DocumentModel (fungsi murni, docs/07 §3–6).
 * Sumber data netral; pada M6 dipetakan dari basis data. Pada M1 dipakai PoC dengan data sintetis.
 */
export type PersonSnapshot = SortablePerson & {
  position: string;
  unit: string;
};

export type SessionSnapshot = {
  id: string;
  /** "YYYY-MM-DD" lokal WIB. */
  date: string;
  start: string;
  end: string;
  /** Mata pelatihan (pelatihan) atau label sesi (nonpelatihan, opsional). */
  title?: string | null;
};

export type SignatureRecord = { sessionId: string; personId: string; signaturePng: Uint8Array };

export type TrainingSource = {
  activityName: string;
  organizer: string;
  sessions: SessionSnapshot[];
  participants: PersonSnapshot[];
  teachers: PersonSnapshot[];
  /** Penugasan aktif; `position` = urutan input (tie-break, default sementara OD-09f). */
  assignments: Array<{ sessionId: string; teacherId: string; position: number }>;
  participantRecords: SignatureRecord[];
  teacherRecords: SignatureRecord[];
};

export type NonTrainingSource = {
  activityName: string;
  organizer: string;
  mode: "SEKALI" | "HARIAN";
  sessions: SessionSnapshot[];
  roster: PersonSnapshot[];
  /** Peserta tambahan (opsi Lainnya) — hanya dicetak pada sesi tempat mereka memiliki catatan aktif. */
  others: PersonSnapshot[];
  records: SignatureRecord[];
};

/** NIP sampai 18 digit muat satu baris pada kolom 18% (A4 portrait 11 px, docs/07 §8). */
const NIP_NOWRAP_MAX = 18;

/** Lebar kolom baseline uji (docs/07 §8; P-09). Final menunggu OD-09b. */
export const PESERTA_COLUMNS: ColumnDef[] = [
  { key: "no", header: "No.", widthPct: 5, align: "center" },
  { key: "nama", header: "Nama", widthPct: 23, align: "left" },
  { key: "nip", header: "NIP", widthPct: 18, align: "center", nowrap: true, nowrapMaxChars: NIP_NOWRAP_MAX },
  { key: "jabatan", header: "Jabatan", widthPct: 21, align: "left" },
  { key: "unit", header: "Unit Kerja / Instansi", widthPct: 18, align: "left" },
  { key: "ttd", header: "Tanda Tangan", widthPct: 15, align: "center" },
];

/**
 * Pengajar: usulan uji docs/07 §8.3 (4/15/18/13/13/14/10/13). Baseline audit Formulirku
 * (5/17/13/15/13/15/10/12) tidak memuat NIP 18 digit pada A4 portrait 11 px.
 */
export const PENGAJAR_COLUMNS: ColumnDef[] = [
  { key: "no", header: "No.", widthPct: 4, align: "center" },
  { key: "nama", header: "Nama", widthPct: 15, align: "left" },
  { key: "nip", header: "NIP", widthPct: 18, align: "center", nowrap: true, nowrapMaxChars: NIP_NOWRAP_MAX },
  { key: "jabatan", header: "Jabatan", widthPct: 13, align: "left" },
  { key: "unit", header: "Unit Kerja / Instansi", widthPct: 13, align: "left" },
  { key: "mapel", header: "Mata Pelatihan", widthPct: 14, align: "left" },
  { key: "waktu", header: "Waktu Mengajar", widthPct: 10, align: "center" },
  { key: "ttd", header: "Tanda Tangan", widthPct: 13, align: "center" },
];

const NIP_EMPTY = "-";

function personCells(p: PersonSnapshot) {
  return { nama: p.name, nip: p.nip ?? NIP_EMPTY, jabatan: p.position || "-", unit: p.unit || "-" };
}

function compareSessions(a: SessionSnapshot, b: SessionSnapshot): number {
  return (
    a.date.localeCompare(b.date) ||
    a.start.localeCompare(b.start) ||
    a.end.localeCompare(b.end) ||
    (a.title ?? "").localeCompare(b.title ?? "", "id") ||
    a.id.localeCompare(b.id)
  );
}

function signatureIndex(records: SignatureRecord[]): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>();
  for (const r of records) map.set(`${r.sessionId}\u0000${r.personId}`, r.signaturePng);
  return map;
}

function withSignature(row: Omit<DocumentRow, "signaturePng">, png: Uint8Array | undefined): DocumentRow {
  return png ? { ...row, signaturePng: png } : row;
}

/** A. Peserta Pelatihan — satu bagian per sesi mata pelatihan. */
export function buildPesertaPelatihan(src: TrainingSource, orientation: Orientation): DocumentModel {
  const sigs = signatureIndex(src.participantRecords);
  const roster = sortParticipants(src.participants);
  const sections: DocumentSection[] = [...src.sessions].sort(compareSessions).map((s) => ({
    key: s.id,
    identity: [
      { label: "Nama Kegiatan", value: trainingActivityName("Peserta", src.activityName) },
      { label: "Penyelenggara", value: src.organizer },
      { label: LABEL_HARI_TANGGAL, value: hariTanggalIndonesia(s.date) },
      { label: "Waktu", value: rentangWaktu(s.start, s.end) },
      { label: "Mata Pelatihan", value: s.title ?? "-" },
    ],
    columns: PESERTA_COLUMNS,
    rows: roster.map((p, i) => withSignature({ no: i + 1, cells: personCells(p) }, sigs.get(`${s.id}\u0000${p.id}`))),
  }));
  return { variant: "PESERTA_PELATIHAN", orientation, sections };
}

/**
 * B. Pengajar Pelatihan — satu bagian per hari; satu baris per penugasan,
 * urut jadwal (DEC-045) lalu urutan input lalu nama (default sementara OD-09f).
 */
export function buildPengajarPelatihan(src: TrainingSource, orientation: Orientation): DocumentModel {
  const sigs = signatureIndex(src.teacherRecords);
  const sessionById = new Map(src.sessions.map((s) => [s.id, s]));
  const teacherById = new Map(src.teachers.map((t) => [t.id, t]));
  const collator = new Intl.Collator("id", { sensitivity: "base" });

  const rows = src.assignments
    .map((a) => {
      const session = sessionById.get(a.sessionId);
      const teacher = teacherById.get(a.teacherId);
      if (!session || !teacher) throw new Error(`Penugasan tidak konsisten: ${a.sessionId}/${a.teacherId}`);
      return { a, session, teacher };
    })
    .sort(
      (x, y) =>
        compareSessions(x.session, y.session) ||
        x.a.position - y.a.position ||
        collator.compare(x.teacher.name, y.teacher.name) ||
        x.teacher.id.localeCompare(y.teacher.id),
    );

  const byDate = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byDate.get(r.session.date) ?? [];
    list.push(r);
    byDate.set(r.session.date, list);
  }

  const sections: DocumentSection[] = [...byDate.keys()].sort().map((date) => ({
    key: date,
    identity: [
      { label: "Nama Kegiatan", value: trainingActivityName("Pengajar", src.activityName) },
      { label: "Penyelenggara", value: src.organizer },
      { label: LABEL_HARI_TANGGAL, value: hariTanggalIndonesia(date) },
    ],
    columns: PENGAJAR_COLUMNS,
    rows: (byDate.get(date) ?? []).map((r, i) =>
      withSignature(
        {
          no: i + 1,
          cells: {
            ...personCells(r.teacher),
            mapel: r.session.title ?? "-",
            waktu: rentangWaktu(r.session.start, r.session.end),
          },
        },
        sigs.get(`${r.session.id}\u0000${r.teacher.id}`),
      ),
    ),
  }));
  return { variant: "PENGAJAR_PELATIHAN", orientation, sections };
}

/**
 * C. Nonpelatihan — mode SEKALI: satu bagian; mode HARIAN: satu bagian per tanggal.
 * Peserta tambahan (Lainnya) masuk tabel yang sama, tanpa atribut peran.
 */
export function buildNonpelatihan(src: NonTrainingSource, orientation: Orientation): DocumentModel {
  const sigs = signatureIndex(src.records);
  const sessions = [...src.sessions].sort(compareSessions);
  if (src.mode === "SEKALI" && sessions.length !== 1) throw new Error("Mode SEKALI harus memiliki tepat satu sesi.");

  const sections: DocumentSection[] = sessions.map((s) => {
    const othersSigned = src.others.filter((o) => sigs.has(`${s.id}\u0000${o.id}`));
    const people = sortParticipants([...src.roster, ...othersSigned]);
    return {
      key: s.id,
      identity: [
        { label: "Nama Kegiatan", value: src.activityName.trim() },
        { label: "Penyelenggara", value: src.organizer },
        { label: LABEL_HARI_TANGGAL, value: hariTanggalIndonesia(s.date) },
        { label: "Waktu", value: rentangWaktu(s.start, s.end) },
      ],
      columns: PESERTA_COLUMNS,
      rows: people.map((p, i) => withSignature({ no: i + 1, cells: personCells(p) }, sigs.get(`${s.id}\u0000${p.id}`))),
    };
  });
  return { variant: "NONPELATIHAN", orientation, sections };
}
