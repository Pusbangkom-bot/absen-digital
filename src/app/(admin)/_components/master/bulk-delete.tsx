"use client";

import { ShieldAlert, Trash2, TriangleAlert } from "lucide-react";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";

export type BulkSelection = { mode: "ids"; ids: Map<string, string> } | { mode: "filter"; total: number };
export type BulkFilterInput = { q: string | null; status: string | null; level: string | null; rank: string | null; unit: string | null };

type Preview = {
  batchId: string;
  scope: "IDS" | "FILTER";
  total: number;
  deletable: number;
  protected: number;
  reasons: Array<{ label: string; count: number }>;
  protectedSample: Array<{ name: string; reasons: string[] }>;
  wholeDatabase: boolean;
  requiresTypedConfirmation: boolean;
  confirmationText: string | null;
};

const fmt = new Intl.NumberFormat("id-ID");

/**
 * Pratinjau & konfirmasi hapus massal (M4 §12). Semua-atau-tidak: bila ada yang dilindungi, seluruh batch ditahan;
 * admin dapat memilih ulang SECARA EKSPLISIT subset yang dapat dihapus lalu mengonfirmasi jumlah baru.
 */
export function BulkDeleteDialog({ selection, filter, onClose, onDone }: { selection: BulkSelection; filter: BulkFilterInput; onClose: () => void; onDone: (deleted: number) => void }) {
  const api = useAdminApi();
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [reselected, setReselected] = React.useState(false);
  const committed = React.useRef(false);
  const batchRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    const body = selection.mode === "ids" ? { action: "preview-ids", ids: [...selection.ids.keys()] } : { action: "preview-filter", filter };
    void api<Preview>("/api/admin/master/persons/bulk", { method: "POST", body }).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setPreview(r.data);
        batchRef.current = r.data.batchId;
      } else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, selection, filter]);

  function close() {
    if (!committed.current && batchRef.current) void api("/api/admin/master/persons/bulk", { method: "POST", body: { action: "abandon", batchId: batchRef.current } });
    onClose();
  }

  async function reselect() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const r = await api<Preview>("/api/admin/master/persons/bulk", { method: "POST", body: { action: "reselect", batchId: preview.batchId } });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setPreview(r.data);
    batchRef.current = r.data.batchId;
    setTyped("");
    setReselected(true);
  }

  async function commit() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const r = await api<{ deleted: number }>("/api/admin/master/persons/bulk", { method: "POST", body: { action: "commit", batchId: preview.batchId, expectedCount: preview.deletable, confirmText: preview.requiresTypedConfirmation ? typed : null } });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    committed.current = true;
    onDone(r.data.deleted);
  }

  const blocked = !!preview && preview.protected > 0;
  const typedOk = !preview?.requiresTypedConfirmation || typed.trim() === preview.confirmationText;

  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Hapus permanen pegawai terpilih"
      description="Hanya pegawai yang belum pernah digunakan pada kegiatan atau daftar hadir yang dapat dihapus. Riwayat dan log audit tetap utuh."
      testId="bulk-delete-dialog"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={close} disabled={busy}>
            Batal
          </Button>
          {blocked ? (
            <Button type="button" variant="primary" onClick={() => void reselect()} loading={busy} disabled={preview.deletable === 0} data-testid="bulk-reselect">
              Pilih ulang hanya yang dapat dihapus ({fmt.format(preview.deletable)})
            </Button>
          ) : preview ? (
            <Button type="button" variant="destructive" onClick={() => void commit()} loading={busy} disabled={!typedOk} data-testid="bulk-confirm">
              <Trash2 aria-hidden="true" /> Hapus permanen {fmt.format(preview.deletable)} pegawai
            </Button>
          ) : null}
        </>
      }
    >
      {error ? (
        <p role="alert" className="mb-3 rounded-[10px] border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg">
          {error}
        </p>
      ) : null}
      {!preview && !error ? <p className="text-[13px] text-fg-muted">Memeriksa riwayat penggunaan data terpilih…</p> : null}
      {preview ? (
        <div className="flex flex-col gap-4 text-[13.5px]">
          <p className="text-fg" data-testid="bulk-summary">
            <strong>{fmt.format(preview.total)}</strong> pegawai dipilih{preview.scope === "FILTER" ? (preview.wholeDatabase ? " (seluruh Database Pegawai)" : " (seluruh hasil filter)") : ""};{" "}
            <strong>{fmt.format(preview.deletable)}</strong> dapat dihapus; <strong>{fmt.format(preview.protected)}</strong> dilindungi karena telah digunakan.
          </p>
          {reselected ? <p className="rounded-[10px] border border-accent/40 bg-accent-soft px-3 py-2 text-[12.5px] text-fg">Pilihan baru hanya berisi pegawai yang dapat dihapus. Periksa jumlah lalu konfirmasi ulang.</p> : null}
          {blocked ? (
            <div className="flex flex-col gap-2 rounded-[12px] border border-warning/45 bg-warning/10 px-3.5 py-3" data-testid="bulk-protected">
              <p className="flex items-start gap-2 font-medium text-fg">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" /> Seluruh penghapusan ditahan karena ada data yang dilindungi riwayat.
              </p>
              <ul className="ml-6 list-disc text-[12.5px] text-fg">
                {preview.reasons.map((r) => (
                  <li key={r.label}>
                    {r.label}: {fmt.format(r.count)}
                  </li>
                ))}
              </ul>
              {preview.protectedSample.length ? (
                <p className="text-[12.5px] text-fg-muted">
                  Contoh: {preview.protectedSample.map((p) => p.name).join(", ")}
                  {preview.protected > preview.protectedSample.length ? `, dan ${fmt.format(preview.protected - preview.protectedSample.length)} lainnya` : ""}.
                </p>
              ) : null}
              <p className="text-[12.5px] text-fg-muted">Data yang dilindungi dapat dinonaktifkan melalui menu Aksi pada barisnya — tidak dinonaktifkan otomatis.</p>
            </div>
          ) : null}
          {!blocked && preview.wholeDatabase ? (
            <p className="flex items-start gap-2 rounded-[12px] border border-danger/40 bg-danger-soft px-3.5 py-3 text-fg">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
              Cakupan: SELURUH Database Pegawai ({fmt.format(preview.deletable)} data) karena tidak ada filter aktif.
            </p>
          ) : null}
          {!blocked && preview.requiresTypedConfirmation ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bulk-typed">
                Ketik <span className="font-semibold">{preview.confirmationText}</span> untuk mengonfirmasi
              </Label>
              <Input id="bulk-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-describedby="bulk-typed-err" data-testid="bulk-typed" />
              <FieldError id="bulk-typed-err">{typed && !typedOk ? "Teks konfirmasi belum sesuai." : null}</FieldError>
            </div>
          ) : null}
          {!blocked ? <p className="text-[12.5px] text-fg-muted">Tindakan ini permanen, dicatat di log audit, dan tidak dapat dibatalkan.</p> : null}
        </div>
      ) : null}
    </Modal>
  );
}
