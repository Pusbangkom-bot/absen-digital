/**
 * Status efektif absensi per pasangan sesi × daftar hadir (OD-05 → DEC-111, docs/04 §5.2). Fungsi murni.
 * `now` WAJIB berasal dari jam basis data (otoritatif); tidak ada cron, tidak memakai jam klien.
 * Jendela absensi = [mulai − toleransi_buka, selesai + toleransi_tutup) — tepat waktu buka aktif,
 * tepat waktu tutup tidak aktif. Toleransi mengubah jendela, bukan jadwal tercetak.
 * Override (PAKSA_BUKA / PAKSA_TUTUP) hanya untuk pasangan tersebut dan menetap sampai IKUTI_JADWAL.
 */
export type ActivityStatus = "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
export type GateMode = "IKUTI_JADWAL" | "PAKSA_BUKA" | "PAKSA_TUTUP";
export type GateState = "TIDAK_AKTIF" | "FINAL" | "DIBATALKAN" | "BELUM_DIBUKA" | "TERBUKA" | "DITUTUP";

export const TOLERANCE_MAX_MINUTES = 120;

export type GateInput = {
  activityStatus: ActivityStatus;
  sessionStatus: "ACTIVE" | "CANCELLED";
  startsAt: Date;
  endsAt: Date;
  /** Toleransi default daftar hadir (menit). */
  formOpenBefore: number;
  formCloseAfter: number;
  policy?: { mode: GateMode; openBeforeMin: number | null; closeAfterMin: number | null } | null;
};

export type GateResult = {
  state: GateState;
  /** true bila status ditentukan override admin. */
  manual: boolean;
  mode: GateMode;
  openAt: Date;
  closeAt: Date;
  /** Jadwal sudah berakhir tetapi pasangan dibuka manual (indikator "sesi lampau dibuka kembali"). */
  reopenedPast: boolean;
};

export function effectiveTolerance(input: Pick<GateInput, "formOpenBefore" | "formCloseAfter" | "policy">): { before: number; after: number } {
  return {
    before: input.policy?.openBeforeMin ?? input.formOpenBefore,
    after: input.policy?.closeAfterMin ?? input.formCloseAfter,
  };
}

export function evaluateGate(input: GateInput, now: Date): GateResult {
  const tol = effectiveTolerance(input);
  const openAt = new Date(input.startsAt.getTime() - tol.before * 60_000);
  const closeAt = new Date(input.endsAt.getTime() + tol.after * 60_000);
  const mode = input.policy?.mode ?? "IKUTI_JADWAL";
  const base = { mode, openAt, closeAt, reopenedPast: false };
  // Kegiatan draf, sesi dibatalkan, dan kegiatan final tidak pernah menerima absensi walau override tersimpan.
  if (input.activityStatus === "DRAF") return { ...base, state: "TIDAK_AKTIF", manual: false };
  if (input.activityStatus === "FINAL") return { ...base, state: "FINAL", manual: false };
  if (input.sessionStatus === "CANCELLED") return { ...base, state: "DIBATALKAN", manual: false };
  if (mode === "PAKSA_BUKA") return { ...base, state: "TERBUKA", manual: true, reopenedPast: now >= closeAt };
  if (mode === "PAKSA_TUTUP") return { ...base, state: "DITUTUP", manual: true };
  if (now < openAt) return { ...base, state: "BELUM_DIBUKA", manual: false };
  if (now < closeAt) return { ...base, state: "TERBUKA", manual: false };
  return { ...base, state: "DITUTUP", manual: false };
}

export const GATE_LABEL: Record<GateState, string> = {
  TIDAK_AKTIF: "Belum dipublikasikan",
  FINAL: "Final",
  DIBATALKAN: "Dibatalkan",
  BELUM_DIBUKA: "Belum dibuka",
  TERBUKA: "Terbuka",
  DITUTUP: "Ditutup",
};

export const MODE_LABEL: Record<GateMode, string> = {
  IKUTI_JADWAL: "Ikuti jadwal",
  PAKSA_BUKA: "Dibuka manual",
  PAKSA_TUTUP: "Ditutup manual",
};

/** Label waktu kegiatan (turunan, tidak disimpan): Terjadwal / Berlangsung / Selesai berdasar tanggal WIB hari ini. */
export type TimeLabel = "TERJADWAL" | "BERLANGSUNG" | "SELESAI";
export function timeLabel(range: { start: string | null; end: string | null }, todayWib: string): TimeLabel | null {
  if (!range.start || !range.end) return null;
  if (todayWib < range.start) return "TERJADWAL";
  if (todayWib > range.end) return "SELESAI";
  return "BERLANGSUNG";
}
export const TIME_LABEL: Record<TimeLabel, string> = { TERJADWAL: "Terjadwal", BERLANGSUNG: "Berlangsung", SELESAI: "Selesai" };
