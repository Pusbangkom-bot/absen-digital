"use client";

import { AlertTriangle, BedDouble, CheckCircle2, Download, FileText, Info, Loader2, PackageCheck, Printer, RotateCcw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import type { PdfEngine } from "@/shared/config/deploy-target";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { useAdmin, useAdminApi } from "../admin-context";
import { Notice, nf } from "../activities/shared";
import { ArchivePanel, type ArchiveData } from "./archive-panel";
import { followPdfWorker } from "./pdf-worker-client";

type Kind = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER" | "SEMINAR_KIT" | "CHECKIN";
type Orientation = "portrait" | "landscape";
type CatalogItem = { kind: Kind; label: string; sections: number; sessions: number; available: boolean; unavailableReason: string | null; unassignedSessions: number; window?: { date: string; endDate: string; start: string; end: string } | null };
type Catalog = { activity: { id: string; name: string; kind: "PELATIHAN" | "NONPELATIHAN"; status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL"; mode: "SEKALI" | "HARIAN" | null; cleared: boolean }; pdfEngine?: PdfEngine; items: CatalogItem[]; cancelledSessions: number };
/** Tombol Hapus: destructive outline (pola tombol Hapus pada Detail Monitoring). */
const DANGER_OUTLINE = "border-danger/45 text-danger hover:border-danger hover:bg-danger-soft";
type DlState = { phase: "idle" } | { phase: "loading" } | { phase: "ready"; fileName: string } | { phase: "error"; message: string };

function describe(item: CatalogItem, c: Catalog): { grouping: string; note: string } {
  if (item.kind === "PESERTA") return { grouping: `Per sesi mata pelatihan · ${nf.format(item.sections)} sesi`, note: "Termasuk peserta terdaftar yang belum mengisi." };
  if (item.kind === "SEMINAR_KIT") return { grouping: "Satu daftar · judul DAFTAR PENERIMAAN SEMINAR KIT", note: "Checklist sesuai versi yang ditandatangani; peserta yang belum mengisi tercantum tanpa tanda tangan." };
  if (item.kind === "CHECKIN") return { grouping: "Satu daftar · judul DAFTAR CHECK-IN", note: "Termasuk baris Lokasi; peserta yang belum check-in tercantum tanpa tanda tangan." };
  if (item.kind === "PENGAJAR") return { grouping: `Per hari pelaksanaan · ${nf.format(item.sections)} hari`, note: "Satu baris setiap penugasan mengajar." };
  if (item.kind === "NARASUMBER") {
    const mode = c.activity.mode === "HARIAN" ? `Harian · ${nf.format(item.sections)} bagian` : "Sekali untuk seluruh kegiatan";
    return { grouping: mode, note: "Narasumber terdaftar; kolom tanda tangan kosong bagi yang belum mengisi." };
  }
  const mode = c.activity.mode === "HARIAN" ? `Harian · ${nf.format(item.sections)} bagian` : "Sekali untuk seluruh kegiatan";
  return { grouping: mode, note: "Peserta terdaftar, lalu pengisi tambahan pada sesi yang diisinya." };
}

/** Nama berkas dari Content-Disposition (server menjamin ASCII aman). */
function fileNameOf(res: Response): string {
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="([A-Za-z0-9._-]{1,160})"/.exec(cd);
  return m?.[1] ?? "Daftar-Hadir.pdf";
}

/** Ilustrasi statis orientasi kertas (bukan pratinjau dokumen). */
function PaperIcon({ landscape }: { landscape: boolean }) {
  return (
    <span aria-hidden="true" className={cn("inline-block shrink-0 rounded-[3px] border-[1.5px] border-current", landscape ? "h-3.5 w-5" : "h-5 w-3.5")}>
      <span className="mx-auto mt-[3px] block h-px w-2/3 bg-current opacity-70" />
    </span>
  );
}

/**
 * Tab Dokumen (Activity Workspace) — unduh PDF daftar hadir dinamis. Satu komponen/layanan untuk semua jenis.
 * Tidak ada pratinjau/thumbnail, tidak ada gambar tanda tangan di UI, tidak ada auto-download/print.
 */
export function DocumentPanel({ activityId, onDeleteActivity }: { activityId: string; onGoTab?: (tab: "monitoring") => void; onDeleteActivity?: () => void }) {
  const api = useAdminApi();
  const { csrfToken } = useAdmin();
  const router = useRouter();
  const [catalog, setCatalog] = React.useState<Catalog | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  const [orientation, setOrientation] = React.useState<Orientation>("portrait");
  const [dl, setDl] = React.useState<Partial<Record<Kind, DlState>>>({});
  const inflight = React.useRef(new Set<Kind>());
  const ids = React.useId();
  const [archive, setArchive] = React.useState<ArchiveData | null>(null);

  React.useEffect(() => {
    let alive = true;
    void api<Catalog>(`/api/admin/activities/${activityId}/documents`).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setCatalog(r.data);
        setLoadError(null);
      } else setLoadError(r.message);
    });
    void api<ArchiveData>(`/api/admin/activities/${activityId}/arsip`).then((r) => {
      if (alive && r.ok) setArchive(r.data);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, tick]);


  async function download(kind: Kind) {
    if (inflight.current.has(kind)) return; // cegah permintaan ganda tak disengaja
    inflight.current.add(kind);
    setDl((x) => ({ ...x, [kind]: { phase: "loading" } }));
    try {
      let res: Response;
      try {
        res = await followPdfWorker(
          await fetch(`/api/admin/activities/${activityId}/documents`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
            body: JSON.stringify({ kind, orientation }),
          }),
        );
      } catch {
        setDl((x) => ({ ...x, [kind]: { phase: "error", message: "Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi." } }));
        return;
      }
      if (res.status === 401) {
        router.replace("/masuk?alasan=sesi-berakhir");
        return;
      }
      if (!res.ok || res.headers.get("content-type") !== "application/pdf") {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setDl((x) => ({ ...x, [kind]: { phase: "error", message: j?.error?.message ?? "Dokumen PDF gagal dibuat. Silakan coba lagi." } }));
        return;
      }
      const blob = await res.blob();
      const fileName = fileNameOf(res);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setDl((x) => ({ ...x, [kind]: { phase: "ready", fileName } }));
    } finally {
      inflight.current.delete(kind);
    }
  }

  const finalNow = catalog?.activity.status === "FINAL";
  const browserPrint = catalog?.pdfEngine === "browser-print";
  const printHref = (kind: Kind) =>
    `/cetak/dokumen?sumber=kegiatan&kegiatan=${activityId}&jenis=${kind}&orientasi=${orientation}&kembali=${encodeURIComponent(`/kegiatan/${activityId}?tab=dokumen`)}`;
  return (
    <div className="flex flex-col gap-5">
    {finalNow && archive ? <ArchivePanel activityId={activityId} data={archive} /> : null}
    {finalNow ? null : (
    <section className="glass relative overflow-hidden rounded-[var(--radius-card)]" aria-labelledby={`${ids}-t`} data-testid="document-panel">
      <div className="flex flex-col gap-1 border-b border-glass-line p-4 sm:p-5">
        <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
          Dokumen daftar hadir
        </h2>
        <p className="text-[12.5px] text-fg-muted">
          {browserPrint
            ? "Halaman cetak disiapkan dari data kehadiran terkini. Dokumen ini belum merupakan arsip final dan masih dapat berubah sebelum finalisasi."
            : "PDF dibentuk dari data saat permintaan unduh. Dokumen ini belum merupakan arsip final."}
        </p>
      </div>

      {loadError ? (
        <div className="p-4 sm:p-5">
          <Notice tone="danger" title="Informasi dokumen gagal dimuat">
            {loadError}{" "}
            <button type="button" className="font-medium underline underline-offset-2" onClick={() => setTick((x) => x + 1)}>
              Coba lagi
            </button>
          </Notice>
        </div>
      ) : null}

      {!catalog && !loadError ? (
        <div className="flex flex-col gap-3 p-4 sm:p-5" aria-busy="true">
          <span className="sr-only">Memuat informasi dokumen…</span>
          <div className="h-10 rounded-[12px] bg-surface-muted/70 motion-safe:animate-pulse" />
          <div className="h-28 rounded-[14px] bg-surface-muted/70 motion-safe:animate-pulse" />
        </div>
      ) : null}

      {catalog ? (
        <div className="flex flex-col gap-4 p-4 sm:p-5">
          <fieldset className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <legend className="mb-2 text-[13px] font-medium text-fg sm:float-left sm:mb-0 sm:mr-2">Orientasi kertas A4</legend>
            <div role="radiogroup" aria-label="Orientasi kertas A4" className="inline-flex w-fit rounded-[12px] border border-glass-line bg-surface/60 p-1" data-testid="doc-orientation">
              {(["portrait", "landscape"] as const).map((o) => (
                <label
                  key={o}
                  className={cn(
                    "inline-flex h-9 cursor-pointer items-center gap-2 rounded-[9px] px-3.5 text-[13px] font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-focus",
                    orientation === o ? "bg-primary text-primary-fg" : "text-fg-muted hover:text-fg",
                  )}
                >
                  <input type="radio" name={`${ids}-orient`} value={o} checked={orientation === o} onChange={() => setOrientation(o)} className="sr-only" data-testid={`doc-orientation-${o}`} />
                  <PaperIcon landscape={o === "landscape"} />
                  {o === "portrait" ? "Portrait" : "Landscape"}
                </label>
              ))}
            </div>
            <span className="text-[12px] text-fg-muted">
              {browserPrint ? "Berlaku untuk halaman cetak berikutnya; bawaan Portrait." : "Berlaku untuk unduhan berikutnya; bawaan Portrait."}
            </span>
          </fieldset>

          {catalog.cancelledSessions ? (
            <p className="flex items-start gap-1.5 text-[12px] text-fg-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> {nf.format(catalog.cancelledSessions)} sesi dibatalkan tidak dicetak.
            </p>
          ) : null}


          <ul className="flex flex-col divide-y divide-glass-line overflow-hidden rounded-[14px] border border-glass-line bg-surface/50" aria-label="Jenis dokumen">
            {catalog.items.map((item) => {
              const d = describe(item, catalog);
              const st = dl[item.kind] ?? { phase: "idle" };
              const loading = st.phase === "loading";
              return (
                <li key={item.kind} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-5" data-testid={`doc-card-${item.kind}`}>
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-[12px] border border-accent/35 bg-accent-soft text-accent-soft-fg" aria-hidden="true">
                      {item.kind === "SEMINAR_KIT" ? <PackageCheck className="size-5" strokeWidth={1.75} /> : item.kind === "CHECKIN" ? <BedDouble className="size-5" strokeWidth={1.75} /> : <FileText className="size-5" strokeWidth={1.75} />}
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <h3 className="text-[14px] font-semibold text-fg">{item.label}</h3>
                      <p className="tabular text-[12.5px] text-fg">{item.available ? d.grouping : "—"}</p>
                      <p className="text-[12px] text-fg-muted">{item.available ? d.note : item.unavailableReason}</p>
                      {item.available && item.unassignedSessions > 0 ? (
                        <p className="mt-1 flex items-start gap-1.5 text-[12px] text-fg">
                          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                          {nf.format(item.unassignedSessions)} sesi belum memiliki pengajar dan tidak tercantum.
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-col items-stretch gap-1.5 sm:items-end">
                    <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
                    {browserPrint ? (
                      item.available ? (
                        <a
                          href={printHref(item.kind)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={cn(buttonVariants({ variant: "primary", size: "sm" }), "sm:min-w-[164px]")}
                          aria-label={`Cetak atau simpan PDF ${item.label}, ${orientation === "portrait" ? "Portrait" : "Landscape"} (buka di tab baru)`}
                          data-testid={`doc-print-${item.kind}`}
                        >
                          <Printer aria-hidden="true" /> Cetak / Simpan PDF
                        </a>
                      ) : (
                        <Button type="button" variant="primary" size="sm" className="sm:min-w-[164px]" disabled data-testid={`doc-print-${item.kind}`}>
                          <Printer aria-hidden="true" /> Cetak / Simpan PDF
                        </Button>
                      )
                    ) : (
                      <Button
                        type="button"
                        variant={st.phase === "error" ? "secondary" : "primary"}
                        size="sm"
                        className="sm:min-w-[124px]"
                        disabled={!item.available}
                        loading={loading}
                        loadingLabel="Menyiapkan PDF…"
                        onClick={() => void download(item.kind)}
                        aria-label={`${st.phase === "error" ? "Coba lagi unduh" : "Unduh PDF"} ${item.label}, ${orientation === "portrait" ? "Portrait" : "Landscape"}`}
                        data-testid={`doc-download-${item.kind}`}
                      >
                        {st.phase === "error" ? <RotateCcw aria-hidden="true" /> : <Download aria-hidden="true" />}
                        {st.phase === "error" ? "Coba lagi" : "Unduh PDF"}
                      </Button>
                    )}
                    </div>
                    {!browserPrint ? (
                      <p className="min-h-[18px] text-[12px] sm:text-right" role="status" aria-live="polite" data-testid={`doc-status-${item.kind}`}>
                        {loading ? (
                          <span className="inline-flex items-center gap-1.5 text-fg-muted">
                            <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" /> Menyiapkan PDF…
                          </span>
                        ) : st.phase === "ready" ? (
                          <span className="inline-flex items-center gap-1.5 text-fg-muted">
                            <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" /> PDF siap diunduh
                          </span>
                        ) : st.phase === "error" ? (
                          <span className="text-danger">{st.message}</span>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {onDeleteActivity && catalog.activity.status !== "FINAL" ? (
            <div className="flex flex-col gap-3 rounded-[14px] border border-glass-line bg-surface/40 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid="doc-delete-section">
              <div className="flex min-w-0 items-start gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-[11px] border border-danger/30 bg-danger-soft text-danger" aria-hidden="true">
                  <Trash2 className="size-[18px]" strokeWidth={1.75} />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-[13.5px] font-semibold text-fg">Tidak memerlukan kegiatan ini lagi?</p>
                  <p className="text-[12px] text-fg-muted">Hapus Kegiatan menghapus seluruh kegiatan (semua daftar hadir dan QR), bukan satu dokumen. Riwayat tanda tangan yang dibatalkan dan arsip final tetap tersimpan.</p>
                </div>
              </div>
              <Button type="button" variant="secondary" size="sm" className={`shrink-0 ${DANGER_OUTLINE}`} onClick={onDeleteActivity} data-testid="doc-delete-activity">
                <Trash2 aria-hidden="true" /> Hapus Kegiatan…
              </Button>
            </div>
          ) : null}

          <p className="text-[12px] text-fg-muted">
            {browserPrint
              ? "Untuk menyimpan berkas PDF, pilih Save as PDF / Simpan sebagai PDF pada dialog cetak browser atau perangkat Anda. Dokumen berisi data pribadi dan tanda tangan peserta — simpan dan bagikan sesuai ketentuan instansi. Arsip final (snapshot terkunci) dibuat saat kegiatan difinalisasi."
              : "Unduh ulang PDF setelah ada perubahan (mis. tanda tangan dihapus) untuk mendapatkan daftar terbaru. Berkas berisi data pribadi dan tanda tangan peserta. Simpan dan bagikan sesuai ketentuan instansi. Arsip final dibuat saat kegiatan difinalisasi."}
          </p>
        </div>
      ) : null}
    </section>
    )}
    {!finalNow && archive && archive.versions.length ? <ArchivePanel activityId={activityId} data={archive} /> : null}
    </div>
  );
}
