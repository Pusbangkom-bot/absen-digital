"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { Notice, rentang, uuid } from "./shared";

type Exception = { type: "PERSON_INACTIVE" | "PERSON_MISSING" | "ORGANIZER_INACTIVE" | "TEACHER_NOT_COPIED"; formType?: string; name?: string; nip?: string | null; detail?: string };
const LABEL: Record<Exception["type"], string> = {
  PERSON_INACTIVE: "Data master nonaktif — tidak disalin",
  PERSON_MISSING: "Data master tidak ditemukan — tidak disalin",
  ORGANIZER_INACTIVE: "Unit penyelenggara nonaktif — pilih ulang",
  TEACHER_NOT_COPIED: "Penugasan pengajar tidak disalin",
};

/**
 * Duplikasi (DEC-062): menyalin struktur ke DRAF baru dengan ID & token baru. Tidak menyalin kehadiran, TTD,
 * arsip, log, override, atau entri Lainnya. Tanggal wajib ditinjau sebelum publikasi.
 */
export function DuplicateDialog({ source, onOpenChange }: { source: { id: string; name: string; startDate: string | null; endDate: string | null }; onOpenChange: (o: boolean) => void }) {
  const api = useAdminApi();
  const router = useRouter();
  const [name, setName] = React.useState(`${source.name} (Salinan)`.slice(0, 300));
  const [shift, setShift] = React.useState("0");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ id: string; exceptions: Exception[] } | null>(null);
  const [key] = React.useState(uuid);
  const ids = React.useId();
  const shiftN = Number.isInteger(Number(shift)) ? Number(shift) : 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await api<{ id: string; exceptions: Exception[] }>(`/api/admin/activities/${source.id}`, { method: "POST", body: { action: "duplicate", createKey: key, name, shiftDays: shiftN } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    if (r.data.exceptions.length === 0) {
      router.push(`/kegiatan/${r.data.id}/wizard`);
      return;
    }
    setResult(r.data);
  }

  function addDaysIso(iso: string | null, n: number): string | null {
    if (!iso) return null;
    const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }

  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title="Duplikasi kegiatan"
      description="Membuat draf baru dari struktur kegiatan ini: konfigurasi, daftar peserta/pengajar (identitas master terkini), jadwal, dan penugasan. QR, kehadiran, tanda tangan, arsip, dan riwayat tidak disalin."
      testId="duplicate-dialog"
      footer={
        result ? (
          <Button type="button" size="sm" onClick={() => router.push(`/kegiatan/${result.id}/wizard`)} data-testid="duplicate-open">
            Buka draf hasil duplikasi
          </Button>
        ) : (
          <>
            <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
              Batal
            </Button>
            <Button type="submit" form={`${ids}-f`} size="sm" loading={busy} loadingLabel="Menduplikasi…" data-testid="duplicate-submit">
              Duplikasi ke draf baru
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="flex flex-col gap-3" data-testid="duplicate-exceptions">
          <Notice tone="warning" title={`${result.exceptions.length} pengecualian perlu ditinjau`}>
            Draf sudah dibuat. Orang yang datanya nonaktif/tidak ditemukan tidak disertakan otomatis.
          </Notice>
          <ul className="divide-y divide-glass-line rounded-[12px] border border-glass-line text-[13px]">
            {result.exceptions.map((x, i) => (
              <li key={i} className="px-3 py-2">
                <span className="font-medium text-fg">{x.name ?? "-"}</span>
                <span className="block text-[12px] text-fg-muted">
                  {LABEL[x.type]}
                  {x.formType ? ` · ${x.formType === "PENGAJAR" ? "Pengajar" : "Peserta"}` : ""}
                  {x.detail ? ` · ${x.detail}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <form id={`${ids}-f`} onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-n`}>Nama kegiatan baru *</Label>
            <Input id={`${ids}-n`} value={name} onChange={(e) => setName(e.target.value)} maxLength={300} />
            <FieldError id={`${ids}-n-err`}>{null}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-s`}>Geser tanggal (hari, opsional)</Label>
            <Input id={`${ids}-s`} type="number" step={1} value={shift} onChange={(e) => setShift(e.target.value)} className="w-32" />
            <p className="text-[12px] text-fg-muted">
              Jadwal baru: {rentang(addDaysIso(source.startDate, shiftN), addDaysIso(source.endDate, shiftN))}. Tanggal tetap wajib ditinjau sebelum publikasi.
            </p>
          </div>
        </form>
      )}
    </Modal>
  );
}
