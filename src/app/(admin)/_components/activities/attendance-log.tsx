"use client";

import { ClipboardCheck, Eye, RefreshCw } from "lucide-react";
import * as React from "react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { useAdminApi } from "../admin-context";
import { hariTanggal, nf, Notice } from "./shared";

type FormKey = "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER";
type Row = { id: string; date: string; endDate: string; start: string; end: string; title: string | null; status: "ACTIVE" | "CANCELLED"; counts: Partial<Record<FormKey, number>>; viaOther: number };
type Receipt = { id: string; name: string; unitName: string; recordedAtLabel: string; viaOther: boolean; addedAfterPublish: boolean; masterMatch: boolean; possibleDuplicate: boolean; gateManual: boolean; reopenedPast: boolean };

const LABEL: Record<FormKey, string> = { PESERTA: "Peserta", PENGAJAR: "Pengajar", UMUM: "Daftar Hadir", NARASUMBER: "Narasumber" };

/**
 * Verifikasi fungsi M4 (read-only): jumlah catatan nyata per sesi & bukti penerimaan. Tanpa persentase, tanpa
 * tanda tangan, tanpa aksi koreksi — monitoring lengkap = M5, koreksi = M7.
 */
export function AttendanceLog({ activityId, training, hasNarasumber = false, refreshKey }: { activityId: string; training: boolean; hasNarasumber?: boolean; refreshKey: number }) {
  const api = useAdminApi();
  const forms: FormKey[] = training ? ["PESERTA", "PENGAJAR"] : hasNarasumber ? ["UMUM", "NARASUMBER"] : ["UMUM"];
  const colLabel = (f: FormKey) => (f === "UMUM" && hasNarasumber ? "Peserta" : LABEL[f]);
  const [data, setData] = React.useState<{ sessions: Row[]; total: number } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [open, setOpen] = React.useState<{ session: Row; form: FormKey } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    const r = await api<{ sessions: Row[]; total: number }>(`/api/admin/activities/${activityId}/attendance`);
    setLoading(false);
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else setError(r.message);
  }, [api, activityId]);

  React.useEffect(() => {
    let alive = true;
    void api<{ sessions: Row[]; total: number }>(`/api/admin/activities/${activityId}/attendance`).then((r) => {
      if (!alive) return;
      if (r.ok) setData(r.data);
      else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, refreshKey]);

  return (
    <section className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="att-log-title" data-testid="attendance-log">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="att-log-title" className="flex items-center gap-2 text-[15px] font-semibold text-fg">
            <ClipboardCheck className="size-4 text-accent-fg" aria-hidden="true" /> Catatan kehadiran
          </h2>
          <p className="text-[12.5px] text-fg-muted">Jumlah catatan yang benar-benar tersimpan per sesi. Progres lengkap tersedia di tab Monitoring. Hanya baca.</p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => void load()} loading={loading} loadingLabel="Memperbarui…">
          <RefreshCw aria-hidden="true" /> Perbarui
        </Button>
      </div>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {data ? (
        <>
          <p className="text-[13px] text-fg">
            Total catatan: <span className="font-semibold" data-testid="attendance-total">{nf.format(data.total)}</span>
          </p>
          {data.sessions.length === 0 ? (
            <p className="text-[13px] text-fg-muted">Belum ada sesi.</p>
          ) : (
            <div className="relative overflow-x-auto rounded-[12px] border border-glass-line">
              <table className="w-full min-w-[560px] text-left text-[13px]">
                <thead className="bg-surface-muted/70 text-[12px] text-fg-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">Sesi</th>
                    {forms.map((f) => (
                      <th key={f} scope="col" className="px-3 py-2 text-right font-medium">{colLabel(f)}</th>
                    ))}
                    {!training ? <th scope="col" className="px-3 py-2 text-right font-medium">Via Lainnya</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.map((s) => (
                    <tr key={s.id} className="border-t border-glass-line" data-testid="attendance-row">
                      <td className="px-3 py-2">
                        {s.title ? <span className="block font-medium text-fg">{s.title}</span> : null}
                        <span className="text-fg-muted">
                          {hariTanggal(s.date)}
                          {s.endDate !== s.date ? ` – ${hariTanggal(s.endDate)}` : ""} · {s.start}–{s.end} WIB
                        </span>
                        {s.status === "CANCELLED" ? <Badge tone="neutral" className="ml-2">Dibatalkan</Badge> : null}
                      </td>
                      {forms.map((f) => (
                        <td key={f} className="px-3 py-2 text-right">
                          <span className="inline-flex items-center gap-2">
                            <span className="tabular-nums font-medium text-fg" data-testid={`count-${f}`}>{nf.format(s.counts[f] ?? 0)}</span>
                            <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => setOpen({ session: s, form: f })} disabled={!s.counts[f]} aria-label={`Lihat bukti ${colLabel(f)} ${s.title ?? ""} ${hariTanggal(s.date)}`}>
                              <Eye aria-hidden="true" />
                            </Button>
                          </span>
                        </td>
                      ))}
                      {!training ? <td className="px-3 py-2 text-right tabular-nums">{nf.format(s.viaOther)}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : !error ? (
        <p className="text-[13px] text-fg-muted">Memuat…</p>
      ) : null}
      {open ? <ReceiptDialog activityId={activityId} session={open.session} form={open.form} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function ReceiptDialog({ activityId, session, form, onClose }: { activityId: string; session: Row; form: FormKey; onClose: () => void }) {
  const api = useAdminApi();
  const [page, setPage] = React.useState(1);
  const [data, setData] = React.useState<{ items: Receipt[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    void api<{ items: Receipt[]; total: number; pageSize: number }>(`/api/admin/activities/${activityId}/attendance?session=${session.id}&form=${form}&page=${page}`).then((r) => {
      if (!alive) return;
      if (r.ok) setData(r.data);
      else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, session.id, form, page]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={`Bukti penerimaan — ${LABEL[form]}`}
      description={`${session.title ? `${session.title} · ` : ""}${hariTanggal(session.date)} · ${session.start}–${session.end} WIB. Hanya baca: tanda tangan tidak ditampilkan.`}
      testId="receipt-dialog"
    >
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {data ? (
        <div className="flex flex-col gap-3">
          <ol className="flex flex-col divide-y divide-glass-line rounded-[12px] border border-glass-line">
            {data.items.map((r, i) => (
              <li key={r.id} className="flex flex-col gap-1 px-3 py-2.5 text-[13px]" data-testid="receipt-row">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="tabular-nums text-fg-muted">{(page - 1) * data.pageSize + i + 1}.</span>
                  <span className="font-medium text-fg">{r.name}</span>
                  {r.viaOther ? <Badge tone="gold">Lainnya</Badge> : null}
                  {r.addedAfterPublish ? <Badge tone="neutral">Ditambahkan setelah publikasi</Badge> : null}
                  {r.masterMatch ? <Badge tone="warning">NIP cocok data master</Badge> : null}
                  {r.possibleDuplicate ? <Badge tone="warning">Kemungkinan duplikat</Badge> : null}
                  {r.reopenedPast ? <Badge tone="neutral">Sesi dibuka kembali</Badge> : r.gateManual ? <Badge tone="neutral">Dibuka manual</Badge> : null}
                </span>
                <span className="text-fg-muted">
                  {r.unitName} · tercatat {r.recordedAtLabel}
                </span>
              </li>
            ))}
          </ol>
          {pages > 1 ? (
            <div className="flex items-center justify-between text-[12.5px] text-fg-muted">
              <Button type="button" variant="secondary" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
                Sebelumnya
              </Button>
              <span>
                Halaman {page} dari {pages}
              </span>
              <Button type="button" variant="secondary" size="sm" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages}>
                Berikutnya
              </Button>
            </div>
          ) : null}
        </div>
      ) : !error ? (
        <p className="text-[13px] text-fg-muted">Memuat…</p>
      ) : null}
    </Modal>
  );
}
