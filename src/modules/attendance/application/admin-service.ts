/**
 * Integrasi admin MINIMUM & read-only (M4 §13): jumlah catatan nyata per sesi × daftar hadir dan daftar bukti
 * penerimaan terbatas untuk verifikasi fungsi. Bukan monitoring M5 (tanpa persentase/matriks/polling), bukan
 * koreksi (DEC-057 → M7): tidak ada aksi edit/batal/hapus/unggah tanda tangan. Byte tanda tangan TIDAK dikembalikan.
 */
import { createHash } from "node:crypto";
import { db, type Prisma } from "@/shared/db";
import { PNG_SIGNATURE } from "@/shared/image/png";
import { AppError } from "@/shared/errors";
import { tanggalJamWib } from "@/shared/time";
import type { FormType } from "@/modules/activities";
import { verifyIntegrity as verifyHash, type IntegrityFields, type KitEvidence } from "./integrity";

export type SessionCount = { sessionId: string; formType: FormType; total: number; viaOther: number };

export async function attendanceCounts(activityId: string): Promise<{ counts: SessionCount[]; total: number }> {
  const rows = await db().attendanceRecord.groupBy({ by: ["sessionId", "formType", "viaOther"], where: { activityId, status: "ACTIVE" }, _count: { _all: true } });
  const map = new Map<string, SessionCount>();
  for (const r of rows) {
    const k = `${r.sessionId}:${r.formType}`;
    const cur = map.get(k) ?? { sessionId: r.sessionId, formType: r.formType, total: 0, viaOther: 0 };
    cur.total += r._count._all;
    if (r.viaOther) cur.viaOther += r._count._all;
    map.set(k, cur);
  }
  const counts = [...map.values()];
  return { counts, total: counts.reduce((n, c) => n + c.total, 0) };
}

export type OverviewRow = {
  id: string;
  date: string;
  endDate: string;
  start: string;
  end: string;
  title: string | null;
  status: "ACTIVE" | "CANCELLED";
  counts: Partial<Record<FormType, number>>;
  viaOther: number;
};

/** Ringkasan jumlah catatan nyata per sesi (tanpa persentase/penyebut — monitoring lengkap = M5). */
export async function attendanceOverview(activityId: string): Promise<{ sessions: OverviewRow[]; total: number }> {
  const a = await db().activity.findFirst({ where: { id: activityId, deletedAt: null }, select: { id: true } });
  if (!a) throw new AppError("NOT_FOUND", { message: "Kegiatan tidak ditemukan." });
  const [sessions, { counts, total }] = await Promise.all([
    db().session.findMany({ where: { activityId, auxFormId: null }, orderBy: [{ startsAt: "asc" }, { endsAt: "asc" }, { title: "asc" }, { id: "asc" }], select: { id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, title: true, status: true } }),
    attendanceCounts(activityId),
  ]);
  return {
    total,
    sessions: sessions.map((s) => {
      const mine = counts.filter((c) => c.sessionId === s.id);
      return {
        id: s.id,
        date: s.localDate.toISOString().slice(0, 10),
        endDate: s.endLocalDate.toISOString().slice(0, 10),
        start: s.startTime,
        end: s.endTime,
        title: s.title,
        status: s.status,
        counts: Object.fromEntries(mine.map((c) => [c.formType, c.total])),
        viaOther: mine.reduce((n, c) => n + c.viaOther, 0),
      };
    }),
  };
}

export type ReceiptRow = {
  id: string;
  name: string;
  unitName: string;
  recordedAtLabel: string;
  viaOther: boolean;
  addedAfterPublish: boolean;
  masterMatch: boolean;
  possibleDuplicate: boolean;
  gateManual: boolean;
  reopenedPast: boolean;
};

export const RECEIPT_PAGE_SIZE = 50;

export async function listReceipts(activityId: string, sessionId: string, formType: FormType, page = 1): Promise<{ items: ReceiptRow[]; total: number; page: number; pageSize: number }> {
  const s = await db().session.findFirst({ where: { id: sessionId, activityId, activity: { deletedAt: null } }, select: { id: true } });
  if (!s) throw new AppError("NOT_FOUND", { message: "Sesi tidak ditemukan pada kegiatan ini." });
  const where = { activityId, sessionId, formType, status: "ACTIVE" as const };
  const [total, rows] = await Promise.all([
    db().attendanceRecord.count({ where }),
    db().attendanceRecord.findMany({
      where,
      orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
      skip: (Math.max(1, page) - 1) * RECEIPT_PAGE_SIZE,
      take: RECEIPT_PAGE_SIZE,
      select: {
        id: true, snapName: true, snapUnitName: true, recordedAt: true, viaOther: true, gateManual: true, reopenedPast: true,
        rosterEntry: { select: { addedAfterPublish: true, otherMasterMatch: true, otherPossibleDup: true } },
      },
    }),
  ]);
  return {
    total,
    page,
    pageSize: RECEIPT_PAGE_SIZE,
    items: rows.map((r) => ({
      id: r.id,
      name: r.snapName,
      unitName: r.snapUnitName,
      recordedAtLabel: tanggalJamWib(r.recordedAt),
      viaOther: r.viaOther,
      addedAfterPublish: r.rosterEntry.addedAfterPublish && !r.viaOther,
      masterMatch: r.rosterEntry.otherMasterMatch,
      possibleDuplicate: r.rosterEntry.otherPossibleDup,
      gateManual: r.gateManual,
      reopenedPast: r.reopenedPast,
    })),
  };
}

/** Hitung ulang hash integritas setiap catatan kegiatan dan bandingkan dengan yang tersimpan (AC-27). */
type RecordForHash = {
  id: string; activityId: string; formId: string; formType: string; sessionId: string; rosterEntryId: string; assignmentId: string | null; recordedAt: Date;
  snapName: string; snapNip: string | null; snapPositionTitle: string; snapUnitName: string; sessionDate: Date; sessionEndDate: Date; sessionStart: string; sessionEnd: string;
  sessionTitle: string | null; viaOther: boolean; integritySha256: string; integrityVersion: number; kitVersionId: string | null;
  kitItems: Array<{ itemId: string; label: string; position: number; checked: boolean }>;
};
function hashFields(r: RecordForHash, signatureSha256: string): IntegrityFields {
  return {
    id: r.id, activityId: r.activityId, formId: r.formId, formType: r.formType, sessionId: r.sessionId, rosterEntryId: r.rosterEntryId, assignmentId: r.assignmentId,
    recordedAt: r.recordedAt, snapName: r.snapName, snapNip: r.snapNip, snapPositionTitle: r.snapPositionTitle, snapUnitName: r.snapUnitName,
    sessionDate: r.sessionDate.toISOString().slice(0, 10), sessionEndDate: r.sessionEndDate.toISOString().slice(0, 10), sessionStart: r.sessionStart, sessionEnd: r.sessionEnd,
    sessionTitle: r.sessionTitle, viaOther: r.viaOther, signatureSha256,
  };
}
/** Verifikasi hash catatan sesuai versi (v1 M4 / v2 + checklist M6.1). */
export function recordIntact(r: RecordForHash, signatureSha256: string): boolean {
  const kit: KitEvidence | null = r.kitVersionId ? { versionId: r.kitVersionId, items: r.kitItems } : null;
  if (r.integrityVersion === 2 && (!kit || kit.items.length === 0)) return false;
  return verifyHash(r.integrityVersion, hashFields(r, signatureSha256), kit, r.integritySha256);
}
const KIT_SELECT = { kitItems: { select: { itemId: true, label: true, position: true, checked: true } } } as const;

export async function verifyIntegrity(activityId: string): Promise<{ checked: number; mismatched: string[] }> {
  const rows = await db().attendanceRecord.findMany({ where: { activityId }, include: { signature: { select: { sha256: true, png: true } }, ...KIT_SELECT } });
  const mismatched: string[] = [];
  for (const r of rows) {
    const pngSha = createHash("sha256").update(r.signature.png).digest("hex");
    if (!recordIntact(r, r.signature.sha256) || pngSha !== r.signature.sha256) mismatched.push(r.id);
  }
  return { checked: rows.length, mismatched };
}

/** Galat integritas tanda tangan/catatan untuk dokumen (tanpa PII: hanya jumlah). */
export class SignatureIntegrityError extends Error {
  readonly missing: number;
  readonly mismatched: number;
  constructor(missing: number, mismatched: number) {
    super(`Integritas tanda tangan gagal: hilang ${missing}, tidak cocok ${mismatched}`);
    this.name = "SignatureIntegrityError";
    this.missing = missing;
    this.mismatched = mismatched;
  }
}

type RecordReader = Pick<Prisma.TransactionClient, "attendanceRecord">;
const SIGNATURE_BATCH = 500;
const SIGNATURE_VERIFY_SLICE = 250;

/**
 * KONTRAK INTERNAL M6: tanda tangan untuk render PDF server-side (tidak diekspos lewat route).
 * - Hanya catatan AKTIF milik kegiatan yang diminta (lingkup kegiatan diverifikasi pada setiap batch).
 * - Dibaca dalam transaksi pemanggil (`tx`) agar satu snapshot dengan data dokumen; batch 500 (tanpa N+1).
 * - Integritas diverifikasi: SHA-256 byte PNG = `attendance_signature.sha256`, hash integritas catatan (kontrak M4)
 *   cocok, dan magic PNG valid. Catatan yang hilang/rusak → `SignatureIntegrityError` (tidak pernah jadi sel kosong).
 * Byte tidak pernah dikirim ke klien/daftar monitoring dan tidak dicatat di log.
 */
/**
 * M8 (U3, RSK-76): byte PNG dipakai sebagai VIEW (tanpa salinan kedua) bila aman — yaitu bila buffer induknya tidak
 * jauh lebih besar dari PNG itu sendiri (mencegah retensi slab/hasil kueri besar). Selain itu disalin seperti
 * sebelumnya. Byte tidak pernah dimutasi; SHA-256 PNG & integrityHash tetap diverifikasi atas byte yang sama.
 */
export function pngView(bytes: Uint8Array): Buffer {
  const parent = bytes.buffer.byteLength;
  if (parent <= Math.max(bytes.byteLength * 2, 16 * 1024)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Buffer.from(bytes);
}

export async function signaturesForDocument(activityId: string, recordIds: string[], tx?: RecordReader): Promise<Map<string, Buffer>> {
  const client: RecordReader = tx ?? db();
  const ids = [...new Set(recordIds)];
  const out = new Map<string, Buffer>();
  let mismatched = 0;
  for (let i = 0; i < ids.length; i += SIGNATURE_BATCH) {
    const chunk = ids.slice(i, i + SIGNATURE_BATCH);
    const rows = await client.attendanceRecord.findMany({ where: { activityId, id: { in: chunk }, status: "ACTIVE" }, include: { signature: { select: { sha256: true, png: true } }, ...KIT_SELECT } });
    let k = 0;
    for (const r of rows) {
      // M8 Closeout (U1, profil): jeda ke event loop setiap SIGNATURE_VERIFY_SLICE baris (SHA PNG + hash integritas).
      if (++k % SIGNATURE_VERIFY_SLICE === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const png = pngView(r.signature.png);
      const pngSha = createHash("sha256").update(png).digest("hex");
      if (pngSha !== r.signature.sha256 || !recordIntact(r, r.signature.sha256) || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
        mismatched++;
        continue;
      }
      out.set(r.id, png);
    }
  }
  const missing = ids.length - out.size - mismatched;
  if (missing > 0 || mismatched > 0) throw new SignatureIntegrityError(missing, mismatched);
  return out;
}

export type VerifiedSignatureRef = { signatureId: string; signatureSha256: string; integritySha256: string };

/**
 * M9.4 — Verifikasi integritas seluruh tanda tangan catatan AKTIF untuk finalisasi berbasis snapshot.
 * Memproses per batch (tanpa menahan seluruh buffer PNG di memori) sehingga aman hingga 3.174 × 30 catatan.
 */
export async function verifyRecordSignaturesForSnapshot(
  activityId: string,
  recordIds: string[],
  tx?: RecordReader,
): Promise<Map<string, VerifiedSignatureRef>> {
  const client: RecordReader = tx ?? db();
  const ids = [...new Set(recordIds)];
  const out = new Map<string, VerifiedSignatureRef>();
  let mismatched = 0;
  for (let i = 0; i < ids.length; i += SIGNATURE_BATCH) {
    const chunk = ids.slice(i, i + SIGNATURE_BATCH);
    const rows = await client.attendanceRecord.findMany({
      where: { activityId, id: { in: chunk }, status: "ACTIVE" },
      include: { signature: { select: { id: true, sha256: true, png: true } }, ...KIT_SELECT },
    });
    let k = 0;
    for (const r of rows) {
      if (++k % SIGNATURE_VERIFY_SLICE === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const png = pngView(r.signature.png);
      const pngSha = createHash("sha256").update(png).digest("hex");
      if (pngSha !== r.signature.sha256 || !recordIntact(r, r.signature.sha256) || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
        mismatched++;
        continue;
      }
      out.set(r.id, { signatureId: r.signature.id, signatureSha256: r.signature.sha256, integritySha256: r.integritySha256 });
    }
  }
  const missing = ids.length - out.size - mismatched;
  if (missing > 0 || mismatched > 0) throw new SignatureIntegrityError(missing, mismatched);
  return out;
}

/**
 * M9.4 — Memuat byte PNG tanda tangan untuk cetak ulang ARSIP SNAPSHOT final.
 * Berbeda dari `signaturesForDocument`: tidak menyaring `status = 'ACTIVE'` karena catatan yang aktif pada
 * versi arsip v1 bisa saja dibatalkan (VOIDED) setelah kegiatan dibuka kembali; bukti asli di `attendance_record`
 * dan `attendance_signature` bersifat append-only/immutable sehingga versi arsip lama tetap utuh.
 * Pemanggil WAJIB memastikan `recordIds` berasal dari snapshot arsip yang manifest-nya telah terverifikasi.
 */
export async function signaturesForArchiveSnapshot(
  activityId: string,
  recordIds: string[],
  tx?: RecordReader,
): Promise<Map<string, { png: Buffer; signatureId: string; signatureSha256: string; integritySha256: string }>> {
  const client: RecordReader = tx ?? db();
  const ids = [...new Set(recordIds)];
  const out = new Map<string, { png: Buffer; signatureId: string; signatureSha256: string; integritySha256: string }>();
  let mismatched = 0;
  for (let i = 0; i < ids.length; i += SIGNATURE_BATCH) {
    const chunk = ids.slice(i, i + SIGNATURE_BATCH);
    const rows = await client.attendanceRecord.findMany({
      where: { activityId, id: { in: chunk } },
      include: { signature: { select: { id: true, sha256: true, png: true } }, ...KIT_SELECT },
    });
    let k = 0;
    for (const r of rows) {
      if (++k % SIGNATURE_VERIFY_SLICE === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const png = pngView(r.signature.png);
      const pngSha = createHash("sha256").update(png).digest("hex");
      if (pngSha !== r.signature.sha256 || !recordIntact(r, r.signature.sha256) || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
        mismatched++;
        continue;
      }
      out.set(r.id, { png, signatureId: r.signature.id, signatureSha256: r.signature.sha256, integritySha256: r.integritySha256 });
    }
  }
  const missing = ids.length - out.size - mismatched;
  if (missing > 0 || mismatched > 0) throw new SignatureIntegrityError(missing, mismatched);
  return out;
}
