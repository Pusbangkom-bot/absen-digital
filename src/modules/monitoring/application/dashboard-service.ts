/**
 * M8 §5.2 — Dashboard operasional (data nyata, READ-ONLY). Tidak ada angka contoh/mock.
 *
 * Basis angka (didokumentasikan di M8-04):
 *  - Kegiatan hari ini   : kegiatan terpublikasi (bukan draf/terhapus) yang rentang tanggalnya mencakup hari ini (WIB).
 *  - Absensi dibuka      : jumlah pasangan sesi × daftar hadir UTAMA yang terbuka saat ini (form pendukung terpisah).
 *  - Belum mengisi       : Σ (terdaftar − sudah mengisi) pada pasangan yang sedang dibuka — satuan ISIAN, bukan orang
 *                          unik (satu orang dapat dihitung pada beberapa sesi/daftar hadir yang terbuka).
 *  - Menunggu finalisasi : kegiatan terpublikasi yang tanggal selesainya sudah lewat dan belum final.
 * Kegiatan bertanda uji coba dari data lama tidak masuk KPI (sama seperti Monitoring Center). Tanpa NIP/TTD.
 */
import { db } from "@/shared/db";
import { monitoringCenterViews, type CenterItem, type CenterResult } from "./monitoring-service";

export type DashboardOverview = {
  asOf: string;
  kpi: { today: number; openPairs: number; missingOpen: number; awaitingFinal: number; auxOpen: number };
  today: CenterItem[];
  upcoming: CenterItem[];
  drafts: number;
  finals: number;
};

function wibToday(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export async function dashboardOverview(): Promise<DashboardOverview> {
  // M9.3B.2: tiga tampilan dari SATU snapshot (sebelumnya tiga transaksi paralel: 3× koneksi & ±3× kueri).
  const [all, ongoing, scheduled] = (await monitoringCenterViews({}, [{}, { status: "BERLANGSUNG" }, { status: "TERJADWAL" }])) as [CenterResult, CenterResult, CenterResult];
  const today = wibToday(new Date(all.asOf));
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const LIVE_OPS = { deletedAt: null, trialMarkedAt: null } as const;
  const [awaitingFinal, drafts, finals] = await Promise.all([
    db().activity.count({ where: { ...LIVE_OPS, status: "DIPUBLIKASIKAN", endDate: { lt: todayDate } } }),
    db().activity.count({ where: { ...LIVE_OPS, status: "DRAF" } }),
    db().activity.count({ where: { ...LIVE_OPS, status: "FINAL" } }),
  ]);
  const official = (xs: CenterItem[]) => xs.filter((x) => !x.trial);
  const upcoming = official(scheduled.items).sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? "") || a.name.localeCompare(b.name, "id"));
  return {
    asOf: all.asOf,
    kpi: { today: all.kpi.ongoing, openPairs: all.kpi.openPairs, missingOpen: all.kpi.missingActive, awaitingFinal, auxOpen: all.kpi.auxOpen },
    today: official(ongoing.items).slice(0, 8),
    upcoming: upcoming.slice(0, 5),
    drafts,
    finals,
  };
}
