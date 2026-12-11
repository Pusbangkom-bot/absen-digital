/** API publik (server) modul activities — M3 Activity Management & Scheduling. UI & route hanya mengimpor dari sini. */
export {
  createDraft,
  getActivity,
  updateInfo,
  changeCategory,
  setOptions,
  setNarasumberEnabled,
  setFormTolerance,
  deleteDraft,
  deletePreview,
  deleteActivity,
  type DeletePreview,
  type DeleteMode,
  publish,
  publishCheck,
  listActivities,
  activitySummary,
  organizerOptions,
  categoryOptions,
  duplicateActivity,
  ACTIVITY_PAGE_SIZE,
  type ActivityDetail,
  type ActivityListItem,
  type ActivityListQuery,
  type FormView,
  type InfoPatch,
  type DuplicateException,
} from "./application/activity-service";
export {
  listRoster,
  rosterMembership,
  addFromMaster,
  previewUnitAdd,
  addUnit,
  addManual,
  removeEntry,
  refreshPreview,
  refreshFromMaster,
  promoteToMaster,
  MAX_SELECT_PER_REQUEST,
  type RosterItem,
  type RosterQuery,
  type UnitPreview,
  type AddResult,
  type ManualInput,
} from "./application/roster-service";
export {
  listSessions,
  createSession,
  updateSession,
  cancelSession,
  setSessionTeachers,
  setNonTrainingSchedule,
  setGatePolicy,
  type SessionView,
  type GateView,
  type TeacherView,
} from "./application/schedule-service";
export {
  previewScheduleImport,
  getScheduleImport,
  commitScheduleImport,
  abandonScheduleImport,
  SCHEDULE_IMPORT_LIMITS,
  type ScheduleImportSummary,
  type ScheduleRowView,
} from "./application/schedule-import-service";
export { formQrPreview, formQrPngFile, type QrView, type QrFillStatus, type QrReach } from "./application/qr-service";
export type { AttendanceProgress } from "./application/progress";
// M6: riwayat buka/tutup sesi (append-only).
export { gateHistory, everOpenedPairs, type GateHistory, type GateHistoryEvent, type GateSource, type GateAction } from "./application/gate-history";
export { buildScheduleTemplate } from "./infrastructure/schedule-template";
export type { Actor } from "./application/common";
// M4: dipakai modul attendance (mesin status yang SAMA dengan M3; snapshot identitas Lainnya = aturan roster manual).
export { dbNow, maskToken } from "./application/common";
export { snapshotFromManual, type Snapshot } from "./application/roster-service";
export { evaluateGate, type GateResult } from "./domain/gate";
export { dateOnly, toDbDate } from "./domain/time";
export { formTitle, FORM_LABEL, categoryLabel, categoryFilterCodes, displayCategory, supportsNarasumber, CATEGORIES, LEGACY_CATEGORIES } from "./domain/categories";
export type { PublishEvaluation, PublishIssue } from "./domain/publish";
// M6.1: administrasi pendukung pelatihan (Seminar Kit, Check-in) & pemisahan sesi utama.
export {
  auxSummaries,
  auxOverview,
  auxFormReady,
  currentKit,
  enableAuxForm,
  disableAuxForm,
  setAuxWindow,
  setCheckinLocation,
  saveKitConfig,
  kitHistory,
  type AuxFormSummary,
  type KitHistory,
} from "./application/aux-service";
export { LEARNING, assertNoActiveFinalization } from "./application/common";
export { listOtherEntries, otherCandidates, resolveOther, type OtherEntryView, type OtherCandidate, type OtherResolutionAction } from "./application/other-resolution-service";
export { finalizationReadiness, sourceFingerprint, reopenActivity, type FinalizationReadiness, type ReadinessBlocker, type FormSummary, type DocKind } from "./application/lifecycle-service";
// M8: modul uji coba (penanda, Hapus Dokumen, otorisasi legacy/bukti PO) DIPENSIUNKAN — kolom & audit lama tetap sebagai sejarah.
export { AUX_FORM_TYPES, AUX_FORM_TITLE, isAuxForm, type FormType, type MainFormType, type AuxFormType } from "./domain/categories";
export { validateKitItems, validateWindow, auxReadiness, VOID_REASONS, KIT_LIMITS, LOCATION_MAX, type VoidReasonCode, type WindowInput } from "./domain/auxiliary";
export { KIT_PDF_COLUMNS, KIT_PDF_TYPE, kitPrintFit, type KitFit } from "./domain/kit-layout";
export type { AuxRowStatus } from "./application/progress";
