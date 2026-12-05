"use client";

import { Check, X } from "lucide-react";
import * as React from "react";
import type { EntryDetail } from "@/modules/monitoring";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { OtherResolutionSection, RefillSection } from "./correction-tools";
import { FormLabel, longDate, nf, sessionTitle, wibClock, wibDay } from "./monitoring-ui";

const ORIGIN_LABEL = { MASTER: "Terdaftar (data master)", MANUAL: "Terdaftar (isian manual admin)", LAINNYA: "Lainnya (diisi sendiri)" } as const;

const VOID_OPTIONS = [
  { code: "SALAH_NAMA", label: "Salah memilih nama" },
  { code: "SALAH_SESI", label: "Salah sesi" },
  { code: "UJI_COBA", label: "Pengisian percobaan" },
  { code: "LAINNYA", label: "Lainnya" },
] as const;
type VoidCode = (typeof VOID_OPTIONS)[number]["code"];
export type DetailContext = { formType: string; sessionId: string | null };

/**
 * Detail identitas + Hapus Tanda Tangan (M6.1 §7.1). "✓ OK" hanya menutup; "× Hapus" membuka konfirmasi singkat
 * INLINE (alasan wajib, tanpa ketik HAPUS/password) → pembatalan terkontrol satu catatan (bukan hapus fisik).
 */
export function DetailDialog({ activityId, entryId, withTitle, context, onClose, onVoided }: { activityId: string; entryId: string; withTitle: boolean; context?: DetailContext; onClose: () => void; onVoided?: (r: { gateOpen: boolean }) => void }) {
  const api = useAdminApi();
  const [d, setD] = React.useState<EntryDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const [reason, setReason] = React.useState<VoidCode | null>(null);
  const [reasonText, setReasonText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [voidError, setVoidError] = React.useState<string | null>(null);
  const ids = React.useId();
  React.useEffect(() => {
    let alive = true;
    void api<EntryDetail>(`/api/admin/activities/${activityId}/monitoring/entry/${entryId}`).then((r) => {
      if (!alive) return;
      if (r.ok) setD(r.data);
      else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, entryId]);

  // Target = catatan pada form/sesi yang sedang dipantau; bila tidak ada konteks tunggal, admin memilih satu catatan.
  const records = d?.records ?? [];
  const contextual = context ? records.filter((r) => r.formType === context.formType && (!context.sessionId || r.sessionId === context.sessionId)) : records;
  const defaultTarget = contextual.length === 1 ? contextual[0]!.recordId : records.length === 1 ? records[0]!.recordId : null;
  const targetId = picked ?? defaultTarget;
  const target = records.find((r) => r.recordId === targetId) ?? null;
  const selectable = !!d?.canVoid && records.length > 1;
  const reasonValid = reason !== null && (reason !== "LAINNYA" || (reasonText.trim().length >= 3 && reasonText.trim().length <= 200));
  const recordLabel = (r: EntryDetail["records"][number]) => {
    const when = sessionTitle({ title: r.title, date: r.date, endDate: r.endDate, start: r.start, end: r.end }, withTitle && (r.formType === "PESERTA" || r.formType === "PENGAJAR"));
    return records.some((x) => x.formType !== r.formType) || r.formType === "SEMINAR_KIT" || r.formType === "CHECKIN" ? `${FormLabel(r.formType)} · ${when}` : when;
  };

  async function doVoid() {
    if (!target || !reasonValid || busy) return;
    setBusy(true);
    setVoidError(null);
    const r = await api<{ gateOpen: boolean }>(`/api/admin/activities/${activityId}/attendance/void`, { method: "POST", body: { recordId: target.recordId, reasonCode: reason, reasonText: reason === "LAINNYA" ? reasonText.trim() : null } });
    setBusy(false);
    if (!r.ok) {
      setVoidError(r.code === "ALREADY_VOIDED" ? "Tanda tangan ini sudah dihapus sebelumnya. Muat ulang untuk melihat data terbaru." : r.message);
      return;
    }
    onVoided?.(r.data);
    onClose();
  }

  const footer = d ? (
    confirm ? (
      <>
        <Button type="button" variant="secondary" onClick={() => { setConfirm(false); setVoidError(null); }} disabled={busy} autoFocus data-testid="void-cancel">
          Batal
        </Button>
        <Button type="button" variant="destructive" onClick={() => void doVoid()} disabled={!reasonValid || busy} loading={busy} loadingLabel="Menghapus…" data-testid="void-confirm">
          <X aria-hidden="true" /> Hapus
        </Button>
      </>
    ) : (
      <>
        {d.canVoid && records.length > 0 ? (
          <Button type="button" variant="secondary" className="border-danger/45 text-danger hover:border-danger hover:bg-danger-soft" onClick={() => { setConfirm(true); setReason(null); setReasonText(""); }} disabled={!target} title={!target ? "Pilih satu catatan" : undefined} data-testid="detail-void">
            <X aria-hidden="true" /> Hapus
          </Button>
        ) : null}
        <Button type="button" onClick={onClose} data-testid="detail-ok">
          <Check aria-hidden="true" /> OK
        </Button>
      </>
    )
  ) : null;

  return (
    <Modal open onOpenChange={(o) => !o && !busy && onClose()} title="Detail identitas" description="Data snapshot pada kegiatan ini; tanda tangan tidak ditampilkan." testId="identity-dialog" footer={footer}>
      {error ? <p className="text-[13px] text-danger">{error}</p> : null}
      {!d && !error ? <p className="text-[13px] text-fg-muted">Memuat…</p> : null}
      {d && confirm && target ? (
        <div className="flex flex-col gap-4" data-testid="void-panel">
          <div className="flex flex-col gap-1">
            <h3 className="text-[15px] font-semibold text-fg">Hapus tanda tangan?</h3>
            <p className="text-[14px] font-medium text-fg [overflow-wrap:anywhere]">{d.name}</p>
            <p className="text-[13px] text-fg-muted">{recordLabel(target)}</p>
          </div>
          <p className="text-[13px] text-fg">Tanda tangan dihapus dari daftar hadir aktif. Riwayat tetap tersimpan.</p>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-[13px] font-medium text-fg">Alasan *</legend>
            {VOID_OPTIONS.map((o) => (
              <label key={o.code} className="flex cursor-pointer items-center gap-2.5 text-[13.5px] text-fg">
                <input type="radio" name={`${ids}-reason`} value={o.code} checked={reason === o.code} onChange={() => setReason(o.code)} className="size-4 accent-[var(--accent)]" data-testid={`void-reason-${o.code}`} />
                {o.label}
              </label>
            ))}
            {reason === "LAINNYA" ? (
              <Input value={reasonText} onChange={(e) => setReasonText(e.target.value)} maxLength={200} placeholder="Tuliskan alasan singkat" aria-label="Alasan lainnya" data-testid="void-reason-text" />
            ) : null}
          </fieldset>
          {voidError ? <p role="alert" className="text-[13px] text-danger">{voidError}</p> : null}
        </div>
      ) : null}
      {d && !confirm ? (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13.5px]">
            <dt className="text-fg-muted">Nama</dt>
            <dd className="font-medium text-fg [overflow-wrap:anywhere]">{d.name}</dd>
            <dt className="text-fg-muted">NIP</dt>
            <dd className="tabular break-all text-fg" data-testid="detail-nip">{d.nip ?? "—"}</dd>
            <dt className="text-fg-muted">Jabatan</dt>
            <dd className="text-fg [overflow-wrap:anywhere]">{d.positionTitle}</dd>
            <dt className="text-fg-muted">{d.unitLabel}</dt>
            <dd className="text-fg [overflow-wrap:anywhere]">{d.unitName}</dd>
            <dt className="text-fg-muted">Asal</dt>
            <dd className="flex flex-wrap gap-1.5 text-fg">
              {ORIGIN_LABEL[d.origin]}
              {d.addedAfterPublish && d.origin !== "LAINNYA" ? <Badge tone="gold">Ditambahkan setelah publikasi</Badge> : null}
            </dd>
            {d.origin === "LAINNYA" ? (
              <>
                <dt className="text-fg-muted">Flag</dt>
                <dd className="flex flex-wrap gap-1.5">
                  {d.flags.masterMatch ? <Badge tone="warning">NIP cocok dengan master</Badge> : null}
                  {d.flags.possibleDuplicate ? <Badge tone="warning">Kemungkinan duplikat</Badge> : null}
                  {!d.flags.masterMatch && !d.flags.possibleDuplicate ? <span className="text-fg-muted">Tidak ada flag terdeteksi (bukan identitas terverifikasi)</span> : null}
                </dd>
              </>
            ) : null}
          </dl>
          <div>
            <h3 className="mb-2 text-[13px] font-semibold text-fg">Catatan aktif ({nf.format(records.length)})</h3>
            {records.length === 0 ? (
              <p className="text-[13px] text-fg-muted">Belum ada catatan.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-glass-line rounded-[12px] border border-glass-line" aria-label="Catatan kehadiran">
                {records.map((r) => {
                  const body = (
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-fg">{recordLabel(r)}</span>
                      <span className="text-[12px] text-fg-muted">
                        Tercatat {longDate(wibDay(r.recordedAt))} pukul {wibClock(r.recordedAt)} WIB{r.reopenedPast ? " · sesi dibuka kembali" : r.gateManual ? " · dibuka manual" : ""}
                      </span>
                      {r.kit ? (
                        <span className="text-[12px] text-fg" data-testid="detail-kit">
                          {r.kit.checked}/{r.kit.total} barang: {r.kit.items.map((i) => `${i.checked ? "✓" : "☐"} ${i.label}`).join(" · ")}
                        </span>
                      ) : null}
                    </span>
                  );
                  return (
                    <li key={r.recordId} className="px-3 py-2.5 text-[13px]">
                      {selectable ? (
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <input type="radio" name={`${ids}-rec`} checked={targetId === r.recordId} onChange={() => setPicked(r.recordId)} className="mt-1 size-4 shrink-0 accent-[var(--accent)]" aria-label={`Pilih ${recordLabel(r)}`} />
                          {body}
                        </label>
                      ) : (
                        body
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {selectable ? <p className="mt-2 text-[12px] text-fg-muted">Pilih satu catatan untuk dihapus bila diperlukan.</p> : null}
          </div>
          {/* M7: pengisian ulang individual — konteks form & sesi tunggal tanpa catatan aktif (setelah dihapus). */}
          {d.canVoid && context?.sessionId && contextual.length === 0 ? <RefillSection activityId={activityId} entryId={entryId} formType={context.formType} sessionId={context.sessionId} name={d.name} /> : null}
          {d.origin === "LAINNYA" ? <OtherResolutionSection activityId={activityId} entryId={entryId} /> : null}
        </div>
      ) : null}
    </Modal>
  );
}
