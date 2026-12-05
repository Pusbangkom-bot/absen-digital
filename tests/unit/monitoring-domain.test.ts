/** Unit M5: kontrak metrik R/H/B/A/T/P, ketersediaan sesi, status sel, agregasi, polling & backoff. */
import { describe, expect, it } from "vitest";
import { aggregate, availability, backoffDelay, cellStatus, formatPercent, metrics, pollInterval } from "@/modules/monitoring/domain/metrics";

const now = new Date("2026-12-07T03:00:00Z");
const before = new Date("2026-12-07T02:00:00Z");
const after = new Date("2026-12-07T05:00:00Z");

describe("ketersediaan sesi (status efektif → layak dihitung)", () => {
  it("TERBUKA dihitung; dibuka kembali diberi label sendiri", () => {
    expect(availability({ state: "TERBUKA", reopenedPast: false, openAt: before }, now, false)).toEqual({ availability: "DIBUKA", countable: true, open: true });
    expect(availability({ state: "TERBUKA", reopenedPast: true, openAt: before }, now, false).availability).toBe("DIBUKA_KEMBALI");
  });
  it("BELUM_DIBUKA & dibatalkan & draf tidak dihitung (tanpa 'belum mengisi' palsu)", () => {
    expect(availability({ state: "BELUM_DIBUKA", reopenedPast: false, openAt: after }, now, false).countable).toBe(false);
    expect(availability({ state: "DIBATALKAN", reopenedPast: false, openAt: before }, now, false).countable).toBe(false);
    expect(availability({ state: "TIDAK_AKTIF", reopenedPast: false, openAt: before }, now, false).countable).toBe(false);
  });
  it("DITUTUP: dihitung bila jendela sudah dimulai atau ada catatan; tutup manual sebelum jadwal tanpa catatan tidak dihitung", () => {
    expect(availability({ state: "DITUTUP", reopenedPast: false, openAt: before }, now, false)).toMatchObject({ availability: "DITUTUP", countable: true });
    expect(availability({ state: "DITUTUP", reopenedPast: false, openAt: after }, now, false)).toMatchObject({ availability: "DITUTUP_BELUM_DIBUKA", countable: false });
    expect(availability({ state: "DITUTUP", reopenedPast: false, openAt: after }, now, true).countable).toBe(true);
    expect(availability({ state: "FINAL", reopenedPast: false, openAt: before }, now, false).countable).toBe(true);
  });
});

describe("metrik & agregat", () => {
  it("0, 1, banyak; P tidak pernah > 100 %; R=0 → —", () => {
    expect(metrics({ R: 0, H: 0, A: 0 }, true)).toMatchObject({ B: 0, P: null, T: 0 });
    expect(metrics({ R: 1, H: 1, A: 0 }, true)).toMatchObject({ B: 0, P: 1 });
    expect(metrics({ R: 1, H: 0, A: 0 }, true)).toMatchObject({ B: 1, P: 0 });
    for (let i = 0; i < 200; i++) {
      const R = Math.floor(Math.random() * 50);
      const H = Math.floor(Math.random() * 60);
      const m = metrics({ R, H, A: 2 }, true);
      expect(m.P === null || m.P <= 1).toBe(true);
      expect(m.H + (m.B ?? 0)).toBe(m.R);
    }
  });
  it("agregat = Σ H / Σ R atas pasangan layak (bukan rata-rata persentase); A & T tetap dijumlah", () => {
    const a = aggregate([
      { m: metrics({ R: 30, H: 27, A: 0 }, true), countable: true },
      { m: metrics({ R: 2, H: 0, A: 3 }, true), countable: true },
      { m: metrics({ R: 10, H: 0, A: 0 }, false), countable: false },
    ]);
    expect(a).toMatchObject({ R: 32, H: 27, B: 5, A: 3, T: 30, pairs: 2 });
    expect(a.P).toBeCloseTo(27 / 32);
  });
  it("prioritas status sel", () => {
    expect(cellStatus({ hasRecord: true, cancelled: true, assigned: false, countable: false })).toBe("SUDAH");
    expect(cellStatus({ hasRecord: false, cancelled: true, assigned: true, countable: true })).toBe("DIBATALKAN");
    expect(cellStatus({ hasRecord: false, cancelled: false, assigned: false, countable: true })).toBe("TIDAK_DITUGASKAN");
    expect(cellStatus({ hasRecord: false, cancelled: false, assigned: true, countable: false })).toBe("BELUM_DIBUKA");
    expect(cellStatus({ hasRecord: false, cancelled: false, assigned: true, countable: true })).toBe("BELUM");
  });
  it("format persen Indonesia; polling 15/30/0; backoff 30→60→120 s terbatas", () => {
    expect(formatPercent(0.9)).toBe("90%");
    expect(formatPercent(27 / 31)).toBe("87,1%");
    expect(formatPercent(null)).toBe("—");
    expect(pollInterval({ anyOpen: true, final: false })).toBe(15_000);
    expect(pollInterval({ anyOpen: false, final: false })).toBe(30_000);
    expect(pollInterval({ anyOpen: true, final: true })).toBe(0);
    expect(backoffDelay(1, 0)).toBe(30_000);
    expect(backoffDelay(2, 0)).toBe(60_000);
    expect(backoffDelay(9, 0)).toBe(120_000);
    expect(backoffDelay(1, 1)).toBe(33_000);
  });
});
