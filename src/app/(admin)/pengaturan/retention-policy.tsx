"use client";

import { History } from "lucide-react";
import * as React from "react";
import type { RetentionOverview } from "@/modules/governance";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Input, Label } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../_components/admin-context";
import { Notice, ReasonField, tanggal } from "../_components/activities/shared";

const DISPOSITION: Record<string, string> = { BELUM_DITETAPKAN: "Belum ditetapkan", MUSNAH: "Musnah", PERMANEN: "Permanen", DINILAI_KEMBALI: "Dinilai kembali" };
const VERIFICATION: Record<string, string> = { BELUM_DITETAPKAN: "Belum ditetapkan", DRAF: "Draf (belum diverifikasi)", TERVERIFIKASI: "Terverifikasi" };
const WIB = 7 * 3600_000;
const tanggalWib = (iso: string) => tanggal(new Date(new Date(iso).getTime() + WIB).toISOString().slice(0, 10));
const FIELDS = [
  ["classificationCode", "Kode klasifikasi arsip", 60],
  ["classificationName", "Nama klasifikasi", 300],
  ["legalBasis", "Dasar (dokumen JRA Setjen DPR RI)", 500],
  ["retentionTrigger", "Pemicu mulai retensi", 300],
  ["activePeriod", "Masa aktif", 120],
  ["inactivePeriod", "Masa inaktif", 120],
] as const;
type Form = Record<(typeof FIELDS)[number][0], string> & { finalDisposition: string; verificationStatus: string; notes: string; reason: string };

/**
 * M7 §10 — kesiapan retensi JRA. Tidak ada nilai bawaan; "Belum ditetapkan" sampai diisi dari dokumen JRA resmi.
 * Pemusnahan otomatis NONAKTIF (tanpa toggle; tidak ada tombol musnahkan). Perubahan = versi baru beralasan.
 */
export function RetentionPolicyCard({ initial }: { initial: RetentionOverview }) {
  const api = useAdminApi();
  const [data, setData] = React.useState(initial);
  const [editing, setEditing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [showHistory, setShowHistory] = React.useState(false);
  const cur = data.current;
  const empty = (): Form => ({
    classificationCode: cur?.classificationCode ?? "",
    classificationName: cur?.classificationName ?? "",
    legalBasis: cur?.legalBasis ?? "",
    retentionTrigger: cur?.retentionTrigger ?? "",
    activePeriod: cur?.activePeriod ?? "",
    inactivePeriod: cur?.inactivePeriod ?? "",
    finalDisposition: cur?.finalDisposition ?? "BELUM_DITETAPKAN",
    verificationStatus: cur?.verificationStatus ?? "BELUM_DITETAPKAN",
    notes: cur?.notes ?? "",
    reason: "",
  });
  const [form, setForm] = React.useState<Form>(empty);
  async function save() {
    if (busy) return;
    setBusy(true);
    const body = { ...Object.fromEntries(FIELDS.map(([k]) => [k, form[k].trim() || null])), finalDisposition: form.finalDisposition, verificationStatus: form.verificationStatus, notes: form.notes.trim() || null, reason: form.reason };
    const r = await api<RetentionOverview>("/api/admin/retensi", { method: "POST", body });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setData(r.data);
    setEditing(false);
    setError(null);
  }
  const value = (v: string | null | undefined) => v || <span className="text-fg-muted">Belum ditetapkan</span>;
  return (
    <div className="flex flex-col gap-4" data-testid="retention-policy">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={cur?.verificationStatus === "TERVERIFIKASI" ? "success" : "warning"} data-testid="retention-status">
          {VERIFICATION[cur?.verificationStatus ?? "BELUM_DITETAPKAN"]}
        </Badge>
        <Badge tone="neutral" data-testid="retention-auto">
          Pemusnahan otomatis: Nonaktif
        </Badge>
        {cur ? <span className="text-[12px] text-fg-muted">Versi {cur.versionNo} · {tanggalWib(cur.createdAt)}</span> : null}
      </div>
      {!editing ? (
        <>
          <dl className="grid gap-x-6 gap-y-2.5 text-[13.5px] sm:grid-cols-2">
            {FIELDS.map(([k, l]) => (
              <div key={k}>
                <dt className="text-[12px] text-fg-muted">{l}</dt>
                <dd className="text-fg [overflow-wrap:anywhere]">{value(cur?.[k])}</dd>
              </div>
            ))}
            <div>
              <dt className="text-[12px] text-fg-muted">Nasib akhir</dt>
              <dd className="text-fg">{DISPOSITION[cur?.finalDisposition ?? "BELUM_DITETAPKAN"]}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-fg-muted">Kegiatan dengan penahanan pemusnahan</dt>
              <dd className="text-fg">{data.heldActivities}</dd>
            </div>
          </dl>
          <p className="text-[12.5px] text-fg-muted">Nilai diisi hanya dari dokumen JRA Setjen DPR RI yang resmi dan berlaku. Arsip final tidak dimusnahkan oleh sistem; status ini sebagai acuan peninjauan.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => { setForm(empty()); setEditing(true); }} data-testid="retention-edit">
              Perbarui kebijakan
            </Button>
            {data.history.length ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowHistory((x) => !x)} aria-expanded={showHistory}>
                <History aria-hidden="true" /> Riwayat ({data.history.length})
              </Button>
            ) : null}
          </div>
          {showHistory ? (
            <ol className="flex flex-col divide-y divide-glass-line rounded-[12px] border border-glass-line text-[12.5px]">
              {data.history.map((h) => (
                <li key={h.versionNo} className="px-3.5 py-2.5">
                  <span className="font-medium text-fg">Versi {h.versionNo}</span> · {tanggalWib(h.createdAt)} · {VERIFICATION[h.verificationStatus]} — <span className="text-fg-muted">{h.reason}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map(([k, l, max]) => (
              <div key={k} className="flex flex-col gap-1.5">
                <Label htmlFor={`ret-${k}`}>{l}</Label>
                <Input id={`ret-${k}`} value={form[k]} maxLength={max} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} placeholder="Belum ditetapkan" />
              </div>
            ))}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ret-disp">Nasib akhir</Label>
              <Select id="ret-disp" value={form.finalDisposition} onChange={(e) => setForm((f) => ({ ...f, finalDisposition: e.target.value }))}>
                {Object.entries(DISPOSITION).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ret-ver">Status verifikasi</Label>
              <Select id="ret-ver" value={form.verificationStatus} onChange={(e) => setForm((f) => ({ ...f, verificationStatus: e.target.value }))} data-testid="retention-verification">
                {Object.entries(VERIFICATION).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <ReasonField id="ret-reason" value={form.reason} onChange={(v) => setForm((f) => ({ ...f, reason: v }))} label="Alasan perubahan *" />
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => { setEditing(false); setError(null); }} disabled={busy}>
              Batal
            </Button>
            <Button type="button" size="sm" onClick={() => void save()} loading={busy} loadingLabel="Menyimpan…" data-testid="retention-save">
              Simpan versi baru
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
