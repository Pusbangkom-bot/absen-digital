"use client";

import { ShieldAlert } from "lucide-react";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/dialog";
import { useAdminApi } from "../admin-context";
import { Notice, ReasonField, tanggal } from "./shared";

type Hold = { held: boolean; history: Array<{ action: "PLACE" | "RELEASE"; reason: string; at: string }> };
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));

/** M7 §10 — penahanan pemusnahan per kegiatan (kesiapan JRA). Pemusnahan otomatis nonaktif; tidak ada tombol musnahkan. */
export function RetentionHoldCard({ activityId }: { activityId: string }) {
  const api = useAdminApi();
  const [hold, setHold] = React.useState<Hold | null>(null);
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    void api<Hold>(`/api/admin/activities/${activityId}/retensi`).then((r) => {
      if (alive && r.ok) setHold(r.data);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId]);
  async function submit() {
    if (!hold || busy) return;
    if (reason.trim().length < 3) return setError("Alasan wajib diisi (minimal 3 karakter).");
    setBusy(true);
    const r = await api<Hold>(`/api/admin/activities/${activityId}/retensi`, { method: "POST", body: { place: !hold.held, reason } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setHold(r.data);
    setOpen(false);
  }
  if (!hold) return null;
  const last = hold.history[0];
  return (
    <section className="glass flex flex-col gap-3 rounded-[var(--radius-card)] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5" data-testid="retention-hold">
      <div className="flex min-w-0 items-start gap-3">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <h2 className="text-[14px] font-semibold text-fg">Penahanan pemusnahan arsip</h2>
          <p className="text-[12.5px] text-fg-muted">
            {hold.held ? `Aktif sejak ${last ? tanggalWib(last.at) : "-"}.` : "Tidak aktif."} Pemusnahan otomatis nonaktif; retensi mengikuti JRA Setjen DPR RI yang ditetapkan di Pengaturan.
          </p>
        </div>
      </div>
      <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => { setReason(""); setError(null); setOpen(true); }} data-testid="hold-toggle">
        {hold.held ? "Lepas penahanan" : "Tahan pemusnahan"}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => !o && !busy && setOpen(false)}
        tone="primary"
        title={hold.held ? "Lepas penahanan pemusnahan?" : "Tahan pemusnahan arsip?"}
        description={hold.held ? "Penahanan dilepas; tidak ada data yang dihapus." : "Arsip kegiatan ini ditandai tidak boleh dimusnahkan sampai penahanan dilepas."}
        confirmLabel={hold.held ? "Lepas" : "Tahan"}
        onConfirm={() => void submit()}
        busy={busy}
        error={error}
      >
        <div className="mt-4">
          <ReasonField id="hold-reason" value={reason} onChange={(v) => { setReason(v); setError(null); }} />
        </div>
      </ConfirmDialog>
      {error && !open ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}
