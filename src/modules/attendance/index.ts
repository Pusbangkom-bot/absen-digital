/** API publik (server) modul attendance — M4 Attendance Engine, QR & E-sign. */
export { publicState, publicNames, publicIdentity, type PublicState, type PublicName, type PublicIdentity, type PublicStatus } from "./application/public-service";
export { submitAttendance, type SubmitInput, type Receipt, type OtherInput } from "./application/submit-service";
export { prepareSignature } from "./application/signature-service";
export { integrityHash, payloadFingerprint } from "./application/integrity";
export {
  attendanceCounts,
  attendanceOverview,
  listReceipts,
  verifyIntegrity,
  signaturesForDocument,
  verifyRecordSignaturesForSnapshot,
  signaturesForArchiveSnapshot,
  SignatureIntegrityError,
  RECEIPT_PAGE_SIZE,
  type SessionCount,
  type ReceiptRow,
  type OverviewRow,
  type VerifiedSignatureRef,
} from "./application/admin-service";
export { loadFormByToken, type PublicSession } from "./application/context";
export { SIGNATURE_LIMITS } from "./domain/signature";
export { tokenShapeOk } from "./domain/identity";
// M6.1: Hapus Tanda Tangan (pembatalan terkontrol satu catatan) & verifikasi integritas v1/v2.
export { voidAttendanceRecord, type VoidInput, type VoidResult } from "./application/void-service";
export { integrityHashV2, verifyIntegrity as verifyRecordHash, type KitEvidence } from "./application/integrity";
export { createGrant, revokeGrant, listGrants, correctionState, submitCorrection, GRANT_LIMITS, GRANT_HOURS, type GrantView, type GrantStatus, type CorrectionState } from "./application/grant-service";
