/**
 * Galat domain/aplikasi dengan envelope konsisten (docs/05 §8).
 * Pesan untuk pengguna berbahasa Indonesia, tanpa detail internal.
 */
export type ErrorCode =
  | "VALIDATION_FAILED"
  | "INVALID_CREDENTIALS"
  | "UNAUTHENTICATED"
  | "CSRF_FAILED"
  | "FORBIDDEN_ORIGIN"
  | "RATE_LIMITED"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "IN_USE"
  | "DUPLICATE"
  | "IMPORT_BLOCKED"
  | "IMPORT_EXPIRED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_FILE"
  | "PDF_RENDER_FAILED"
  | "FORM_NOT_FOUND"
  | "ACTIVITY_NOT_ACCEPTING"
  | "SESSION_MISMATCH"
  | "PARTICIPANT_MISMATCH"
  | "NOT_ASSIGNED"
  | "SESSION_NOT_OPEN"
  | "SIGNATURE_INVALID"
  | "ALREADY_SIGNED"
  | "IDEMPOTENCY_KEY_REUSED"
  | "USE_EXISTING_IDENTITY"
  | "OTHER_DISABLED"
  | "DOCUMENT_UNAVAILABLE"
  | "DOCUMENT_INCONSISTENT"
  | "SERVER_BUSY"
  | "PDF_ENGINE_UNAVAILABLE"
  | "KIT_VERSION_STALE"
  | "ATTENDANCE_VOIDED"
  | "ALREADY_VOIDED"
  | "FINALIZATION_IN_PROGRESS"
  | "ARCHIVE_INTEGRITY"
  | "GRANT_UNAVAILABLE"
  | "PO_PROOF_REQUIRED"
  | "PO_PROOF_NOT_CONFIGURED"
  | "INTERNAL";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  INVALID_CREDENTIALS: 401,
  UNAUTHENTICATED: 401,
  CSRF_FAILED: 403,
  FORBIDDEN_ORIGIN: 403,
  RATE_LIMITED: 429,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  IN_USE: 409,
  DUPLICATE: 409,
  IMPORT_BLOCKED: 409,
  IMPORT_EXPIRED: 410,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_FILE: 415,
  PDF_RENDER_FAILED: 500,
  FORM_NOT_FOUND: 404,
  ACTIVITY_NOT_ACCEPTING: 409,
  SESSION_MISMATCH: 409,
  PARTICIPANT_MISMATCH: 409,
  NOT_ASSIGNED: 403,
  SESSION_NOT_OPEN: 409,
  SIGNATURE_INVALID: 422,
  ALREADY_SIGNED: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  USE_EXISTING_IDENTITY: 409,
  OTHER_DISABLED: 403,
  DOCUMENT_UNAVAILABLE: 409,
  DOCUMENT_INCONSISTENT: 409,
  SERVER_BUSY: 503,
  PDF_ENGINE_UNAVAILABLE: 503,
  KIT_VERSION_STALE: 409,
  ATTENDANCE_VOIDED: 409,
  ALREADY_VOIDED: 409,
  FINALIZATION_IN_PROGRESS: 409,
  ARCHIVE_INTEGRITY: 409,
  GRANT_UNAVAILABLE: 404,
  PO_PROOF_REQUIRED: 403,
  PO_PROOF_NOT_CONFIGURED: 409,
  INTERNAL: 500,
};

const DEFAULT_MESSAGE: Record<ErrorCode, string> = {
  VALIDATION_FAILED: "Data yang dikirim tidak valid.",
  INVALID_CREDENTIALS: "Username atau password tidak sesuai.",
  UNAUTHENTICATED: "Sesi Anda telah berakhir. Silakan masuk kembali.",
  CSRF_FAILED: "Permintaan ditolak karena token keamanan tidak valid. Muat ulang halaman.",
  FORBIDDEN_ORIGIN: "Permintaan ditolak.",
  RATE_LIMITED: "Terlalu banyak percobaan masuk. Silakan coba lagi nanti.",
  NOT_FOUND: "Data tidak ditemukan.",
  VERSION_CONFLICT: "Data telah diubah dari perangkat lain. Muat ulang untuk melihat versi terbaru sebelum menyimpan.",
  IN_USE: "Data sudah pernah digunakan sehingga tidak dapat dihapus permanen. Nonaktifkan sebagai gantinya.",
  DUPLICATE: "Data yang sama sudah ada.",
  IMPORT_BLOCKED: "Impor ditahan karena masih ada masalah yang belum diselesaikan.",
  IMPORT_EXPIRED: "Pratinjau impor sudah kedaluwarsa. Unggah ulang berkas.",
  PAYLOAD_TOO_LARGE: "Ukuran berkas melebihi batas.",
  UNSUPPORTED_FILE: "Jenis berkas tidak didukung. Gunakan berkas Excel .xlsx.",
  PDF_RENDER_FAILED: "Dokumen PDF gagal dibuat. Silakan coba lagi.",
  FORM_NOT_FOUND: "Tautan daftar hadir tidak tersedia. Hubungi penyelenggara.",
  ACTIVITY_NOT_ACCEPTING: "Daftar hadir ini tidak menerima pengisian.",
  SESSION_MISMATCH: "Pilihan tidak tersedia lagi. Silakan pilih kembali.",
  PARTICIPANT_MISMATCH: "Pilihan tidak tersedia lagi. Silakan pilih kembali.",
  NOT_ASSIGNED: "Belum ada sesi mengajar yang dapat diisi.",
  SESSION_NOT_OPEN: "Absensi telah ditutup. Kehadiran belum tercatat.",
  SIGNATURE_INVALID: "Tanda tangan tidak dapat diterima. Silakan tanda tangani kembali.",
  ALREADY_SIGNED: "Kehadiran pada sesi ini sudah tercatat.",
  IDEMPOTENCY_KEY_REUSED: "Permintaan tidak dapat diproses. Muat ulang halaman lalu coba lagi.",
  USE_EXISTING_IDENTITY: "Nama Anda sudah terdaftar. Silakan pilih nama Anda dari daftar.",
  OTHER_DISABLED: "Opsi Lainnya tidak tersedia untuk daftar hadir ini.",
  DOCUMENT_UNAVAILABLE: "Dokumen belum dapat dibentuk untuk kegiatan ini.",
  DOCUMENT_INCONSISTENT: "Dokumen tidak dapat dibentuk karena ada data kehadiran yang perlu diperiksa. Hubungi pengelola sistem.",
  SERVER_BUSY: "Server sedang menyiapkan dokumen lain. Silakan coba lagi sebentar lagi.",
  PDF_ENGINE_UNAVAILABLE: "Pembuatan dan pengunduhan PDF belum tersedia di lingkungan ini.",
  KIT_VERSION_STALE: "Daftar barang telah diperbarui panitia. Periksa kembali barang yang Anda terima dan tanda tangani ulang.",
  ATTENDANCE_VOIDED: "Tanda tangan sebelumnya telah dihapus panitia. Silakan isi ulang dengan tanda tangan baru bila formulir masih dibuka.",
  ALREADY_VOIDED: "Tanda tangan ini sudah dihapus sebelumnya. Data telah diperbarui.",
  FINALIZATION_IN_PROGRESS: "Kegiatan sedang difinalisasi. Perubahan tidak dapat dilakukan sampai proses selesai atau dibatalkan.",
  ARCHIVE_INTEGRITY: "Arsip tidak dapat diunduh karena pemeriksaan keutuhan gagal. Hubungi pengelola sistem.",
  GRANT_UNAVAILABLE: "Tautan pengisian ulang tidak tersedia, sudah dipakai, dicabut, atau kedaluwarsa. Hubungi panitia.",
  PO_PROOF_REQUIRED: "Otorisasi khusus tidak valid. Periksa kembali isian Anda.",
  PO_PROOF_NOT_CONFIGURED: "Otorisasi khusus Project Owner belum disiapkan. Hubungi Project Owner untuk penyiapan satu kali.",
  INTERNAL: "Terjadi kesalahan pada sistem. Silakan coba lagi.",
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryAfterSeconds?: number;
  /** Galat per field (validasi formulir) — pesan aman untuk ditampilkan. */
  readonly fields?: Record<string, string>;

  constructor(code: ErrorCode, opts: { message?: string; retryAfterSeconds?: number; fields?: Record<string, string> } = {}) {
    super(opts.message ?? DEFAULT_MESSAGE[code]);
    this.name = "AppError";
    this.code = code;
    this.status = STATUS[code];
    if (opts.retryAfterSeconds !== undefined) this.retryAfterSeconds = opts.retryAfterSeconds;
    if (opts.fields) this.fields = opts.fields;
  }
}

export type ErrorEnvelope = { error: { code: ErrorCode; message: string; requestId?: string; fields?: Record<string, string> } };

export function toEnvelope(
  err: unknown,
  requestId?: string,
): { status: number; body: ErrorEnvelope; retryAfterSeconds?: number } {
  const appErr = err instanceof AppError ? err : new AppError("INTERNAL");
  const body: ErrorEnvelope = {
    error: { code: appErr.code, message: appErr.message, ...(requestId ? { requestId } : {}), ...(appErr.fields ? { fields: appErr.fields } : {}) },
  };
  return {
    status: appErr.status,
    body,
    ...(appErr.retryAfterSeconds !== undefined ? { retryAfterSeconds: appErr.retryAfterSeconds } : {}),
  };
}
