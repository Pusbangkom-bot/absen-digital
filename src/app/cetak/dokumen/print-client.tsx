"use client";

import { AlertTriangle, ArrowLeft, CheckCircle2, Info, Loader2, Printer, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import type { DocumentKind, Orientation, PrintableRow, PrintableSection, PrintMeta, PrintSectionsResult, PrintSignatureItem, PrintSource } from "@/modules/documents/client";
import type { PdfEngine } from "@/shared/config/deploy-target";
import { cn } from "@/shared/ui/cn";

type Props = {
  csrfToken: string;
  engine: PdfEngine;
  source: PrintSource;
  activityId: string;
  versionId: string | null;
  kind: DocumentKind | null;
  orientation: Orientation;
  initialSection: string | null;
  backHref: string;
};

type LoadPhase =
  | { kind: "invalid"; message: string }
  | { kind: "loading-meta" }
  | { kind: "loading-sections"; done: number; total: number }
  | { kind: "loading-signatures"; done: number; total: number }
  | { kind: "verifying-assets" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

const SIGNATURE_BATCH = 120;
const SECTION_CHUNK_ROWS = 3_500;
const nf = new Intl.NumberFormat("id-ID");

function buildPrintUrl(p: {
  source: PrintSource;
  activityId: string;
  versionId: string | null;
  kind: DocumentKind;
  orientation: Orientation;
  section?: string | null;
  backHref?: string;
}): string {
  const qs = new URLSearchParams({
    sumber: p.source === "archive" ? "arsip" : "kegiatan",
    kegiatan: p.activityId,
    jenis: p.kind,
    orientasi: p.orientation,
  });
  if (p.source === "archive" && p.versionId) qs.set("versi", p.versionId);
  if (p.section) qs.set("bagian", p.section);
  if (p.backHref) qs.set("kembali", p.backHref);
  return `/cetak/dokumen?${qs.toString()}`;
}

function planSectionChunks(
  sections: PrintMeta["sections"],
  selectedKey: string,
): string[][] {
  const target = selectedKey === "all" ? sections : sections.filter((s) => s.key === selectedKey);
  if (!target.length) return [];
  const chunks: string[][] = [];
  let cur: string[] = [];
  let rows = 0;
  for (const s of target) {
    const n = Math.max(1, s.rowCount);
    if (cur.length > 0 && rows + n > SECTION_CHUNK_ROWS) {
      chunks.push(cur);
      cur = [];
      rows = 0;
    }
    cur.push(s.key);
    rows += n;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

function KitCell({ items }: { items: NonNullable<PrintableRow["kit"]> }) {
  if (!items.length) return <td className="l">-</td>;
  return (
    <td className="l kit">
      {items.map((item, idx) => (
        <div key={`${item.label}-${idx}`} className="ki">
          <svg className="cb" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="0.5" y="0.5" width="9" height="9" fill="#fff" stroke="#000" strokeWidth="1" />
            {item.checked ? <polyline points="2,5.2 4.2,7.4 8,2.6" fill="none" stroke="#000" strokeWidth="1.4" /> : null}
          </svg>
          <span>{item.label}</span>
        </div>
      ))}
    </td>
  );
}

function DocumentRowView({
  section,
  row,
  sig,
}: {
  section: PrintableSection;
  row: PrintableRow;
  sig: PrintSignatureItem | undefined;
}) {
  return (
    <tr>
      {section.columns.map((col) => {
        if (col.key === "no") {
          return (
            <td key={col.key} className="c">
              {row.no}
            </td>
          );
        }
        if (col.key === "ttd") {
          const v = sig?.viewBox;
          const style: React.CSSProperties | undefined =
            v && [v.top, v.right, v.bottom, v.left].every((n) => Number.isInteger(n) && n >= 0 && n < 10_000)
              ? ({ objectViewBox: `inset(${v.top}px ${v.right}px ${v.bottom}px ${v.left}px)` } as React.CSSProperties)
              : undefined;
          return (
            <td key={col.key} className="ttd">
              <div className="sig">
                {sig ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="ink" alt="" src={sig.dataUri} style={style} data-print-asset="1" />
                ) : null}
              </div>
            </td>
          );
        }
        if (col.key === "kit") {
          return <KitCell key={col.key} items={row.kit ?? []} />;
        }
        const value = row.cells[col.key] ?? "-";
        const nowrap = col.nowrap && (col.nowrapMaxChars === undefined || value.length <= col.nowrapMaxChars);
        const cls = [col.align === "center" ? "c" : "l", nowrap ? "nowrap" : ""].filter(Boolean).join(" ");
        return (
          <td key={col.key} className={cls}>
            {value}
          </td>
        );
      })}
    </tr>
  );
}

export function BrowserPrintClient({
  csrfToken,
  engine,
  source,
  activityId,
  versionId,
  kind,
  orientation,
  initialSection,
  backHref,
}: Props) {
  const router = useRouter();
  const [meta, setMeta] = React.useState<PrintMeta | null>(null);
  const [selectedSection, setSelectedSection] = React.useState<string>(initialSection ?? "all");
  const [sections, setSections] = React.useState<PrintableSection[]>([]);
  const [signatures, setSignatures] = React.useState<Record<string, PrintSignatureItem>>({});
  const [phase, setPhase] = React.useState<LoadPhase>(() => {
    if (engine === "unavailable") return { kind: "invalid", message: "Pencetakan dokumen tidak tersedia pada lingkungan ini (PDF_ENGINE=unavailable)." };
    if (!activityId || !kind) return { kind: "invalid", message: "Parameter dokumen cetak tidak lengkap atau tidak valid." };
    if (source === "archive" && !versionId) return { kind: "invalid", message: "Versi arsip tidak ditemukan." };
    return { kind: "loading-meta" };
  });
  const [reloadTick, setReloadTick] = React.useState(0);
  const [printOpened, setPrintOpened] = React.useState(false);
  const sheetRef = React.useRef<HTMLDivElement | null>(null);

  // Isolasi siklus hidup halaman cetak: pasang marker data-print-page saat aktif & bersihkan segera saat keluar.
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-print-page", "1");
    return () => {
      root.removeAttribute("data-print-page");
    };
  }, []);

  // Bersihkan data tanda tangan dari memori saat komponen dibongkar (tidak pernah masuk localStorage/cache persisten).
  React.useEffect(() => {
    return () => {
      setSignatures({});
    };
  }, []);

  // Langkah 1: muat metadata + kop + daftar bagian (ringan, audit tercatat di server).
  React.useEffect(() => {
    if (engine === "unavailable" || !activityId || !kind || (source === "archive" && !versionId)) return;
    const ac = new AbortController();
    let alive = true;

    async function run() {
      await Promise.resolve();
      if (!alive) return;
      setPhase({ kind: "loading-meta" });
      setMeta(null);
      setSections([]);
      setSignatures({});
      setPrintOpened(false);

      const qs = new URLSearchParams({ mode: "meta", source, kind: kind!, orientation });
      if (source === "archive" && versionId) qs.set("versionId", versionId);
      let res: Response;
      try {
        res = await fetch(`/api/admin/activities/${activityId}/print?${qs.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: ac.signal,
        });
      } catch {
        if (alive && !ac.signal.aborted) setPhase({ kind: "error", message: "Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi." });
        return;
      }
      if (!alive) return;
      if (res.status === 401) {
        router.replace("/masuk?alasan=sesi-berakhir");
        return;
      }
      const json = (await res.json().catch(() => null)) as (PrintMeta & { error?: { message?: string } }) | null;
      if (!res.ok || !json || !Array.isArray(json.sections)) {
        setPhase({ kind: "error", message: json?.error?.message ?? "Dokumen cetak gagal dimuat." });
        return;
      }
      document.title = json.documentTitle;
      setMeta(json);
      // Dokumen sangat besar: default ke bagian pertama bila pengguna belum eksplisit memilih `all` atau bagian tertentu.
      if (initialSection && (initialSection === "all" || json.sections.some((s) => s.key === initialSection))) {
        setSelectedSection(initialSection);
      } else if (json.recommendSectionMode && json.sections.length > 1) {
        setSelectedSection(json.sections[0]!.key);
      } else {
        setSelectedSection("all");
      }
    }

    void run();
    return () => {
      alive = false;
      ac.abort();
    };
  }, [engine, source, activityId, versionId, kind, orientation, initialSection, reloadTick, router]);

  // Langkah 2 & 3: muat bagian secara terukur + batch tanda tangan terverifikasi.
  React.useEffect(() => {
    if (!meta || !kind) return;
    const ac = new AbortController();
    let alive = true;

    async function run() {
      await Promise.resolve();
      if (!alive) return;
      setSections([]);
      setSignatures({});
      setPrintOpened(false);

      const m = meta!;
      const chunks = planSectionChunks(m.sections, selectedSection);
      if (!chunks.length) {
        setPhase({ kind: "error", message: "Tidak ada bagian dokumen yang dapat dicetak." });
        return;
      }
      setPhase({ kind: "loading-sections", done: 0, total: chunks.length });
      const loadedSections: PrintableSection[] = [];
      const sigIdsSet = new Set<string>();

      for (let i = 0; i < chunks.length; i++) {
        const qs = new URLSearchParams({
          mode: "sections",
          source,
          kind: kind!,
          orientation,
          sections: chunks[i]!.join(","),
        });
        if (source === "archive" && versionId) qs.set("versionId", versionId);
        let res: Response;
        try {
          res = await fetch(`/api/admin/activities/${activityId}/print?${qs.toString()}`, {
            credentials: "same-origin",
            cache: "no-store",
            signal: ac.signal,
          });
        } catch {
          if (alive && !ac.signal.aborted) setPhase({ kind: "error", message: "Gagal memuat bagian dokumen. Coba lagi." });
          return;
        }
        if (!alive) return;
        if (res.status === 401) {
          router.replace("/masuk?alasan=sesi-berakhir");
          return;
        }
        const json = (await res.json().catch(() => null)) as (PrintSectionsResult & { error?: { message?: string } }) | null;
        if (!res.ok || !json || !Array.isArray(json.sections)) {
          setPhase({ kind: "error", message: json?.error?.message ?? "Gagal memuat isi tabel dokumen." });
          return;
        }
        for (const sec of json.sections) loadedSections.push(sec);
        for (const id of json.signatureRecordIds) sigIdsSet.add(id);
        setPhase({ kind: "loading-sections", done: i + 1, total: chunks.length });
      }

      const allSigIds = [...sigIdsSet];
      const sigMap: Record<string, PrintSignatureItem> = {};
      if (allSigIds.length > 0) {
        setPhase({ kind: "loading-signatures", done: 0, total: allSigIds.length });
        for (let i = 0; i < allSigIds.length; i += SIGNATURE_BATCH) {
          const batch = allSigIds.slice(i, i + SIGNATURE_BATCH);
          let res: Response;
          try {
            res = await fetch(`/api/admin/activities/${activityId}/print`, {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
              headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
              body: JSON.stringify({
                source,
                ...(source === "archive" && versionId ? { versionId } : {}),
                kind: kind!,
                recordIds: batch,
              }),
              signal: ac.signal,
            });
          } catch {
            if (alive && !ac.signal.aborted) setPhase({ kind: "error", message: "Gagal memuat gambar tanda tangan. Coba lagi." });
            return;
          }
          if (!alive) return;
          if (res.status === 401) {
            router.replace("/masuk?alasan=sesi-berakhir");
            return;
          }
          const json = (await res.json().catch(() => null)) as ({ items?: PrintSignatureItem[]; error?: { message?: string } }) | null;
          if (!res.ok || !json || !Array.isArray(json.items) || json.items.length !== batch.length) {
            setPhase({ kind: "error", message: json?.error?.message ?? "Sebagian gambar tanda tangan gagal diverifikasi. Pencetakan dibatalkan agar dokumen tidak kurang." });
            return;
          }
          for (const item of json.items) sigMap[item.recordId] = item;
          setPhase({ kind: "loading-signatures", done: Math.min(allSigIds.length, i + batch.length), total: allSigIds.length });
        }
      }

      if (!alive) return;
      setSections(loadedSections);
      setSignatures(sigMap);
      setPhase({ kind: "verifying-assets" });
    }

    void run();
    return () => {
      alive = false;
      ac.abort();
    };
  }, [meta, selectedSection, source, activityId, versionId, kind, orientation, csrfToken, router]);

  // Langkah 4: verifikasi font + decode seluruh gambar (kop & tanda tangan) sebelum tombol Cetak aktif.
  React.useEffect(() => {
    if (phase.kind !== "verifying-assets") return;
    let alive = true;
    async function verifyAssets() {
      try {
        if (typeof document !== "undefined") {
          // Pastikan stylesheet cetak same-origin (`/cetak/dokumen/style.css`) benar-benar termuat sebelum cetak.
          const targetCss = `/cetak/dokumen/style.css?orientasi=${orientation}`;
          const deadline = Date.now() + 8_000;
          while (Date.now() < deadline) {
            const loaded = Array.from(document.styleSheets).some((sh) => (sh.href ?? "").includes(targetCss));
            if (loaded) break;
            await new Promise<void>((r) => window.setTimeout(r, 40));
          }
          if (document.fonts?.ready) {
            await document.fonts.ready;
          }
        }
        // Tunggu satu frame agar seluruh <img> terpasang di DOM.
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        const root = sheetRef.current;
        if (!root) throw new Error("Lembar cetak tidak tersedia.");
        const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-print-asset="1"]'));
        if (imgs.length === 0) throw new Error("Aset kop surat belum dimuat.");
        await Promise.all(
          imgs.map(async (img) => {
            if (!img.complete) {
              await new Promise<void>((resolve, reject) => {
                img.addEventListener("load", () => resolve(), { once: true });
                img.addEventListener("error", () => reject(new Error("Gambar gagal dimuat.")), { once: true });
              });
            }
            if (typeof img.decode === "function") {
              await img.decode().catch(() => undefined);
            }
            if (img.naturalWidth === 0) throw new Error("Sebagian gambar dokumen rusak atau kosong.");
          }),
        );
        if (alive) setPhase({ kind: "ready" });
      } catch (err) {
        if (alive) {
          setPhase({
            kind: "error",
            message: err instanceof Error ? err.message : "Verifikasi aset cetak gagal. Silakan coba lagi.",
          });
        }
      }
    }
    void verifyAssets();
    return () => {
      alive = false;
    };
  }, [phase.kind, sections, signatures, orientation]);

  function handlePrint() {
    if (phase.kind !== "ready") return;
    setPrintOpened(true);
    window.print();
  }

  function handleCloseTab() {
    // Tutup tab cetak terisolasi secara aman; bila browser menahan window.close() (tab tunggal), kembali ke backHref.
    window.close();
    window.setTimeout(() => {
      if (!window.closed) router.push(backHref);
    }, 150);
  }

  function switchOrientation(next: Orientation) {
    if (!kind || !activityId || next === orientation) return;
    router.replace(
      buildPrintUrl({
        source,
        activityId,
        versionId,
        kind,
        orientation: next,
        section: selectedSection,
        backHref,
      }),
    );
  }

  const ready = phase.kind === "ready";
  const failed = phase.kind === "error" || phase.kind === "invalid";
  const loading = !ready && !failed;
  const loadedRows = sections.reduce((sum, s) => sum + s.rows.length, 0);
  const loadedSigs = Object.keys(signatures).length;

  return (
    <div className="print-page-shell" data-testid="browser-print-page">
      {/* Bilah kontrol layar (otomatis disembunyikan saat @media print) */}
      <header className="print-toolbar print:hidden" data-testid="print-toolbar">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCloseTab}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[12px] font-medium text-[#e2c58c] hover:bg-white/10"
                data-testid="print-close"
              >
                <X className="size-3.5" aria-hidden="true" /> Tutup Tab
              </button>
              <Link
                href={backHref}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[12px] font-medium text-slate-200 hover:bg-white/10"
                data-testid="print-back"
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" /> Kembali
              </Link>
              <span
                className={cn(
                  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                  source === "archive"
                    ? "border-[#c5a66d]/60 bg-[#c5a66d]/20 text-[#f3dfb6]"
                    : "border-white/20 bg-white/10 text-slate-200",
                )}
                data-testid="print-source-badge"
              >
                {source === "archive"
                  ? `Arsip Snapshot · Versi ${meta?.versionNo ?? "…"}`
                  : "Dokumen Aktif · Belum Final"}
              </span>
              <span className="text-[11.5px] text-slate-300">
                A4 {orientation === "portrait" ? "Portrait" : "Landscape"}
              </span>
            </div>
            <h1 className="truncate text-[16px] font-semibold text-white">
              {meta ? `${meta.kindLabel} — ${meta.activity.name}` : "Menyiapkan Halaman Cetak"}
            </h1>
            {meta ? (
              <p className="text-[12px] text-slate-300">
                {nf.format(sections.length)} dari {nf.format(meta.sections.length)} bagian ·{" "}
                {nf.format(loadedRows)} baris · {nf.format(loadedSigs)} tanda tangan
                {meta.source === "archive" ? " · Data terkunci dari snapshot final" : " · Data terkini saat dibuka"}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Pengalih orientasi */}
            {kind && activityId ? (
              <div
                role="group"
                aria-label="Orientasi cetak A4"
                className="inline-flex rounded-lg border border-white/15 bg-white/5 p-0.5 text-[12px]"
                data-testid="print-orientation-switch"
              >
                {(["portrait", "landscape"] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    onClick={() => switchOrientation(o)}
                    className={cn(
                      "rounded-md px-2.5 py-1.5 font-medium transition-colors",
                      orientation === o ? "bg-[#c5a66d] text-[#101d30]" : "text-slate-200 hover:bg-white/10",
                    )}
                    data-testid={`print-orient-${o}`}
                  >
                    {o === "portrait" ? "Portrait" : "Landscape"}
                  </button>
                ))}
              </div>
            ) : null}

            {/* Pemilih bagian bila dokumen multi-bagian */}
            {meta && meta.sections.length > 1 ? (
              <select
                aria-label="Pilih bagian cetak"
                value={selectedSection}
                onChange={(e) => setSelectedSection(e.target.value)}
                className="h-9 max-w-[260px] rounded-lg border border-white/20 bg-[#1c2d46] px-2.5 text-[12px] text-white"
                data-testid="print-section-select"
              >
                <option value="all">
                  Semua Bagian ({nf.format(meta.sections.length)} bagian · {nf.format(meta.totalRows)} baris)
                </option>
                {meta.sections.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label} ({nf.format(s.rowCount)} baris)
                  </option>
                ))}
              </select>
            ) : null}

            {phase.kind === "error" ? (
              <button
                type="button"
                onClick={() => setReloadTick((x) => x + 1)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3.5 text-[13px] font-medium text-white hover:bg-white/20"
                data-testid="print-retry"
              >
                <RotateCcw className="size-4" aria-hidden="true" /> Muat Ulang
              </button>
            ) : null}

            <button
              type="button"
              disabled={!ready}
              onClick={handlePrint}
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-lg px-4 text-[13px] font-semibold transition-colors",
                ready
                  ? "bg-[#c5a66d] text-[#101d30] hover:bg-[#d6ba82]"
                  : "cursor-not-allowed bg-white/15 text-slate-400",
              )}
              data-testid="print-trigger"
            >
              {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Printer className="size-4" aria-hidden="true" />}
              Cetak / Simpan PDF
            </button>
          </div>
        </div>

        {/* Status persiapan / panduan Save as PDF */}
        <div className="print-status-banner mt-3 border-t border-white/10 pt-2.5 text-[12px]" role="status" aria-live="polite" data-testid="print-status">
          {phase.kind === "loading-meta" ? (
            <p className="flex items-center gap-2 text-slate-200">
              <Loader2 className="size-3.5 animate-spin text-[#c5a66d]" aria-hidden="true" /> Memuat metadata dokumen dan kop surat…
            </p>
          ) : phase.kind === "loading-sections" ? (
            <p className="flex items-center gap-2 text-slate-200">
              <Loader2 className="size-3.5 animate-spin text-[#c5a66d]" aria-hidden="true" /> Menyiapkan bagian dokumen ({nf.format(phase.done)} / {nf.format(phase.total)})…
            </p>
          ) : phase.kind === "loading-signatures" ? (
            <p className="flex items-center gap-2 text-slate-200">
              <Loader2 className="size-3.5 animate-spin text-[#c5a66d]" aria-hidden="true" /> Memverifikasi &amp; memuat tanda tangan ({nf.format(phase.done)} / {nf.format(phase.total)})…
            </p>
          ) : phase.kind === "verifying-assets" ? (
            <p className="flex items-center gap-2 text-slate-200">
              <Loader2 className="size-3.5 animate-spin text-[#c5a66d]" aria-hidden="true" /> Menyiapkan font, kop surat, dan gambar tanda tangan sebelum cetak…
            </p>
          ) : failed ? (
            <p className="flex items-center gap-2 text-red-300" data-testid="print-error">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" /> {phase.message}
            </p>
          ) : (
            <div className="flex flex-col gap-1 text-slate-200">
              <p className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>
                  Dokumen siap dicetak. Klik <strong>Cetak / Simpan PDF</strong> lalu pilih tujuan{" "}
                  <strong>Save as PDF / Simpan sebagai PDF</strong> pada dialog cetak browser Anda. Nonaktifkan opsi{" "}
                  <em>Headers and footers</em> agar tidak muncul teks tambahan di margin halaman.
                </span>
              </p>
              {printOpened ? (
                <p className="flex items-start gap-2 text-[#e2c58c]">
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Dialog cetak browser telah dibuka. Pastikan Anda menyelesaikan penyimpanan PDF pada perangkat Anda (browser tidak mengirim berkas hasil cetak kembali ke server).
                  </span>
                </p>
              ) : null}
              {meta?.recommendSectionMode ? (
                <p className="flex items-start gap-2 text-amber-300" data-testid="print-large-notice">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Dokumen ini berukuran besar ({nf.format(meta.totalRows)} baris pada {nf.format(meta.sections.length)} bagian). Untuk menjaga stabilitas memori perangkat, Anda disarankan mencetak per bagian menggunakan pemilih bagian di atas.
                  </span>
                </p>
              ) : null}
              {meta?.visualParity && meta.visualParity.notices.length > 0 ? (
                <div
                  role="status"
                  className="mt-1 flex flex-col gap-1 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-amber-200"
                  data-testid="print-visual-parity-notice"
                >
                  {meta.visualParity.notices.map((msg, idx) => (
                    <p key={idx} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span>{msg}</span>
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </header>

      {/* Filter tinta SVG (identik dengan html-template.ts) */}
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
        <filter id="ink" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -0.2126 -0.7152 -0.0722 1 0" />
        </filter>
      </svg>

      {/* Lembar dokumen cetak resmi */}
      {meta && sections.length > 0 && !failed ? (
        <div className="print-sheet-wrap">
          <main ref={sheetRef} className="print-sheet" data-testid="print-sheet" data-ready={ready ? "1" : "0"}>
            {sections.map((section) => (
              <section key={section.key} className="section" data-testid="print-section">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className="kop"
                  alt="Kop Sekretariat Jenderal DPR RI"
                  src={meta.kopDataUri}
                  data-print-asset="1"
                />
                <h1 className="title">{section.title ?? "DAFTAR HADIR"}</h1>
                <table className="identity">
                  <tbody>
                    {section.identity.map((row) => (
                      <tr key={`${row.label}-${row.value}`}>
                        <td className="label">{row.label}</td>
                        <td className="colon">:</td>
                        <td className="value">{row.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <table className="grid">
                  <colgroup>
                    {section.columns.map((c) => (
                      <col key={c.key} style={{ width: `${c.widthPct}%` }} />
                    ))}
                  </colgroup>
                  <thead>
                    <tr>
                      {section.columns.map((c) => (
                        <th key={c.key}>{c.header}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {section.rows.length > 0 ? (
                      section.rows.map((r) => (
                        <DocumentRowView
                          key={`${section.key}-${r.no}`}
                          section={section}
                          row={r}
                          sig={r.signatureRecordId ? signatures[r.signatureRecordId] : undefined}
                        />
                      ))
                    ) : (
                      <tr>
                        <td className="empty" colSpan={section.columns.length}>
                          Belum ada data
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                {section.note ? <p className="note">{section.note}</p> : null}
              </section>
            ))}
          </main>
        </div>
      ) : null}
    </div>
  );
}
