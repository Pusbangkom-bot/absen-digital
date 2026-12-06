import { Activity, Archive, ArrowRight, CalendarClock, CalendarPlus, CalendarRange, ClipboardCheck, FileText, QrCode, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import type { Metadata } from "next";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { dashboardOverview, type CenterItem } from "@/modules/monitoring";
import { formatPercent } from "@/modules/monitoring/client";
import { masterOverview } from "@/modules/master-data";
import { Badge } from "@/shared/ui/badge";
import { buttonVariants } from "@/shared/ui/button";
import { serverEnv } from "@/shared/config/env";
import { pdfEngine } from "@/shared/config/deploy-target";
import { hariTanggalIndonesia } from "@/shared/time";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Eyebrow } from "@/shared/ui/card";
import { cn } from "@/shared/ui/cn";
import { EmptyState } from "@/shared/ui/empty-state";
import { PdfPocPanel } from "./_components/pdf-poc-panel";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

function todayIsoWib(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
const nf = new Intl.NumberFormat("id-ID");

function rangeLabel(a: CenterItem): string {
  if (!a.startDate) return "Tanggal belum diatur";
  if (!a.endDate || a.endDate === a.startDate) return hariTanggalIndonesia(a.startDate);
  return `${hariTanggalIndonesia(a.startDate)} – ${hariTanggalIndonesia(a.endDate)}`;
}

/** Baris kegiatan (tanpa NIP/TTD): nama, jenis, waktu, status absensi, progres, tindakan. */
function ActivityRow({ a, showProgress }: { a: CenterItem; showProgress: boolean }) {
  const open = a.openPairs > 0 || a.auxOpen.length > 0;
  const firstOpen = a.openLabels[0];
  const pct = a.progress.P;
  return (
    <li className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5" data-testid="dashboard-activity">
      <div className="min-w-0">
        <Link prefetch={false} href={`/kegiatan/${a.id}`} className="font-medium text-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus [overflow-wrap:anywhere]">
          {a.name}
        </Link>
        <p className="mt-0.5 text-[12.5px] text-fg-muted">
          {a.category} · {rangeLabel(a)}
        </p>
        <p className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {open ? (
            <Badge tone="success" dot>
              Absensi dibuka{firstOpen ? ` · ${firstOpen.start}–${firstOpen.end}` : ""}
            </Badge>
          ) : (
            <Badge tone="neutral">{a.phase === "TERJADWAL" ? "Belum dimulai" : "Absensi tertutup"}</Badge>
          )}
          {showProgress && a.progress.R > 0 ? (
            <span className="tabular text-[12.5px] text-fg-muted">
              {nf.format(a.progress.H)} dari {nf.format(a.progress.R)} isian{pct !== null ? ` (${formatPercent(pct)})` : ""}
            </span>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Link prefetch={false} href={`/kegiatan/${a.id}?tab=monitoring`} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "min-h-[40px]")}>
          <Activity aria-hidden="true" /> Monitoring
        </Link>
        <Link prefetch={false} href={`/kegiatan/${a.id}?tab=absensi`} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "min-h-[40px]")}>
          <QrCode aria-hidden="true" /> QR
        </Link>
      </div>
    </li>
  );
}

/**
 * Dashboard (M8 §5.2) — untuk pekerjaan admin sehari-hari: apa yang berlangsung hari ini, absensi yang sedang dibuka,
 * siapa yang belum mengisi, dan kegiatan yang menunggu finalisasi. Data nyata dari layanan Monitoring (tanpa polling).
 */
export default async function DashboardPage() {
  await requireAdminPage();
  const pocEnabled = serverEnv().ENABLE_PDF_POC === "1";
  const isBrowserPrint = pdfEngine() === "browser-print";
  const [d, master] = await Promise.all([dashboardOverview(), masterOverview()]);
  const kpis = [
    { label: "Kegiatan hari ini", value: d.kpi.today, unit: "kegiatan", hint: "Kegiatan terpublikasi yang berlangsung hari ini", href: "/kegiatan?status=BERLANGSUNG", icon: CalendarClock, testId: "kpi-today" },
    { label: "Absensi sedang dibuka", value: d.kpi.openPairs, unit: "sesi", hint: "Sesi daftar hadir yang saat ini menerima pengisian", href: "/monitoring?status=AKTIF", icon: QrCode, testId: "kpi-open" },
    { label: "Belum mengisi", value: d.kpi.missingOpen, unit: "isian", hint: "Isian yang belum masuk pada sesi yang sedang dibuka (satu orang dapat terhitung di beberapa sesi)", href: "/monitoring?status=AKTIF", icon: Users, testId: "kpi-missing" },
    { label: "Menunggu finalisasi", value: d.kpi.awaitingFinal, unit: "kegiatan", hint: "Kegiatan yang sudah selesai tetapi belum difinalisasi", href: "/kegiatan?status=SELESAI", icon: ShieldCheck, testId: "kpi-final" },
  ];
  const quick = [
    { label: "Buat Kegiatan", desc: "Pelatihan atau kegiatan lain", href: "/kegiatan/baru", icon: CalendarPlus },
    { label: "Monitoring Kehadiran", desc: "Siapa yang sudah dan belum mengisi", href: "/monitoring", icon: Activity },
    { label: "Pusat Dokumen", desc: isBrowserPrint ? "Cetak / simpan PDF daftar hadir" : "Unduh daftar hadir PDF", href: "/dokumen", icon: FileText },
    { label: "Arsip Final", desc: `${nf.format(d.finals)} kegiatan final`, href: "/dokumen?tampil=arsip", icon: Archive },
    { label: "Database Pegawai", desc: `${nf.format(master.internal.active)} pegawai aktif`, href: "/pegawai", icon: Users },
    { label: "Draf Kegiatan", desc: `${nf.format(d.drafts)} draf belum dipublikasikan`, href: "/kegiatan?status=DRAF", icon: ClipboardCheck },
  ];

  return (
    <div className="flex flex-col gap-6">
      <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-5 py-6 sm:px-8 sm:py-7">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="grid-pattern absolute inset-0 [mask-image:linear-gradient(90deg,transparent_45%,#000_100%)]" />
          <div className="absolute -right-16 -top-24 size-72 rounded-full bg-[radial-gradient(circle,var(--glow-gold),transparent_70%)]" />
          <div className="hairline-gold absolute inset-x-8 bottom-0 h-px" />
        </div>
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex max-w-2xl flex-col gap-1.5">
            <Eyebrow>{hariTanggalIndonesia(todayIsoWib())}</Eyebrow>
            <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em] text-fg">Dashboard</h1>
            <p className="text-[14px] text-fg-muted">Ringkasan kehadiran hari ini dan tindakan yang perlu diselesaikan.</p>
          </div>
          <Link prefetch={false} href="/kegiatan/baru" className={cn(buttonVariants(), "min-h-[44px] w-fit")} data-testid="dashboard-new-activity">
            <CalendarPlus aria-hidden="true" /> Buat Kegiatan
          </Link>
        </div>
      </section>

      <section aria-labelledby="dash-kpi">
        <h2 id="dash-kpi" className="sr-only">
          Ringkasan
        </h2>
        <ul className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4" data-testid="dashboard-kpi">
          {kpis.map((k) => (
            <li key={k.label}>
              <Link prefetch={false}
                href={k.href}
                className="glass group flex h-full min-h-[96px] items-start gap-3.5 rounded-[var(--radius-card)] px-4 py-4 transition-[border-color,box-shadow] hover:border-accent/60 hover:shadow-[0_10px_26px_-18px_var(--glow-gold)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                data-testid={k.testId}
                title={k.hint}
              >
                <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-[12px] border border-accent/40 bg-surface text-accent-fg">
                  <k.icon className="size-5" strokeWidth={1.6} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[13px] font-medium text-fg-muted">{k.label}</span>
                  <span className="mt-0.5 flex items-baseline gap-1.5">
                    <span className="tabular text-[26px] font-semibold leading-none text-fg">{nf.format(k.value)}</span>
                    <span className="text-[12px] text-fg-muted">{k.unit}</span>
                  </span>
                  <span className="mt-1 text-[12px] leading-snug text-fg-muted">{k.hint}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card data-testid="dashboard-today">
            <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex flex-col gap-1">
                <CardTitle>Hari ini &amp; sedang berlangsung</CardTitle>
                <CardDescription>Data saat halaman dimuat. Pembaruan otomatis tersedia di Monitoring.</CardDescription>
              </div>
              <Link href="/monitoring" className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "min-h-[40px] w-fit")}>
                <Activity aria-hidden="true" /> Buka Monitoring
              </Link>
            </CardHeader>
            <CardContent className="pt-2">
              {d.today.length ? (
                <ul className="divide-y divide-glass-line overflow-hidden rounded-[14px] border border-glass-line bg-surface/50">
                  {d.today.map((a) => (
                    <ActivityRow key={a.id} a={a} showProgress />
                  ))}
                </ul>
              ) : (
                <EmptyState
                  icon={CalendarRange}
                  title="Tidak ada kegiatan hari ini"
                  description={d.upcoming.length ? "Lihat kegiatan mendatang di bawah, atau buat kegiatan baru." : "Buat kegiatan baru untuk mulai mencatat kehadiran."}
                  action={
                    <Link prefetch={false} href="/kegiatan/baru" className={cn(buttonVariants({ size: "sm" }), "min-h-[40px]")}>
                      <CalendarPlus aria-hidden="true" /> Buat Kegiatan
                    </Link>
                  }
                />
              )}
            </CardContent>
          </Card>

          <Card data-testid="dashboard-upcoming">
            <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex flex-col gap-1">
                <CardTitle>Kegiatan mendatang</CardTitle>
                <CardDescription>Terurut dari tanggal terdekat.</CardDescription>
              </div>
              <Link prefetch={false} href="/kegiatan?status=TERJADWAL" className="inline-flex min-h-[40px] w-fit items-center gap-1 text-[13px] font-medium text-accent-fg underline-offset-2 hover:underline">
                Semua kegiatan terjadwal <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </CardHeader>
            <CardContent className="pt-2">
              {d.upcoming.length ? (
                <ul className="divide-y divide-glass-line overflow-hidden rounded-[14px] border border-glass-line bg-surface/50">
                  {d.upcoming.map((a) => (
                    <ActivityRow key={a.id} a={a} showProgress={false} />
                  ))}
                </ul>
              ) : (
                <p className="rounded-[14px] border border-glass-line bg-surface/50 px-4 py-4 text-[13.5px] text-fg-muted">Belum ada kegiatan terjadwal.</p>
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="h-fit" data-testid="dashboard-quick">
          <CardHeader>
            <CardTitle>Akses cepat</CardTitle>
          </CardHeader>
          <CardContent className="pt-1">
            <ul className="flex flex-col gap-2">
              {quick.map((q) => (
                <li key={q.label}>
                  <Link prefetch={false}
                    href={q.href}
                    className="group flex min-h-[52px] items-center gap-3 rounded-[12px] border border-glass-line bg-surface/60 px-3.5 py-2.5 transition-[border-color] hover:border-accent/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                  >
                    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-accent/35 bg-surface text-accent-fg">
                      <q.icon className="size-[18px]" strokeWidth={1.6} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-[14px] font-medium text-fg">{q.label}</span>
                      <span className="text-[12px] text-fg-muted">{q.desc}</span>
                    </span>
                    <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-fg-muted transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      {pocEnabled ? (
        <Card className="border-dashed !border-warning/50">
          <CardHeader>
            <CardTitle>Uji PDF — mode pengembangan</CardTitle>
            <CardDescription>Hanya tampil bila ENABLE_PDF_POC=1 (lingkungan pengembangan). Data sintetis, bukan bukti kehadiran.</CardDescription>
          </CardHeader>
          <CardContent>
            <PdfPocPanel />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
