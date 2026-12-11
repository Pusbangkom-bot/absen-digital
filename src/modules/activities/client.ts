/**
 * Ekspor AMAN-KLIEN modul activities: hanya domain murni (tanpa DB/infrastruktur) untuk umpan balik UI.
 * Validasi otoritatif tetap di server.
 */
export { CATEGORIES, FORM_LABEL, formTitle, formTypesFor, supportsNarasumber, type ActivityKind, type CategoryCode, type FormType } from "./domain/categories";
export { GATE_LABEL, MODE_LABEL, TIME_LABEL, TOLERANCE_MAX_MINUTES, type GateMode, type GateState, type TimeLabel } from "./domain/gate";
export { addDays, datesInRange, dayDiff, isValidDate, isValidTime, MAX_ACTIVITY_DAYS } from "./domain/time";
export { TITLE_MAX } from "./domain/schedule";
export type { AttendanceProgress } from "./application/progress";
export type { GateHistory, GateHistoryEvent, GateSource, GateAction } from "./application/gate-history";
export { AUX_FORM_TITLE, AUX_FORM_TYPES, isAuxForm, type AuxFormType, type MainFormType } from "./domain/categories";
export { validateKitItems, validateWindow, VOID_REASONS, KIT_LIMITS, LOCATION_MAX, type VoidReasonCode } from "./domain/auxiliary";
export { KIT_PDF_COLUMNS, KIT_PDF_TYPE, KIT_FIRST_PAGE_BUDGET_PX, kitPrintFit, kitCellHeightPx, type KitFit, type KitOrientation } from "./domain/kit-layout";
export type { AuxFormSummary, KitHistory } from "./application/aux-service";
export type { AuxRowStatus } from "./application/progress";
