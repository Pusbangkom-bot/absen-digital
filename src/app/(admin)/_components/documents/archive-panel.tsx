"use client";

import { Archive, ChevronDown, Download, FileText, History, Loader2 } from "lucide-react";
import * as React from "react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { useAdmin } from "../admin-context";
import { Notice, nf, tanggal } from "../activities/shared";
import { followPdfWorker } from "./pdf-worker-client";

type Doc = { id: string; kind: string; orientation: "portrait" | "landscape"; byteSize: number; pageCount: number; rowCount: number; signatureCount: number };
type Version = { id: string; versionNo: number; finalizedAt: string; reason: string; docCount: number; state: "BERLAKU" | "SEBELUMNYA" | "DIGANTIKAN"; documents: Doc[] };
export type ArchiveData = { status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL"; finalVersionNo: number | null; versions: Version[] };

const KIND: Record<string, string> = { PESERTA: "Daftar Hadir Peserta", PENGAJAR: "Daftar Hadir Pengajar", UMUM: "Daftar Hadir", SEMINAR_KIT: "Daftar Penerimaan Seminar Kit", CHECKIN: "Daftar Check-in" };
const STATE: Record<Version["state"], { label: string; tone: "gold" | "info" | "neutral" }> = { BERLAKU: { label: "Berlaku", tone: "gold" }, SEBELUMNYA: { label: "Arsip final sebelumnya", tone: "info" }, DIGANTIKAN: { label: "Digantikan", tone: "neutral" } };
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));
const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toLocaleString("id-ID", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fileName = (res: Response) => /filename="([A-Za-z0-9._-]{1,160})"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Arsip-Final.pdf";

/**
 * M7 — Arsip final (privat, berversi). Unduh Arsip = byte persis yang tersimpan (diverifikasi hash di server); tidak
 * ada pilihan yang merender ulang dokumen final. Versi lama tetap tersedia (tanpa tombol hapus).
 */
export function ArchivePanel({ activityId, data }: { activityId: string; data: ArchiveData }) {
  const { csrfToken } = useAdmin();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [showOld, setShowOld] = React.useState(false);
  const ids = React.useId();
  const [latest, ...older] = data.versions;
  if (!latest) return null;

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

  const renderVersion = (v: Version, primary: boolean) => (
    <div key={v.id} className="flex flex-col gap-3" data-testid={`archive-version-${v.versionNo}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[14px] font-semibold text-fg">Arsip final · Versi {v.versionNo}</h3>
        <Badge tone={STATE[v.state].tone}>{STATE[v.state].label}</Badge>
        <span className="text-[12px] text-fg-muted">
          Difinalisasi {tanggalWib(v.finalizedAt)} · {nf.format(v.docCount)} dokumen
        </span>
      </div>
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
    </div>
  );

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
            {data.status === "FINAL"
              ? "Berkas arsip tersimpan privat dan tidak berubah. Unduhan mengambil berkas yang sama persis."
              : "Kegiatan dibuka kembali. Arsip lama tetap tersimpan; PDF di atas dibentuk dari data terbaru dan belum merupakan arsip final."}
          </p>
        </div>
      </div>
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
      <p className="text-[12px] text-fg-muted">Berkas berisi data pribadi dan tanda tangan. Simpan dan bagikan sesuai ketentuan instansi.</p>
    </section>
  );
}
