import { hariTanggalIndonesia, parseLocalDate, rentangWaktu, tanggalIndonesia } from "@/shared/time";
import { narasumberActivityName, trainingActivityName } from "./activity-name";
import { LABEL_HARI_TANGGAL, PENGAJAR_COLUMNS, PESERTA_COLUMNS } from "./build-model";
import type { ColumnDef, DocumentModel, DocumentRow, DocumentSection, Orientation } from "./model";
import { KIT_PDF_COLUMNS } from "@/modules/activities/client";

/**
 * Pembangun dokumen OPERASIONAL M6 (fungsi murni). Sumber = snapshot DB satu transaksi (lihat
 * application/document-service.ts). Aturan (Master Prompt M6 §2–7, docs/milestones/M6/02):
 * - Baris bertanda tangan memakai snapshot identitas CATATAN; baris kosong memakai snapshot ROSTER.
 * - Urutan peserta = urutan DB `sort_key COLLATE "C", id` (kunci administratif snapshot roster; satu mesin urut).
 * - Lainnya hanya nonpelatihan, hanya pada sesi dengan catatan aktif, setelah roster, urut `name_sort_key`, id.
 * - Pengajar: satu baris per penugasan aktif; urut jadwal → posisi penugasan → nama → id. Tanpa dedup.
 * - Sesi dibatalkan dikecualikan; sesi belum dibuka tetap dicetak (TTD kosong).
 * - Anomali (catatan aktif tanpa baris yang sah, konflik snapshot sesi) MEMBLOKIR render — tidak disembunyikan.
 */
export type DocumentKind = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER" | "SEMINAR_KIT" | "CHECKIN";
const AUX_KINDS: readonly DocumentKind[] = ["SEMINAR_KIT", "CHECKIN"];

export type DocIdentity = { name: string; nip: string | null; position: string; unit: string };

export type DocSession = {
  id: string;
  /** "YYYY-MM-DD" lokal WIB. */
  date: string;
  endDate: string;
  start: string;
  end: string;
  title: string | null;
  status: "ACTIVE" | "CANCELLED";
};

export type DocEntry = {
  id: string;
  origin: "MASTER" | "MANUAL" | "LAINNYA";
  status: "ACTIVE" | "REMOVED";
  identity: DocIdentity;
  /** Peringkat urutan administratif dari DB (sort_key COLLATE "C", id). */
  adminOrder: number;
  /** Peringkat urutan nama dari DB (name_sort_key COLLATE "C", id). */
  nameOrder: number;
};

export type DocAssignment = { id: string; sessionId: string; entryId: string; position: number; status: "ACTIVE" | "REMOVED" };

export type DocRecord = {
  id: string;
  sessionId: string;
  entryId: string;
  assignmentId: string | null;
  identity: DocIdentity;
  session: { date: string; endDate: string; start: string; end: string; title: string | null };
  /** Referensi sumber daya PNG tanda tangan (diisi layanan setelah verifikasi integritas). */
  signatureRef: string;
  /** M6.1: snapshot checklist yang ditandatangani (Seminar Kit). */
  kit?: Array<{ itemId: string; label: string; position: number; checked: boolean }>;
};

export type DocumentSnapshot = {
  activity: { id: string; name: string; kind: "PELATIHAN" | "NONPELATIHAN"; categoryCode?: string | null; activityForm?: string | null; organizer: string | null; mode: "SEKALI" | "HARIAN" | null };
  kind: DocumentKind;
  sessions: DocSession[];
  entries: DocEntry[];
  assignments: DocAssignment[];
  /** Catatan AKTIF form ini. */
  records: DocRecord[];
  /** M6.1: konteks form pendukung (lokasi check-in, daftar barang versi berlaku untuk baris belum mengisi). */
  aux?: { location: string | null; currentKit: Array<{ label: string }> };
};

export type SessionTally = { sessionId: string; R: number; H: number; A: number; rows: number; signatures: number };

export type DocumentBuild = { model: DocumentModel; tally: SessionTally[]; rows: number; signatures: number };

export type AnomalyCode =
  | "NO_SESSIONS"
  | "NO_ASSIGNMENTS"
  | "RECORD_ON_CANCELLED_SESSION"
  | "RECORD_UNKNOWN_SESSION"
  | "RECORD_SESSION_CONFLICT"
  | "RECORD_ENTRY_NOT_PRINTABLE"
  | "RECORD_ASSIGNMENT_MISMATCH"
  | "DUPLICATE_ACTIVE_RECORD"
  | "SEKALI_SESSION_COUNT"
  | "KIND_MISMATCH";

/** Galat dokumen tanpa PII: hanya kode + jumlah. */
export class DocumentBuildError extends Error {
  readonly anomalies: Array<{ code: AnomalyCode; count: number }>;
  constructor(anomalies: Array<{ code: AnomalyCode; count: number }>) {
    super(`Dokumen tidak dapat dibentuk: ${anomalies.map((a) => `${a.code}×${a.count}`).join(", ")}`);
    this.name = "DocumentBuildError";
    this.anomalies = anomalies;
  }
}

const NIP_EMPTY = "-";

function cells(p: DocIdentity) {
  return { nama: p.name, nip: p.nip ?? NIP_EMPTY, jabatan: p.position || "-", unit: p.unit || "-" };
}

export function compareDocSessions(a: DocSession, b: DocSession): number {
  return a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || (a.title ?? "").localeCompare(b.title ?? "", "id") || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Label `Hari & Tanggal` (DEC-149, revisi PO M6 Closeout), satu baris:
 * - satu hari: "Kamis, 3 Desember 2026" (dengan nama hari);
 * - bulan sama: "14 – 16 Desember 2026"; bulan berbeda: "28 November – 2 Desember 2026";
 * - tahun berbeda: "30 Desember 2026 – 2 Januari 2027". Rentang tanpa nama hari dan tanpa "s.d.".
 */
export function hariTanggalRentang(date: string, endDate: string): string {
  if (date === endDate) return hariTanggalIndonesia(date);
  const a = parseLocalDate(date);
  const b = parseLocalDate(endDate);
  const full = tanggalIndonesia(endDate);
  if (a.y === b.y && a.m === b.m) return `${a.d} – ${full}`;
  if (a.y === b.y) return `${tanggalIndonesia(date).replace(/ \d{4}$/, "")} – ${full}`;
  return `${tanggalIndonesia(date)} – ${full}`;
}

/** "Penerimaan Seminar Kit Pelatihan [nama]" — kata "Pelatihan" tidak ganda bila nama sudah diawali "Pelatihan". */
export function auxActivityName(kind: "SEMINAR_KIT" | "CHECKIN", name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  const prefix = kind === "SEMINAR_KIT" ? "Penerimaan Seminar Kit" : "Check-in Bungalow/Wisma";
  return /^pelatihan\s/i.test(n) ? `${prefix} ${n}` : `${prefix} Pelatihan ${n}`;
}

const BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
/** Waktu jendela: satu hari "07:00 - 10:00"; lintas hari tanpa ambiguitas "14:00 (6 Des) - 10:00 (7 Des)". */
export function windowTime(s: { date: string; endDate: string; start: string; end: string }): string {
  if (s.date === s.endDate) return rentangWaktu(s.start, s.end);
  const d = (iso: string) => `${Number(iso.slice(8, 10))} ${BLN[Number(iso.slice(5, 7)) - 1]}`;
  return `${s.start} (${d(s.date)}) - ${s.end} (${d(s.endDate)})`;
}

/**
 * M6.1 Closeout: kolom Seminar Kit PER ORIENTASI (sumber tunggal `KIT_PDF_COLUMNS`, juga dipakai validasi tinggi
 * baris). Kolom checklist diperlebar agar 15 barang × 80 karakter muat utuh pada baris pertama halaman 1;
 * NIP tetap cukup untuk 18 digit satu baris.
 */
export function kitColumns(orientation: Orientation): ColumnDef[] {
  const w = KIT_PDF_COLUMNS[orientation];
  return [
    { key: "no", header: "No.", widthPct: w.no, align: "center" },
    { key: "nama", header: "Nama", widthPct: w.nama, align: "left" },
    { key: "nip", header: "NIP", widthPct: w.nip, align: "center", nowrap: true, nowrapMaxChars: 18 },
    { key: "jabatan", header: "Jabatan", widthPct: w.jabatan, align: "left" },
    { key: "unit", header: "Unit Kerja / Instansi", widthPct: w.unit, align: "left" },
    { key: "kit", header: "Seminar Kit yang diterima", widthPct: w.kit, align: "left" },
    { key: "ttd", header: "Tanda Tangan", widthPct: w.ttd, align: "center" },
  ];
}

function row(no: number, identity: DocIdentity, extra: Partial<Record<"mapel" | "waktu", string>>, rec: DocRecord | undefined): DocumentRow {
  const base: DocumentRow = { no, cells: { ...cells(identity), ...extra } };
  return rec ? { ...base, signatureRef: rec.signatureRef } : base;
}

/** Validasi silang & indeks catatan. Mengumpulkan semua anomali lalu melempar sekali. M8 (U2a): `yield` tiap 2.000 catatan. */
function* indexRecordsSteps(snap: DocumentSnapshot): Generator<void, IndexResult, void> {
  const anomalies = new Map<AnomalyCode, number>();
  const bump = (c: AnomalyCode) => anomalies.set(c, (anomalies.get(c) ?? 0) + 1);
  const sessionById = new Map(snap.sessions.map((s) => [s.id, s]));
  const entryById = new Map(snap.entries.map((e) => [e.id, e]));
  const asgById = new Map(snap.assignments.map((a) => [a.id, a]));
  const bySessionEntry = new Map<string, DocRecord>();
  const byAssignment = new Map<string, DocRecord>();
  let n = 0;
  for (const r of snap.records) {
    if (++n % INDEX_YIELD_EVERY === 0) yield;
    const s = sessionById.get(r.sessionId);
    if (!s) {
      bump("RECORD_UNKNOWN_SESSION");
      continue;
    }
    if (s.status === "CANCELLED") {
      bump("RECORD_ON_CANCELLED_SESSION");
      continue;
    }
    // Snapshot sesi pada catatan vs sesi resmi: tanggal/jam berbeda = konflik material (M4 menolak pemindahan
    // sesi bercatatan). Judul (mapel) boleh berbeda — perbaikan judul beralasan diizinkan M3/M4; dokumen memakai
    // judul resmi saat ini sebagai identitas bagian.
    // M6.1: jendela form pendukung boleh dijadwal ulang (identitas jendela tetap) — dokumen memakai jendela resmi.
    if (!AUX_KINDS.includes(snap.kind) && (r.session.date !== s.date || r.session.endDate !== s.endDate || r.session.start !== s.start || r.session.end !== s.end)) {
      bump("RECORD_SESSION_CONFLICT");
      continue;
    }
    const e = entryById.get(r.entryId);
    if (!e || e.status !== "ACTIVE") {
      bump("RECORD_ENTRY_NOT_PRINTABLE");
      continue;
    }
    if (snap.kind === "PENGAJAR") {
      const a = r.assignmentId ? asgById.get(r.assignmentId) : undefined;
      if (!a || a.status !== "ACTIVE" || a.sessionId !== r.sessionId || a.entryId !== r.entryId) {
        bump("RECORD_ASSIGNMENT_MISMATCH");
        continue;
      }
      if (byAssignment.has(a.id)) {
        bump("DUPLICATE_ACTIVE_RECORD");
        continue;
      }
      byAssignment.set(a.id, r);
    } else {
      if ((snap.kind === "PESERTA" || snap.kind === "NARASUMBER" || AUX_KINDS.includes(snap.kind)) && e.origin === "LAINNYA") {
        bump("RECORD_ENTRY_NOT_PRINTABLE");
        continue;
      }
      const k = `${r.sessionId}\u0000${r.entryId}`;
      if (bySessionEntry.has(k)) {
        bump("DUPLICATE_ACTIVE_RECORD");
        continue;
      }
      bySessionEntry.set(k, r);
    }
  }
  return { anomalies, bySessionEntry, byAssignment, entryById, sessionById };
}
type IndexResult = { anomalies: Map<AnomalyCode, number>; bySessionEntry: Map<string, DocRecord>; byAssignment: Map<string, DocRecord>; entryById: Map<string, DocEntry>; sessionById: Map<string, DocSession> };
const INDEX_YIELD_EVERY = 2_000;

function fail(anomalies: Map<AnomalyCode, number>): never {
  throw new DocumentBuildError([...anomalies.entries()].map(([code, count]) => ({ code, count })));
}

/** Bentuk DocumentModel secara sinkron (API lama; dipakai uji & skrip). Identik dengan versi bertahap. */
export function buildOperationalDocument(snap: DocumentSnapshot, orientation: Orientation): DocumentBuild {
  const g = operationalDocumentSteps(snap, orientation);
  for (let r = g.next(); ; r = g.next()) if (r.done) return r.value;
}

/**
 * M8 (U2a, RSK-71): logika TUNGGAL pembentukan dokumen sebagai generator. `yield` = titik jeda aman (per 2.000 catatan
 * saat pengindeksan dan per bagian/sesi/hari) — tidak mengubah urutan, isi, atau semantik bagian. Pemanggil
 * aplikasi memberi jeda event loop nyata di setiap titik; domain tetap murni (tanpa timer).
 */
export function* operationalDocumentSteps(snap: DocumentSnapshot, orientation: Orientation): Generator<void, DocumentBuild, void> {
  const expectedKind = snap.activity.kind === "PELATIHAN" ? ["PESERTA", "PENGAJAR", "SEMINAR_KIT", "CHECKIN"] : ["UMUM", "NARASUMBER"];
  if (!expectedKind.includes(snap.kind)) throw new DocumentBuildError([{ code: "KIND_MISMATCH", count: 1 }]);
  const idx = yield* indexRecordsSteps(snap);
  yield;
  if (idx.anomalies.size) fail(idx.anomalies);

  const sessions = snap.sessions.filter((s) => s.status === "ACTIVE").sort(compareDocSessions);
  if (!sessions.length) throw new DocumentBuildError([{ code: "NO_SESSIONS", count: 1 }]);
  const organizer = snap.activity.organizer?.trim() || "-";
  const tally: SessionTally[] = [];
  const sections: DocumentSection[] = [];
  const registered = snap.entries.filter((e) => e.status === "ACTIVE" && e.origin !== "LAINNYA").sort((a, b) => a.adminOrder - b.adminOrder);

  if (snap.kind === "PESERTA") {
    const name = trainingActivityName("Peserta", snap.activity.name);
    for (const s of sessions) {
      let H = 0;
      const rows = registered.map((e, i) => {
        const rec = idx.bySessionEntry.get(`${s.id}\u0000${e.id}`);
        if (rec) H++;
        return row(i + 1, rec ? rec.identity : e.identity, {}, rec);
      });
      tally.push({ sessionId: s.id, R: registered.length, H, A: 0, rows: rows.length, signatures: H });
      sections.push({
        key: s.id,
        identity: [
          { label: "Nama Kegiatan", value: name },
          { label: "Penyelenggara", value: organizer },
          { label: LABEL_HARI_TANGGAL, value: hariTanggalIndonesia(s.date) },
          { label: "Waktu", value: rentangWaktu(s.start, s.end) },
          { label: "Mata Pelatihan", value: s.title?.trim() || "-" },
        ],
        columns: PESERTA_COLUMNS,
        rows,
      });
      yield;
    }
  } else if (snap.kind === "PENGAJAR") {
    const name = trainingActivityName("Pengajar", snap.activity.name);
    const sessionOrder = new Map(sessions.map((s, i) => [s.id, i]));
    const items = snap.assignments
      .filter((a) => a.status === "ACTIVE" && sessionOrder.has(a.sessionId) && idx.entryById.get(a.entryId)?.status === "ACTIVE")
      .map((a) => ({ a, s: idx.sessionById.get(a.sessionId)!, e: idx.entryById.get(a.entryId)! }))
      .sort((x, y) => sessionOrder.get(x.s.id)! - sessionOrder.get(y.s.id)! || x.a.position - y.a.position || x.e.nameOrder - y.e.nameOrder || (x.a.id < y.a.id ? -1 : 1));
    if (!items.length) throw new DocumentBuildError([{ code: "NO_ASSIGNMENTS", count: 1 }]);
    for (const s of sessions) {
      const mine = items.filter((x) => x.s.id === s.id);
      const H = mine.filter((x) => idx.byAssignment.has(x.a.id)).length;
      tally.push({ sessionId: s.id, R: mine.length, H, A: 0, rows: mine.length, signatures: H });
    }
    const byDate = new Map<string, typeof items>();
    for (const it of items) byDate.set(it.s.date, [...(byDate.get(it.s.date) ?? []), it]);
    for (const date of [...byDate.keys()].sort()) {
      sections.push({
        key: date,
        identity: [
          { label: "Nama Kegiatan", value: name },
          { label: "Penyelenggara", value: organizer },
          { label: LABEL_HARI_TANGGAL, value: hariTanggalIndonesia(date) },
        ],
        columns: PENGAJAR_COLUMNS,
        rows: byDate.get(date)!.map((it, i) => {
          const rec = idx.byAssignment.get(it.a.id);
          return row(i + 1, rec ? rec.identity : it.e.identity, { mapel: it.s.title?.trim() || "-", waktu: rentangWaktu(it.s.start, it.s.end) }, rec);
        }),
      });
      yield;
    }
  } else if (AUX_KINDS.includes(snap.kind)) {
    // M6.1: satu bagian untuk SATU jendela logis form pendukung.
    const s = sessions[0]!;
    const isKit = snap.kind === "SEMINAR_KIT";
    const current = (snap.aux?.currentKit ?? []).map((i) => ({ label: i.label, checked: false }));
    let H = 0;
    const rows = registered.map((e, i) => {
      const rec = idx.bySessionEntry.get(`${s.id}\u0000${e.id}`);
      if (rec) H++;
      const base = row(i + 1, rec ? rec.identity : e.identity, {}, rec);
      if (!isKit) return base;
      // Bertanda tangan: hanya barang dalam versi yang ditandatangani (barang baru tidak ditambahkan).
      // Belum mengisi: daftar berlaku, semua kosong (bukan bukti penolakan).
      const kit = rec?.kit ? [...rec.kit].sort((x, y) => x.position - y.position).map((k) => ({ label: k.label, checked: k.checked })) : current;
      return { ...base, kit };
    });
    tally.push({ sessionId: s.id, R: registered.length, H, A: 0, rows: rows.length, signatures: H });
    const identity = [
      { label: "Nama Kegiatan", value: auxActivityName(snap.kind as "SEMINAR_KIT" | "CHECKIN", snap.activity.name) },
      { label: "Penyelenggara", value: organizer },
      { label: LABEL_HARI_TANGGAL, value: hariTanggalRentang(s.date, s.endDate) },
      { label: "Waktu", value: windowTime(s) },
    ];
    if (!isKit) identity.push({ label: "Lokasi", value: snap.aux?.location?.trim() || "-" });
    sections.push({
      key: s.id,
      title: isKit ? "DAFTAR PENERIMAAN SEMINAR KIT" : "DAFTAR CHECK-IN",
      ...(isKit ? { note: "Centang: diterima; kotak kosong: belum dikonfirmasi diterima. Baris tanpa tanda tangan belum menjadi bukti penerimaan." } : {}),
      identity,
      columns: isKit ? kitColumns(orientation) : PESERTA_COLUMNS,
      rows,
    });
  } else {
    if (snap.activity.mode === "SEKALI" && sessions.length !== 1) throw new DocumentBuildError([{ code: "SEKALI_SESSION_COUNT", count: sessions.length }]);
    const isNarasumber = snap.kind === "NARASUMBER";
    const others = isNarasumber ? [] : snap.entries.filter((e) => e.status === "ACTIVE" && e.origin === "LAINNYA").sort((a, b) => a.nameOrder - b.nameOrder);
    const activityName = isNarasumber ? narasumberActivityName(snap.activity.name, snap.activity.categoryCode, snap.activity.activityForm) : snap.activity.name.trim().replace(/\s+/g, " ");
    for (const s of sessions) {
      let H = 0;
      const rows = registered.map((e, i) => {
        const rec = idx.bySessionEntry.get(`${s.id}\u0000${e.id}`);
        if (rec) H++;
        return row(i + 1, rec ? rec.identity : e.identity, {}, rec);
      });
      let A = 0;
      for (const o of others) {
        const rec = idx.bySessionEntry.get(`${s.id}\u0000${o.id}`);
        if (!rec) continue;
        A++;
        rows.push(row(rows.length + 1, rec.identity, {}, rec));
      }
      tally.push({ sessionId: s.id, R: registered.length, H, A, rows: rows.length, signatures: H + A });
      sections.push({
        key: s.id,
        identity: [
          { label: "Nama Kegiatan", value: activityName },
          { label: "Penyelenggara", value: organizer },
          { label: LABEL_HARI_TANGGAL, value: hariTanggalRentang(s.date, s.endDate) },
          { label: "Waktu", value: rentangWaktu(s.start, s.end) },
        ],
        columns: PESERTA_COLUMNS,
        rows,
      });
      yield;
    }
  }
  const variant = snap.kind === "PESERTA" ? "PESERTA_PELATIHAN" : snap.kind === "PENGAJAR" ? "PENGAJAR_PELATIHAN" : snap.kind === "UMUM" ? "NONPELATIHAN" : snap.kind === "NARASUMBER" ? "NARASUMBER_FGD" : snap.kind;
  return {
    model: { variant, orientation, sections },
    tally,
    rows: sections.reduce((n, s) => n + s.rows.length, 0),
    signatures: sections.reduce((n, s) => n + s.rows.filter((r) => r.signatureRef).length, 0),
  };
}

/**
 * Ringkasan dokumen untuk UI (tanpa PII): jumlah bagian dari data nyata.
 * Pelatihan: peserta = sesi aktif; pengajar = hari dengan penugasan aktif. Nonpelatihan: sesi aktif.
 */
export function sectionCount(kind: DocumentKind, sessions: Array<Pick<DocSession, "id" | "date" | "status">>, assignedSessionIds: ReadonlySet<string>): number {
  const active = sessions.filter((s) => s.status === "ACTIVE");
  if (kind === "PENGAJAR") return new Set(active.filter((s) => assignedSessionIds.has(s.id)).map((s) => s.date)).size;
  return active.length;
}
