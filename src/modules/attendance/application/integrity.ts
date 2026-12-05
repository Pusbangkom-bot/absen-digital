import { sha256Hex } from "@/shared/security/crypto";

/** Sidik jari payload: form + sesi + identitas + hash tanda tangan masukan. Kunci sama + sidik beda = ditolak. */
export function payloadFingerprint(formId: string, sessionId: string, identity: string, signatureInputSha: string): string {
  return sha256Hex(JSON.stringify(["v1", formId, sessionId, identity, signatureInputSha]));
}

export type IntegrityFields = {
  id: string; activityId: string; formId: string; formType: string; sessionId: string; rosterEntryId: string; assignmentId: string | null;
  recordedAt: Date; snapName: string; snapNip: string | null; snapPositionTitle: string; snapUnitName: string;
  sessionDate: string; sessionEndDate: string; sessionStart: string; sessionEnd: string; sessionTitle: string | null; viaOther: boolean; signatureSha256: string;
};

function v1Parts(f: IntegrityFields) {
  return [f.id, f.activityId, f.formId, f.formType, f.sessionId, f.rosterEntryId, f.assignmentId, f.recordedAt.toISOString(), f.snapName, f.snapNip, f.snapPositionTitle, f.snapUnitName, f.sessionDate, f.sessionEndDate, f.sessionStart, f.sessionEnd, f.sessionTitle, f.viaOther, f.signatureSha256];
}

/** Hash integritas catatan v1 (M4, kanonik — TIDAK BERUBAH). Dipakai uji "catatan lama tidak berubah" (AC-27). */
export function integrityHash(f: IntegrityFields): string {
  return sha256Hex(JSON.stringify(["v1", ...v1Parts(f)]));
}

/** M6.1: seluruh barang yang DITAMPILKAN saat menandatangani + status centang (bukti Seminar Kit). */
export type KitEvidence = { versionId: string; items: Array<{ itemId: string; label: string; position: number; checked: boolean }> };

/** Hash integritas v2 = semua bidang v1 + snapshot checklist (urut posisi, serialisasi kanonik). Status tidak di-hash. */
export function integrityHashV2(f: IntegrityFields, kit: KitEvidence): string {
  const items = [...kit.items].sort((a, b) => a.position - b.position).map((i) => [i.itemId, i.label, i.position, i.checked]);
  return sha256Hex(JSON.stringify(["v2", ...v1Parts(f), kit.versionId, items]));
}

/** Verifikasi sesuai versi yang tercatat pada catatan (v1 untuk catatan lama, v2 untuk Seminar Kit). */
export function verifyIntegrity(version: number, f: IntegrityFields, kit: KitEvidence | null, expected: string): boolean {
  if (version === 1) return integrityHash(f) === expected;
  if (version === 2 && kit) return integrityHashV2(f, kit) === expected;
  return false;
}
