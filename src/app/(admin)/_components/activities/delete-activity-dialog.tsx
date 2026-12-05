"use client";

import { Archive, ChevronRight, LockOpen, ShieldAlert, Trash2 } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { useAdminApi } from "../admin-context";
import { nf, rentang, ReasonField } from "./shared";

type Blocker = { code: "ACTIVE_RECORDS" | "FINAL" | "FINALIZING"; message: string; action: "monitoring" | "reopen" | "finalization"; detail?: Array<{ formType: string; label: string; active: number; sessions: number }> };
type Preview = {
  id: string;
  name: string;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  startDate: string | null;
  endDate: string | null;
  version: number;
  mode: "PERMANENT" | "LOGICAL" | "PROTECTED";
  records: number;
  activeRecords: number;
  archiveVersions: number;
  openGrants: number;
  blockers: Blocker[];
};

const STATUS_LABEL = { DRAF: "Draf", DIPUBLIKASIKAN: "Dipublikasikan", FINAL: "Final" } as const;
const ACTION_LABEL: Record<Blocker["action"], string> = { monitoring: "Buka Monitoring", reopen: "Buka Ringkasan (Buka Kembali)", finalization: "Lihat proses finalisasi" };

/**
 * Hapus Kegiatan (M8 §4.3) — SATU tindakan untuk semua kegiatan. Pratinjau selalu dari server. Bila layak: satu
 * dialog berisi nama kegiatan, dampak (kegiatan & QR tidak tersedia; riwayat/arsip tetap tersimpan), alasan wajib,
 * Batal (fokus awal) / Hapus Kegiatan. Tanpa ketik HAPUS, password ulang, atau bukti tambahan. Bila belum layak:
 * alasan konkret + tautan tindakan (Monitoring / Buka Kembali), tanpa tombol hapus.
 */
export function DeleteActivityDialog({ activityId, onClose, onDeleted }: { activityId: string; onClose: () => void; onDeleted: (mode: "PERMANENT" | "LOGICAL", name: string) => void }) {
  const api = useAdminApi();
  const [p, setP] = React.useState<Preview | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [tick, setTick] = React.useState(0);
  const sent = React.useRef(false);

  React.useEffect(() => {
    let alive = true;
    void api<{ preview: Preview }>(`/api/admin/activities/${activityId}?hapus=1`).then((r) => {
      if (!alive) return;
      if (r.ok) setP(r.data.preview);
      else setLoadError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, tick]);

  async function commit() {
    if (!p || sent.current) return; // cegah klik ganda
    sent.current = true;
    setBusy(true);
    setError(null);
    setFields({});
    const r = await api<{ mode: "PERMANENT" | "LOGICAL" }>(`/api/admin/activities/${activityId}`, { method: "POST", body: { action: "delete", version: p.version, reason } });
    setBusy(false);
    sent.current = false;
    if (r.ok) {
      onDeleted(r.data.mode, p.name);
      return;
    }
    if (r.code === "NOT_FOUND") {
      // Sudah dihapus (mis. oleh admin lain) — hasil akhirnya sama.
      onDeleted("LOGICAL", p.name);
      return;
    }
    setError(r.message);
    if (r.fields) setFields(r.fields);
    // Keadaan berubah (tanda tangan baru / versi berubah) → muat ulang pratinjau dari server.
    if (r.code === "VERSION_CONFLICT" || r.code === "IN_USE") setTick((t) => t + 1);
  }

  const reasonOk = reason.replace(/\s+/g, " ").trim().length >= 3;
  const blocked = p?.mode === "PROTECTED";
  const title = !p ? "Hapus Kegiatan" : blocked ? "Kegiatan belum dapat dihapus" : "Hapus Kegiatan?";
  const href = (b: Blocker) => (b.action === "monitoring" ? `/kegiatan/${activityId}?tab=monitoring` : `/kegiatan/${activityId}`);

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={title}
      description={p ? `${STATUS_LABEL[p.status]} · ${rentang(p.startDate, p.endDate)}` : "Memeriksa kegiatan…"}
      testId="delete-activity-dialog"
      initialFocus={blocked ? '[data-testid="delete-back"]' : '[data-testid="delete-cancel"]'}
      footer={
        blocked ? (
          <Button type="button" variant="secondary" onClick={onClose} data-testid="delete-back">
            Tutup
          </Button>
        ) : (
          <>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy} data-testid="delete-cancel">
              Batal
            </Button>
            <Button type="button" variant="destructive" onClick={() => void commit()} loading={busy} loadingLabel="Menghapus…" disabled={!p || !reasonOk} data-testid="delete-confirm">
              <Trash2 aria-hidden="true" /> Hapus Kegiatan
            </Button>
          </>
        )
      }
    >
      {loadError ? <p className="text-[13px] text-danger">{loadError}</p> : null}
      {!p && !loadError ? <p className="text-[13px] text-fg-muted">Memuat…</p> : null}
      {p ? (
        <div className="flex flex-col gap-4 text-[13.5px]">
          <p className="font-semibold text-fg [overflow-wrap:anywhere]" data-testid="delete-name">
            {p.name || "Draf tanpa nama"}
          </p>
          {blocked ? (
            <div className="flex flex-col gap-3" data-testid="delete-protected">
              {p.blockers.map((b) => (
                <div key={b.code} className="flex flex-col gap-2 rounded-[12px] border border-warning/45 bg-warning/10 px-3.5 py-3" data-testid={`delete-blocker-${b.code}`}>
                  <p className="flex items-start gap-2 font-medium text-fg">
                    {b.code === "FINAL" ? <LockOpen className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" /> : <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />}
                    {b.message}
                  </p>
                  {b.detail?.length ? (
                    <ul className="ml-6 flex flex-col gap-0.5 text-[12.5px] text-fg" aria-label="Tanda tangan aktif per daftar hadir">
                      {b.detail.map((d) => (
                        <li key={d.formType} data-testid={`delete-detail-${d.formType}`}>
                          {d.label}: <span className="tabular font-medium">{nf.format(d.active)}</span> tanda tangan aktif pada {nf.format(d.sessions)} sesi
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <Link href={href(b)} onClick={onClose} className="ml-6 inline-flex w-fit min-h-[32px] items-center gap-0.5 font-medium text-accent-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus" data-testid={`delete-action-${b.action}`}>
                    {ACTION_LABEL[b.action]} <ChevronRight className="size-3.5" aria-hidden="true" />
                  </Link>
                </div>
              ))}
            </div>
          ) : p.mode === "PERMANENT" ? (
            <p className="rounded-[12px] border border-glass-line bg-surface/60 px-3.5 py-3 text-fg-muted" data-testid="delete-mode-permanent">
              Draf ini belum pernah dipublikasikan. Draf beserta daftar peserta, pengajar, dan jadwalnya akan dihapus. Data pegawai dan unit tidak terpengaruh.
            </p>
          ) : (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-glass-line bg-surface/60 px-3.5 py-3 text-fg-muted" data-testid="delete-mode-logical">
              <Archive className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden="true" />
              <div className="flex flex-col gap-1">
                <p>
                  Kegiatan, seluruh daftar hadir, dan <strong className="text-fg">QR tidak lagi tersedia</strong>. Kegiatan hilang dari daftar, Dashboard, dan Monitoring.
                </p>
                <p>
                  Riwayat yang sah tetap tersimpan{p.records > 0 ? ` (${nf.format(p.records)} catatan yang telah dibatalkan)` : ""}
                  {p.archiveVersions > 0 ? `; ${nf.format(p.archiveVersions)} versi arsip final tetap dapat ditemukan di Pusat Arsip` : ""}.
                  {p.openGrants > 0 ? ` ${nf.format(p.openGrants)} akses isi ulang yang masih aktif akan dicabut.` : ""}
                </p>
              </div>
            </div>
          )}
          {!blocked ? <ReasonField id="delete-reason" value={reason} onChange={setReason} label="Alasan penghapusan *" error={fields.reason ?? null} hint="Minimal 3 karakter. Dicatat di Riwayat Aktivitas." /> : null}
          {error ? (
            <p role="alert" className="rounded-[10px] border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg" data-testid="delete-error">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
