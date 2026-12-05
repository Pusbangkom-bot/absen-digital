import { serverEnv } from "@/shared/config/env";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import type { FormType } from "../domain/categories";
import { evaluateGate } from "../domain/gate";
import { dateOnly } from "../domain/time";
import { originKind, publicFormUrl, qrMatrix, qrPng, type OriginKind, type QrMatrix } from "../infrastructure/qr";
import { auxFormReady } from "./aux-service";
import { dbNow } from "./common";

/**
 * Status pengisian untuk satu jenis daftar hadir — dihitung dari gate efektif server (jam DB), sumber yang sama dengan
 * halaman publik. QR stabil ≠ semua sesi terbuka: status ini membedakan kesiapan QR dari status pengisian.
 * - DRAFT: kegiatan belum dipublikasikan; FINAL: kegiatan final.
 * - OPEN: ≥ 1 sesi sedang terbuka; UPCOMING: ada sesi yang belum dibuka; CLOSED: semua sesi aktif sudah ditutup.
 * - NO_SESSION: belum ada sesi aktif; NOT_READY: form pendukung belum siap (konfigurasi).
 */
export type QrFillStatus = "DRAFT" | "FINAL" | "OPEN" | "UPCOMING" | "CLOSED" | "NO_SESSION" | "NOT_READY";

/**
 * Keterjangkauan tautan (dari APP_BASE_URL, bukan header Host). Hanya kode bisnis — UI menampilkan pesan pengguna
 * singkat; nama variabel konfigurasi/host tidak pernah ditampilkan di layar operasional.
 * DEVICE_ONLY = hanya perangkat ini; LOCAL_NETWORK = jaringan yang sama; INSECURE = publik tanpa HTTPS; PUBLIC = siap dibagikan.
 */
export type QrReach = "DEVICE_ONLY" | "LOCAL_NETWORK" | "INSECURE" | "PUBLIC";

export type QrSessionRef = { date: string; start: string; end: string; title: string | null };

export type QrView = {
  formType: FormType;
  url: string;
  matrix: QrMatrix;
  status: QrFillStatus;
  /** Jumlah sesi yang sedang terbuka (gate efektif TERBUKA). */
  openSessions: number;
  /** Jumlah sesi aktif (tidak dibatalkan) untuk daftar hadir ini. */
  totalSessions: number;
  /** Sesi terbuka yang paling awal (bila OPEN). */
  current: QrSessionRef | null;
  /** Sesi berikutnya yang belum dibuka (bila ada). */
  next: QrSessionRef | null;
  reach: QrReach;
};

const REACH: Record<OriginKind, QrReach> = { LOCALHOST: "DEVICE_ONLY", LAN: "LOCAL_NETWORK", PUBLIC_HTTP: "INSECURE", PUBLIC_HTTPS: "PUBLIC" };

function ref(s: { localDate: Date; startTime: string; endTime: string; title: string | null }, withTitle: boolean): QrSessionRef {
  return { date: dateOnly(s.localDate)!, start: s.startTime, end: s.endTime, title: withTitle ? s.title : null };
}

/**
 * QR & tautan admin (DEC-118, M4 §4). Hanya untuk admin terautentikasi (no-store). Token dibaca dari DB per
 * permintaan dan tidak pernah dicatat ke log/audit maupun ditampilkan sebagai teks (termasuk potongannya).
 * URL dibangun dari APP_BASE_URL (bukan header Host). Tampilan TIDAK mengubah token, tujuan QR, gate, atau jadwal.
 */
export async function formQrPreview(activityId: string, formType: FormType): Promise<QrView> {
  const f = await db().attendanceForm.findUnique({
    where: { activityId_formType: { activityId, formType } },
    select: { id: true, token: true, enabled: true, openBeforeMin: true, closeAfterMin: true, activity: { select: { status: true, kind: true, deletedAt: true, documentsClearedAt: true } } },
  });
  if (!f || f.activity.deletedAt || !f.enabled) throw new AppError("NOT_FOUND", { message: "Daftar hadir tidak ditemukan." });
  // Data historis M6.1: dokumen kegiatan percobaan yang sudah dibersihkan → QR & tautan nonaktif permanen.
  if (f.activity.documentsClearedAt) throw new AppError("NOT_FOUND", { message: "QR daftar hadir ini tidak lagi tersedia." });
  const base = serverEnv().APP_BASE_URL;
  const url = publicFormUrl(base, f.token);
  const aux = formType === "SEMINAR_KIT" || formType === "CHECKIN";
  const view: QrView = { formType, url, matrix: qrMatrix(url), status: "DRAFT", openSessions: 0, totalSessions: 0, current: null, next: null, reach: REACH[originKind(base)] };
  if (f.activity.status === "DRAF") return view;
  if (f.activity.status === "FINAL") return { ...view, status: "FINAL" };
  if (aux && !(await auxFormReady(db(), f.id, formType))) return { ...view, status: "NOT_READY" };
  const [rows, now] = await Promise.all([
    db().session.findMany({
      where: { activityId, status: "ACTIVE", auxFormId: aux ? f.id : null },
      select: { localDate: true, startTime: true, endTime: true, startsAt: true, endsAt: true, title: true, status: true, policies: { where: { formId: f.id }, select: { mode: true, openBeforeMin: true, closeAfterMin: true } } },
      orderBy: [{ startsAt: "asc" }, { endsAt: "asc" }, { id: "asc" }],
    }),
    dbNow(),
  ]);
  const withTitle = f.activity.kind === "PELATIHAN" && !aux;
  let open = 0;
  let current: QrSessionRef | null = null;
  let next: { at: number; s: QrSessionRef } | null = null;
  for (const s of rows) {
    const p = s.policies[0];
    const g = evaluateGate({ activityStatus: f.activity.status, sessionStatus: s.status, startsAt: s.startsAt, endsAt: s.endsAt, formOpenBefore: f.openBeforeMin, formCloseAfter: f.closeAfterMin, policy: p ? { mode: p.mode, openBeforeMin: p.openBeforeMin, closeAfterMin: p.closeAfterMin } : null }, now);
    if (g.state === "TERBUKA") {
      open++;
      current ??= ref(s, withTitle);
    } else if (g.state === "BELUM_DIBUKA" && (!next || g.openAt.getTime() < next.at)) next = { at: g.openAt.getTime(), s: ref(s, withTitle) };
  }
  const status: QrFillStatus = rows.length === 0 ? "NO_SESSION" : open > 0 ? "OPEN" : next ? "UPCOMING" : "CLOSED";
  return { ...view, status, openSessions: open, totalSessions: rows.length, current, next: next?.s ?? null };
}

/** Berkas PNG QR (hitam-putih, quiet zone) — berkas yang sama diuji dekode otomatis (M4 §4). */
export async function formQrPngFile(activityId: string, formType: FormType): Promise<Buffer> {
  const v = await formQrPreview(activityId, formType);
  return qrPng(v.matrix);
}
