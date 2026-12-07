"use client";

import { Archive, ChevronDown, Download, FileText, History, Loader2, Printer } from "lucide-react";
import * as React from "react";
import type { PdfEngine } from "@/shared/config/deploy-target";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { useAdmin } from "../admin-context";
import { Notice, nf, tanggal } from "../activities/shared";
import { followPdfWorker } from "./pdf-worker-client";

type Doc = { id: string; kind: string; orientation: "portrait" | "landscape"; byteSize: number; pageCount: number; rowCount: number; signatureCount: number };
type SnapshotDoc = { kind: string; sectionCount: number; rowCount: number; signatureCount: number };
type FormSummary = { formType: string; label: string; expected: number; filled: number; others: number; sessions: number };
type SnapshotSummary = { participants: number; teachers: number; speakers?: number; sessions: number; activeRecords: number; voidedRecords: number; forms: FormSummary[] };
type Version = {
  id: string;
  versionNo: number;
  finalizedAt: string;
  reason: string;
  docCount: number;
  state: "BERLAKU" | "SEBELUMNYA" | "DIGANTIKAN";
  archiveMode?: "binary" | "snapshot";
  templateVersion?: string | null;
  summary?: SnapshotSummary | null;
  documents: Doc[];
  snapshotDocuments?: SnapshotDoc[];
};
export type ArchiveData = {
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  finalVersionNo: number | null;
  pdfEngine?: PdfEngine;
  versions: Version[];
};

const KIND: Record<string, string> = { PESERTA: "Daftar Hadir Peserta", PENGAJAR: "Daftar Hadir Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Daftar Hadir Narasumber", SEMINAR_KIT: "Daftar Penerimaan Seminar Kit", CHECKIN: "Daftar Check-in" };
const STATE: Record<Version["state"], { label: string; tone: "gold" | "info" | "neutral" }> = { BERLAKU: { label: "Berlaku", tone: "gold" }, SEBELUMNYA: { label: "Arsip final sebelumnya", tone: "info" }, DIGANTIKAN: { label: "Digantikan", tone: "neutral" } };
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));
const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toLocaleString("id-ID", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fileName = (res: Response) => /filename="([A-Za-z0-9._-]{1,160})"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Arsip-Final.pdf";

/**
 * M7 / M9.4 — Arsip final (privat, berversi).
 * - Versi snapshot (M9.4): menampilkan ringkasan kegiatan final & mencetak ulang dari snapshot immutable via browser print.
 * - Versi binary (legacy M7): mengunduh byte PDF persis yang tersimpan (diverifikasi hash di server).
 * Versi lama tetap tersedia (tanpa tombol hapus).
 */
export function ArchivePanel({ activityId, data }: { activityId: string; data: ArchiveData }) {
  const { csrfToken } = useAdmin();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [showOld, setShowOld] = React.useState(false);
  const [orientation, setOrientation] = React.useState<"portrait" | "landscape">("portrait");
  const ids = React.useId();
  const [latest, ...older] = data.versions;
  if (!latest) return null;

  const hasSnapshot = data.versions.some((v) => v.archiveMode === "snapshot");
  const printUnavailable = data.pdfEngine === "unavailable";

  async function download(doc: Doc) {
    if (busy) return;
    setBusy(doc.id);
    setError(null);
    try {
      const res = await followPdfWorker(await fetch(`/api/admin/activities/${activityId}/arsip/${doc.id}`, { credentials: "same-origin", headers: { "X-CSRF-Token": csrfToken } }));
      if (!res.ok || res.headers.get("content-type") !== "application/pdf") {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(j?.error?.message ?? "Arsip gagal diunduh.");
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName(res);
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      setError("Tidak dapat terhubung ke server. Coba lagi.");
    } finally {
      setBusy(null);
    }
  }

  const snapshotPrintHref = (versionId: string, kind: string) =>
    `/cetak/dokumen?sumber=arsip&kegiatan=${activityId}&versi=${versionId}&jenis=${kind}&orientasi=${orientation}&kembali=${encodeURIComponent(`/kegiatan/${activityId}?tab=dokumen`)}`;

  const renderVersion = (v: Version, primary: boolean) => {
    const isSnap = v.archiveMode === "snapshot";
    return (
      <div key={v.id} className="flex flex-col gap-3" data-testid={`archive-version-${v.versionNo}`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[14px] font-semibold text-fg">Arsip final · Versi {v.versionNo}</h3>
          <Badge tone={STATE[v.state].tone}>{STATE[v.state].label}</Badge>
          {isSnap ? (
            <Badge tone="info" data-testid={`archive-mode-snapshot-v${v.versionNo}`}>
              Arsip Snapshot
            </Badge>
          ) : hasSnapshot || data.pdfEngine === "browser-print" ? (
            <Badge tone="neutral" data-testid={`archive-mode-binary-v${v.versionNo}`}>
              Arsip PDF Legacy
            </Badge>
          ) : null}
          <span className="text-[12px] text-fg-muted">
            Difinalisasi {tanggalWib(v.finalizedAt)} · {nf.format(v.docCount)} {isSnap ? "jenis dokumen" : "dokumen"}
          </span>
        </div>

        {isSnap && v.summary ? (
          <div className="grid gap-2 rounded-[12px] border border-glass-line bg-surface/40 px-3.5 py-3 text-[12.5px]" data-testid={`archive-summary-v${v.versionNo}`}>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-fg">
              <span>
                Peserta: <strong className="tabular">{nf.format(v.summary.participants)}</strong>
              </span>
              {v.summary.teachers > 0 ? (
                <span>
                  Pengajar: <strong className="tabular">{nf.format(v.summary.teachers)}</strong>
                </span>
              ) : null}
              {(v.summary.speakers ?? 0) > 0 ? (
                <span>
                  Narasumber: <strong className="tabular">{nf.format(v.summary.speakers ?? 0)}</strong>
                </span>
              ) : null}
              <span>
                Sesi aktif: <strong className="tabular">{nf.format(v.summary.sessions)}</strong>
              </span>
              <span>
                Catatan aktif: <strong className="tabular">{nf.format(v.summary.activeRecords)}</strong>
              </span>
              {v.summary.voidedRecords > 0 ? (
                <span className="text-fg-muted">
                  Dibatalkan: <strong className="tabular">{nf.format(v.summary.voidedRecords)}</strong>
                </span>
              ) : null}
            </div>
            {v.reason ? <p className="text-[12px] text-fg-muted">Alasan finalisasi: {v.reason}</p> : null}
          </div>
        ) : null}

        {isSnap ? (
          <ul className="flex flex-col divide-y divide-glass-line overflow-hidden rounded-[14px] border border-glass-line bg-surface/50" aria-label={`Dokumen arsip snapshot versi ${v.versionNo}`}>
            {(v.snapshotDocuments ?? []).map((d) => (
              <li key={d.kind} className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-testid={`archive-snap-${d.kind}-v${v.versionNo}`}>
                <div className="flex min-w-0 items-start gap-3">
                  <FileText className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium text-fg">
                      {KIND[d.kind] ?? d.kind} <span className="font-normal text-fg-muted">· A4 {orientation === "portrait" ? "Portrait" : "Landscape"}</span>
                    </p>
                    <p className="tabular text-[12px] text-fg-muted">
                      {nf.format(d.sectionCount)} bagian · {nf.format(d.rowCount)} baris · {nf.format(d.signatureCount)} tanda tangan
                    </p>
                  </div>
                </div>
                {printUnavailable ? (
                  <Button type="button" variant="secondary" size="sm" className="sm:min-w-[164px]" disabled data-testid={`archive-print-${d.kind}-v${v.versionNo}`}>
                    <Printer aria-hidden="true" /> Cetak Nonaktif
                  </Button>
                ) : (
                  <a
                    href={snapshotPrintHref(v.id, d.kind)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn(buttonVariants({ variant: primary ? "primary" : "secondary", size: "sm" }), "sm:min-w-[164px]")}
                    aria-label={`Cetak atau simpan PDF arsip ${KIND[d.kind] ?? d.kind} ${orientation === "portrait" ? "Portrait" : "Landscape"} versi ${v.versionNo} (buka di tab baru)`}
                    data-testid={`archive-print-${d.kind}-v${v.versionNo}`}
                  >
                    <Printer aria-hidden="true" /> Cetak / Simpan PDF
                  </a>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <ul className="flex flex-col divide-y divide-glass-line overflow-hidden rounded-[14px] border border-glass-line bg-surface/50" aria-label={`Dokumen arsip versi ${v.versionNo}`}>
            {v.documents.map((d) => (
              <li key={d.id} className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-testid={`archive-doc-${d.kind}-${d.orientation}-v${v.versionNo}`}>
                <div className="flex min-w-0 items-start gap-3">
                  <FileText className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium text-fg">
                      {KIND[d.kind] ?? d.kind} <span className="font-normal text-fg-muted">· A4 {d.orientation === "portrait" ? "Portrait" : "Landscape"}</span>
                    </p>
                    <p className="tabular text-[12px] text-fg-muted">
                      {nf.format(d.pageCount)} halaman · {size(d.byteSize)} · {nf.format(d.signatureCount)} tanda tangan
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant={primary ? "primary" : "secondary"}
                  size="sm"
                  className="sm:min-w-[136px]"
                  onClick={() => void download(d)}
                  loading={busy === d.id}
                  loadingLabel="Mengunduh…"
                  aria-label={`Unduh arsip ${KIND[d.kind] ?? d.kind} ${d.orientation === "portrait" ? "Portrait" : "Landscape"} versi ${v.versionNo}`}
                  data-testid={`archive-download-${d.kind}-${d.orientation}-v${v.versionNo}`}
                >
                  {busy === d.id ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />} Unduh Arsip
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  return (
    <section className="glass relative flex flex-col gap-4 overflow-hidden rounded-[var(--radius-card)] p-4 sm:p-5" aria-labelledby={`${ids}-t`} data-testid="archive-panel">
      <div aria-hidden="true" className="hairline-gold absolute inset-x-0 top-0 h-px opacity-60" />
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-[12px] border border-accent/35 bg-accent-soft text-accent-soft-fg" aria-hidden="true">
          <Archive className="size-5" strokeWidth={1.75} />
        </span>
        <div>
          <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
            {data.status === "FINAL" ? "Arsip final" : "Arsip final sebelumnya"}
          </h2>
          <p className="text-[12.5px] text-fg-muted">
            {hasSnapshot
              ? data.status === "FINAL"
                ? "Arsip menyimpan snapshot data kegiatan final yang immutable (tidak terpengaruh perubahan Master Data Pegawai). Gunakan Cetak / Simpan PDF untuk mencetak ulang."
                : "Kegiatan dibuka kembali. Arsip snapshot lama tetap immutable; dokumen di atas dibentuk dari data terbaru dan belum merupakan arsip final."
              : data.status === "FINAL"
                ? "Berkas arsip tersimpan privat dan tidak berubah. Unduhan mengambil berkas yang sama persis."
                : "Kegiatan dibuka kembali. Arsip lama tetap tersimpan; PDF di atas dibentuk dari data terbaru dan belum merupakan arsip final."}
          </p>
        </div>
      </div>

      {hasSnapshot && printUnavailable ? (
        <Notice tone="info" title="Pencetakan PDF sementara dinonaktifkan (mode unavailable)" testId="archive-engine-unavailable">
          Metadata, ringkasan, riwayat versi, dan snapshot arsip historis tetap utuh dan dapat dibaca. Aktifkan kembali mode browser-print untuk mencetak ulang.
        </Notice>
      ) : null}
      {hasSnapshot ? (
        <fieldset className="flex flex-wrap items-center gap-3">
          <legend className="sr-only">Orientasi cetak arsip</legend>
          <span className="text-[12.5px] font-medium text-fg">Orientasi cetak ulang A4:</span>
          <div role="radiogroup" aria-label="Orientasi cetak ulang A4" className="inline-flex rounded-[10px] border border-glass-line bg-surface/60 p-0.5" data-testid="archive-orientation">
            {(["portrait", "landscape"] as const).map((o) => (
              <label
                key={o}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center rounded-[8px] px-3 text-[12.5px] font-medium",
                  orientation === o ? "bg-primary text-primary-fg" : "text-fg-muted hover:text-fg",
                )}
              >
                <input type="radio" name={`${ids}-orient`} value={o} checked={orientation === o} onChange={() => setOrientation(o)} className="sr-only" data-testid={`archive-orient-${o}`} />
                {o === "portrait" ? "Portrait" : "Landscape"}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {renderVersion(latest, data.status === "FINAL")}
      {older.length ? (
        <div className="flex flex-col gap-3">
          <button type="button" className="inline-flex w-fit items-center gap-1.5 text-[13px] font-medium text-accent-fg underline-offset-2 hover:underline" aria-expanded={showOld} onClick={() => setShowOld((x) => !x)} data-testid="archive-history-toggle">
            <History className="size-4" aria-hidden="true" /> Riwayat versi ({nf.format(older.length)})
            <ChevronDown className={cn("size-4 transition-transform", showOld && "rotate-180")} aria-hidden="true" />
          </button>
          {showOld ? older.map((v) => renderVersion(v, false)) : null}
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <p className="text-[12px] text-fg-muted">
        {hasSnapshot
          ? "Untuk menyimpan PDF hasil cetak ulang, pilih Save as PDF / Simpan sebagai PDF pada dialog cetak browser atau perangkat Anda. Dokumen berisi data pribadi dan tanda tangan — simpan sesuai ketentuan instansi."
          : "Berkas berisi data pribadi dan tanda tangan. Simpan dan bagikan sesuai ketentuan instansi."}
      </p>
    </section>
  );
}
