/**
 * Kontrak metrik monitoring (Master Prompt M5 §4–5). Fungsi murni.
 *
 * Per sesi × daftar hadir:
 *  R = entri roster terdaftar relevan (aktif, origin ≠ LAINNYA; pengajar = penugasan aktif sesi itu)
 *  H = anggota R dengan catatan AKTIF pada sesi/form (distinct entri)
 *  A = catatan AKTIF dari identitas Lainnya (origin roster LAINNYA) — terpisah, bukan penyebut
 *  T = H + A (+ anomali yang dilaporkan terpisah)
 *  B = R − H hanya bila sesi layak dihitung (pernah/sedang dibuka, tidak dibatalkan); selain itu null ("—")
 *  P = H / R bila layak dihitung & R > 0; selain itu null ("—"). Tidak pernah > 1.
 */
export type GateStateLite = "TIDAK_AKTIF" | "FINAL" | "DIBATALKAN" | "BELUM_DIBUKA" | "TERBUKA" | "DITUTUP";

export type Availability = "TIDAK_AKTIF" | "BELUM_DIBUKA" | "DIBUKA" | "DIBUKA_KEMBALI" | "DITUTUP" | "DITUTUP_BELUM_DIBUKA" | "DIBATALKAN";

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  TIDAK_AKTIF: "Belum dipublikasikan",
  BELUM_DIBUKA: "Belum dibuka",
  DIBUKA: "Sedang dibuka",
  DIBUKA_KEMBALI: "Dibuka kembali",
  DITUTUP: "Ditutup",
  DITUTUP_BELUM_DIBUKA: "Ditutup manual (belum pernah dibuka)",
  DIBATALKAN: "Dibatalkan",
};

/**
 * Status ketersediaan + apakah sesi layak dihitung. "Pernah dibuka" diturunkan: jendela jadwal sudah dimulai
 * (now ≥ openAt) ATAU sudah ada catatan ATAU (M6) riwayat tercatat menunjukkan pasangan pernah terbuka
 * (mis. dibuka manual lalu ditutup/kembali ke jadwal sebelum jadwal mulai). Sesi yang ditutup manual sebelum
 * jadwal dibuka, tanpa catatan dan tanpa riwayat terbuka, TIDAK dihitung (bukan "belum mengisi").
 */
export function availability(g: { state: GateStateLite; reopenedPast: boolean; openAt: Date }, now: Date, hasRecords: boolean, everOpened = false): { availability: Availability; countable: boolean; open: boolean } {
  switch (g.state) {
    case "TIDAK_AKTIF":
      return { availability: "TIDAK_AKTIF", countable: false, open: false };
    case "DIBATALKAN":
      return { availability: "DIBATALKAN", countable: false, open: false };
    case "BELUM_DIBUKA":
      // Pernah dibuka manual lalu dikembalikan ke jadwal sebelum jadwal mulai → saat ini tertutup, bukan "belum dibuka".
      if (everOpened) return { availability: "DITUTUP", countable: true, open: false };
      return { availability: "BELUM_DIBUKA", countable: hasRecords, open: false };
    case "TERBUKA":
      return { availability: g.reopenedPast ? "DIBUKA_KEMBALI" : "DIBUKA", countable: true, open: true };
    default: {
      const started = now.getTime() >= g.openAt.getTime() || hasRecords || everOpened;
      return { availability: started ? "DITUTUP" : "DITUTUP_BELUM_DIBUKA", countable: started, open: false };
    }
  }
}

export type Metrics = { R: number; H: number; A: number; T: number; B: number | null; P: number | null; anomaly: number };

export function metrics(input: { R: number; H: number; A: number; anomaly?: number }, countable: boolean): Metrics {
  const R = Math.max(0, input.R);
  const H = Math.min(Math.max(0, input.H), R); // H ⊆ R menurut konstruksi query; min() tidak menyembunyikan anomali (dilaporkan terpisah)
  const anomaly = Math.max(0, input.anomaly ?? 0) + Math.max(0, input.H - R);
  return {
    R,
    H,
    A: input.A,
    T: H + input.A + anomaly,
    B: countable ? R - H : null,
    P: countable && R > 0 ? H / R : null,
    anomaly,
  };
}

/** Agregat beberapa sesi/form: jumlahkan H & R pada pasangan yang layak dihitung (bukan rata-rata persentase). */
export function aggregate(items: Array<{ m: Metrics; countable: boolean }>): { R: number; H: number; B: number; A: number; T: number; P: number | null; pairs: number } {
  let R = 0;
  let H = 0;
  let A = 0;
  let T = 0;
  let pairs = 0;
  for (const it of items) {
    A += it.m.A;
    T += it.m.T;
    if (!it.countable) continue;
    pairs++;
    R += it.m.R;
    H += it.m.H;
  }
  return { R, H, B: R - H, A, T, P: R > 0 ? H / R : null, pairs };
}

export type CellStatus = "SUDAH" | "BELUM" | "BELUM_DIBUKA" | "DIBATALKAN" | "TIDAK_DITUGASKAN";

export const CELL_LABEL: Record<CellStatus, string> = {
  SUDAH: "Sudah mengisi",
  BELUM: "Belum mengisi",
  BELUM_DIBUKA: "Belum dibuka",
  DIBATALKAN: "Dibatalkan",
  TIDAK_DITUGASKAN: "Tidak ditugaskan",
};

/** Prioritas status sel (M5 §5): catatan sah → dibatalkan → tidak ditugaskan → belum dibuka → belum mengisi. */
export function cellStatus(x: { hasRecord: boolean; cancelled: boolean; assigned: boolean; countable: boolean }): CellStatus {
  if (x.hasRecord) return "SUDAH";
  if (x.cancelled) return "DIBATALKAN";
  if (!x.assigned) return "TIDAK_DITUGASKAN";
  if (!x.countable) return "BELUM_DIBUKA";
  return "BELUM";
}

/** Persentase Indonesia, 1 desimal bila perlu ("90%", "87,1%"); null → "—". */
export function formatPercent(p: number | null): string {
  if (p === null) return "—";
  const v = Math.round(p * 1000) / 10;
  return `${v.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
}

/** Interval Smart Polling (OD-14 → keputusan PO M5): 15 s bila ada sesi terbuka, 30 s bila tidak, 0 = tidak polling (final). */
export function pollInterval(x: { anyOpen: boolean; final: boolean }): number {
  if (x.final) return 0;
  return x.anyOpen ? 15_000 : 30_000;
}

/** Backoff kegagalan terbatas: 30 → 60 → 120 s (+ jitter ≤ 10 %). */
export function backoffDelay(failures: number, rand = Math.random()): number {
  const base = [30_000, 60_000, 120_000][Math.min(Math.max(failures, 1), 3) - 1]!;
  return Math.round(base * (1 + rand * 0.1));
}
