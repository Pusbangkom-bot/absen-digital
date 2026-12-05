"use client";

import { ArrowDown, ArrowRight, ArrowUp, BedDouble, ChevronDown, History, Lock, MapPin, PackageCheck, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { KIT_LIMITS, LOCATION_MAX, type AuxFormSummary, type AuxFormType, type KitHistory } from "@/modules/activities/client";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ConfirmDialog } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { useAdminApi } from "../admin-context";
import { GateBadge, Notice, nf, ReasonField, tanggal, uuid } from "./shared";

/**
 * M6.1 — Administrasi Pendukung Pelatihan (Seminar Kit & Check-in): pengaturan, editor kit berversi,
 * kartu ringkasan, dan subbagian jadwal. Semua data dari `/api/admin/activities/{id}/pendukung` (tanpa data pribadi).
 */
export type AuxOverview = { forms: AuxFormSummary[]; kitHistory: KitHistory };

export const AUX_META: Record<AuxFormType, { title: string; short: string; icon: typeof PackageCheck; description: string }> = {
  SEMINAR_KIT: { title: "Penerimaan Seminar Kit", short: "Seminar Kit", icon: PackageCheck, description: "Peserta mencentang barang yang benar-benar diterima, lalu menandatangani." },
  CHECKIN: { title: "Check-in Bungalow/Wisma", short: "Check-in", icon: BedDouble, description: "Peserta memilih nama dan menandatangani saat tiba di penginapan." },
};
const AUX_ORDER: AuxFormType[] = ["SEMINAR_KIT", "CHECKIN"];

export function useAuxOverview(activityId: string, refreshKey = 0) {
  const api = useAdminApi();
  const [data, setData] = React.useState<AuxOverview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const load = React.useCallback(async () => {
    const r = await api<AuxOverview>(`/api/admin/activities/${activityId}/pendukung`);
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else setError(r.message);
  }, [api, activityId]);
  React.useEffect(() => {
    let alive = true;
    void api<AuxOverview>(`/api/admin/activities/${activityId}/pendukung`).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setData(r.data);
        setError(null);
      } else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, refreshKey]);
  return { data, error, reload: load };
}

export function windowLabel(w: Pick<NonNullable<AuxFormSummary["window"]>, "startDate" | "startTime" | "endDate" | "endTime">): string {
  return w.startDate === w.endDate ? `${tanggal(w.startDate)} · ${w.startTime}–${w.endTime} WIB` : `${tanggal(w.startDate)} ${w.startTime} – ${tanggal(w.endDate)} ${w.endTime} WIB`;
}

// ── Pengaturan (Workspace & Wizard) ───────────────────────────────────────────

/** Bagian "Administrasi Pendukung Pelatihan (opsional)" — dipakai di Wizard (langkah Absensi) dan Pengaturan. */
export function AuxSettingsPanel({ activityId, published, onChanged, refreshKey = 0 }: { activityId: string; published: boolean; onChanged?: () => void; refreshKey?: number }) {
  const { data, error, reload } = useAuxOverview(activityId, refreshKey);
  const changed = React.useCallback(() => {
    void reload();
    onChanged?.();
  }, [reload, onChanged]);
  return (
    <section className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="aux-settings-title" data-testid="aux-settings">
      <div className="flex flex-col gap-1">
        <h2 id="aux-settings-title" className="text-[11.5px] font-semibold uppercase tracking-[0.14em] text-accent-fg">
          Administrasi Pendukung Pelatihan (opsional)
        </h2>
        <p className="text-[12.5px] text-fg-muted">Daftar terpisah dari kehadiran pembelajaran: tidak memengaruhi progres, penyebut, maupun dokumen peserta/pengajar. Peserta yang berhak = daftar peserta pelatihan ini.</p>
      </div>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {!data ? <p className="text-[13px] text-fg-muted">Memuat…</p> : null}
      {data ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {AUX_ORDER.map((t) => (
            <AuxFormSettings key={`${t}-${data.forms.find((f) => f.type === t)?.version ?? 0}`} activityId={activityId} type={t} form={data.forms.find((f) => f.type === t) ?? null} history={t === "SEMINAR_KIT" ? data.kitHistory : []} published={published} onChanged={changed} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function AuxFormSettings({ activityId, type, form, history, published, onChanged }: { activityId: string; type: AuxFormType; form: AuxFormSummary | null; history: KitHistory; published: boolean; onChanged: () => void }) {
  const api = useAdminApi();
  const meta = AUX_META[type];
  const [optimistic, setOptimistic] = React.useState<boolean | null>(null);
  const enabled = optimistic ?? !!form?.enabled;
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const ids = React.useId();

  async function toggle(on: boolean) {
    setBusy(true);
    setMsg(null);
    setOptimistic(on);
    const r = await api(`/api/admin/activities/${activityId}/pendukung`, { method: "POST", body: { action: on ? "enable" : "disable", formType: type } });
    setBusy(false);
    if (!r.ok) {
      setOptimistic(null);
      setMsg({ tone: "danger", text: r.message });
      return;
    }
    setMsg({ tone: "success", text: on ? `${meta.title} diaktifkan. QR tersedia setelah konfigurasi lengkap${published ? "" : " dan kegiatan dipublikasikan"}.` : `${meta.title} dinonaktifkan. QR tidak dapat dipakai sampai diaktifkan kembali.` });
    onChanged();
  }

  return (
    <article className={cn("flex flex-col gap-4 rounded-[14px] border p-4", enabled ? "border-accent/40 bg-surface/60" : "border-glass-line bg-surface/40")} aria-labelledby={`${ids}-t`} data-testid={`aux-form-${type}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-accent/40 bg-accent-soft text-accent-fg">
            <meta.icon className="size-[18px]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 id={`${ids}-t`} className="text-[14.5px] font-semibold text-fg">
              {meta.title}
            </h3>
            <p className="text-[12.5px] text-fg-muted">{meta.description}</p>
          </div>
        </div>
        <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-[12.5px] font-medium text-fg">
          <input
            type="checkbox"
            role="switch"
            checked={enabled}
            disabled={busy || (enabled && !!form?.hasEvidence)}
            onChange={(e) => void toggle(e.target.checked)}
            className="size-4 accent-[var(--accent)]"
            aria-describedby={enabled && form?.hasEvidence ? `${ids}-lock` : undefined}
            data-testid={`aux-toggle-${type}`}
          />
          {enabled ? "Aktif" : "Nonaktif"}
        </label>
      </div>
      {enabled && form?.hasEvidence ? (
        <p id={`${ids}-lock`} className="text-[12px] text-fg-muted">
          Tidak dapat dinonaktifkan karena sudah ada tanda tangan (termasuk yang telah dihapus dari daftar aktif).
        </p>
      ) : null}
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      {enabled && form?.enabled ? (
        <>
          {form.readiness.issues.length ? (
            <Notice tone="warning" title="Belum siap dibuka" testId={`aux-issues-${type}`}>
              <ul className="list-disc pl-4">
                {form.readiness.issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </Notice>
          ) : null}
          {type === "CHECKIN" ? <LocationEditor activityId={activityId} form={form} onChanged={onChanged} /> : null}
          <WindowEditor activityId={activityId} type={type} form={form} published={published} onChanged={onChanged} />
          {type === "SEMINAR_KIT" ? <KitEditor activityId={activityId} form={form} history={history} onChanged={onChanged} /> : null}
        </>
      ) : null}
    </article>
  );
}

function WindowEditor({ activityId, type, form, published, onChanged }: { activityId: string; type: AuxFormType; form: AuxFormSummary; published: boolean; onChanged: () => void }) {
  const api = useAdminApi();
  const w = form.window;
  const [v, setV] = React.useState({ startDate: w?.startDate ?? "", startTime: w?.startTime ?? "07:00", endDate: w?.endDate ?? w?.startDate ?? "", endTime: w?.endTime ?? "10:00" });
  const [reason, setReason] = React.useState("");
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [msg, setMsg] = React.useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [confirmErr, setConfirmErr] = React.useState<string | null>(null);
  const ids = React.useId();
  // Alasan wajib setelah publikasi atau bila sudah ada catatan — SAMA dengan aturan server (`setAuxWindow`), termasuk
  // saat jadwal diatur PERTAMA KALI pada kegiatan terpublikasi (M8 Final Recovery: sebelumnya klien tidak meminta
  // alasan sehingga server menolak dan penolakan tidak tampil). Diminta lewat satu dialog (sebelum → sesudah).
  const needReason = published || form.hasEvidence;
  const dirty = !w || v.startDate !== w.startDate || v.startTime !== w.startTime || v.endDate !== w.endDate || v.endTime !== w.endTime;

  async function submit(withReason: string | null) {
    setBusy(true);
    setMsg(null);
    setConfirmErr(null);
    const r = await api(`/api/admin/activities/${activityId}/pendukung`, { method: "POST", body: { action: "window", formType: type, ...v, reason: withReason } });
    setBusy(false);
    if (!r.ok) {
      setFields(r.fields ?? {});
      // Penolakan SELALU ditampilkan (tanpa sukses palsu, tanpa gagal senyap): galat alasan → dialog alasan terbuka
      // dengan pesannya; galat lain (tanggal/jam, konflik, sesi) → dialog ditutup dan pesan + field ditandai.
      if (r.fields?.reason) {
        setConfirm(true);
        setConfirmErr(r.fields.reason);
        return;
      }
      setConfirm(false);
      setMsg({ tone: "danger", text: r.message });
      return;
    }
    setFields({});
    setReason("");
    setConfirm(false);
    setMsg({ tone: "success", text: w ? "Jadwal pengisian diubah. Catatan yang sudah ada tidak berubah." : "Jadwal pengisian disimpan." });
    onChanged();
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (needReason) {
      setConfirmErr(null);
      setConfirm(true);
      return;
    }
    void submit(null);
  }

  const fmt = (x: { startDate: string; startTime: string; endDate: string; endTime: string }) => windowLabel(x);

  return (
    <form onSubmit={save} className="flex flex-col gap-3" aria-label={`Jadwal pengisian ${AUX_META[type].title}`} noValidate data-testid={`aux-window-${type}`}>
      <p id={`${ids}-t`} className="text-[13px] font-medium text-fg">
        Jadwal pengisian *
      </p>
      <p className="text-[12px] text-fg-muted">Satu jendela pengisian; boleh dimulai sebelum tanggal pelatihan (mis. H-1) dan melewati tengah malam. Maksimal 31 hari.</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            ["startDate", "Tanggal mulai", "date"],
            ["startTime", "Jam mulai", "time"],
            ["endDate", "Tanggal selesai", "date"],
            ["endTime", "Jam selesai", "time"],
          ] as const
        ).map(([k, label, t]) => (
          <div key={k} className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={`${ids}-${k}`}>{label}</Label>
            <Input id={`${ids}-${k}`} type={t} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} aria-invalid={fields[k] ? true : undefined} aria-describedby={fields[k] ? `${ids}-${k}-err` : undefined} />
            <FieldError id={`${ids}-${k}-err`}>{fields[k]}</FieldError>
          </div>
        ))}
      </div>
      {fields.window ? <FieldError id={`${ids}-w-err`}>{fields.window}</FieldError> : null}
      {needReason ? <p className="text-[12px] text-fg-muted">Kegiatan sudah dipublikasikan: jadwal disimpan dengan alasan singkat dan dicatat di riwayat. Catatan yang sudah ada tidak berubah.</p> : null}
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="secondary" loading={busy && !confirm} disabled={!dirty || busy} data-testid={`aux-window-save-${type}`}>
          {needReason ? (w ? "Ubah jadwal…" : "Simpan jadwal…") : "Simpan jadwal"}
        </Button>
      </div>
      {needReason ? (
        <ConfirmDialog
          open={confirm}
          onOpenChange={(o) => {
            if (!busy) setConfirm(o);
          }}
          tone="primary"
          title={w ? "Ubah jadwal pengisian?" : "Simpan jadwal pengisian?"}
          confirmLabel={w ? "Ubah jadwal" : "Simpan jadwal"}
          busy={busy}
          error={confirmErr}
          onConfirm={() => void submit(reason)}
          description={
            <div className="flex flex-col gap-2" data-testid="aux-window-confirm">
              <p>{AUX_META[type].title}. QR tetap sama; jadwal baru berlaku untuk pengisian berikutnya.</p>
              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 rounded-[10px] border border-glass-line bg-surface-muted/60 px-3 py-2 text-[12.5px]">
                <span className="text-fg-muted">Sebelum</span>
                <span className="text-fg">{w ? fmt(w) : "Belum diatur"}</span>
                <span className="text-fg-muted">
                  <ArrowRight className="inline size-3.5" aria-hidden="true" /> Sesudah
                </span>
                <span className="font-medium text-fg">{fmt(v)}</span>
              </div>
              {form.hasEvidence ? <p>Sudah ada catatan. Waktu pengisian, tanda tangan, dan checklist yang tersimpan tidak diubah.</p> : null}
            </div>
          }
        >
          <div className="mt-4">
            <ReasonField
              id={`${ids}-r`}
              value={reason}
              onChange={(x) => {
                setReason(x);
                setConfirmErr(null);
              }}
              label="Alasan perubahan jadwal *"
              error={null}
            />
          </div>
        </ConfirmDialog>
      ) : null}
    </form>
  );
}

function LocationEditor({ activityId, form, onChanged }: { activityId: string; form: AuxFormSummary; onChanged: () => void }) {
  const api = useAdminApi();
  const [loc, setLoc] = React.useState(form.location ?? "");
  const [err, setErr] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setOk(false);
    const r = await api(`/api/admin/activities/${activityId}/pendukung`, { method: "POST", body: { action: "location", location: loc } });
    setBusy(false);
    if (!r.ok) {
      setErr(r.fields?.location ?? r.message);
      return;
    }
    setErr(null);
    setOk(true);
    onChanged();
  }
  return (
    <form onSubmit={save} className="flex flex-col gap-1.5" noValidate data-testid="aux-location">
      <Label htmlFor={`${ids}-l`}>Lokasi check-in *</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <Input id={`${ids}-l`} value={loc} onChange={(e) => setLoc(e.target.value)} maxLength={LOCATION_MAX} disabled={form.locationLocked} className="pl-9" placeholder="Nama bungalow/wisma" aria-invalid={err ? true : undefined} aria-describedby={`${ids}-h${err ? ` ${ids}-e` : ""}`} />
        </div>
        <Button type="submit" size="sm" variant="secondary" loading={busy} disabled={form.locationLocked || busy || loc.trim() === (form.location ?? "")}>
          Simpan lokasi
        </Button>
      </div>
      {form.locationLocked ? (
        <p id={`${ids}-h`} className="flex items-start gap-1.5 text-[12px] text-fg-muted" data-testid="aux-location-locked">
          <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>Lokasi tidak dapat diubah karena sudah terdapat catatan check-in.</span>
        </p>
      ) : (
        <p id={`${ids}-h`} className="text-[12px] text-fg-muted">
          Ditampilkan pada form publik dan PDF (baris Lokasi). Bukan isian peserta.
        </p>
      )}
      <FieldError id={`${ids}-e`}>{err}</FieldError>
      {ok ? <p className="text-[12.5px] text-fg">Lokasi disimpan.</p> : null}
    </form>
  );
}

type DraftItem = { key: string; id: string | null; label: string };

function KitEditor({ activityId, form, history, onChanged }: { activityId: string; form: AuxFormSummary; history: KitHistory; onChanged: () => void }) {
  const api = useAdminApi();
  const initial = React.useMemo<DraftItem[]>(() => (form.kit?.items ?? []).map((i) => ({ key: i.id, id: i.id, label: i.label })), [form.kit]);
  const [items, setItems] = React.useState<DraftItem[]>(initial.length ? initial : [{ key: uuid(), id: null, label: "" }]);
  const [msg, setMsg] = React.useState<{ tone: "success" | "danger" | "warning"; text: string } | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [showHistory, setShowHistory] = React.useState(false);
  const ids = React.useId();
  const signed = form.activeRecords > 0 || form.hasEvidence;
  const dirty = JSON.stringify(items.map((i) => [i.id, i.label.trim()])) !== JSON.stringify(initial.map((i) => [i.id, i.label]));

  function update(i: number, patch: Partial<DraftItem>) {
    setItems((cur) => cur.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }
  function move(i: number, d: -1 | 1) {
    setItems((cur) => {
      const n = [...cur];
      const [x] = n.splice(i, 1);
      n.splice(i + d, 0, x!);
      return n;
    });
  }

  async function save() {
    setBusy(true);
    setMsg(null);
    const r = await api<{ versionNo: number; changed: boolean }>(`/api/admin/activities/${activityId}/pendukung`, { method: "POST", body: { action: "kit", expectedVersionNo: form.kit?.versionNo ?? null, items: items.map((i) => ({ id: i.id, label: i.label })) } });
    setBusy(false);
    if (!r.ok) {
      setFields(r.fields ?? {});
      setMsg({ tone: r.code === "VERSION_CONFLICT" ? "warning" : "danger", text: r.code === "VERSION_CONFLICT" ? "Daftar barang telah diubah di tempat lain. Muat ulang untuk melihat versi terbaru." : r.message });
      return;
    }
    setFields({});
    setMsg({ tone: "success", text: r.data.changed ? `Disimpan sebagai Versi ${r.data.versionNo}. Penerimaan yang sudah ditandatangani tetap memakai versinya.` : "Tidak ada perubahan." });
    onChanged();
  }

  return (
    <div className="flex flex-col gap-3" data-testid="kit-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-fg">
          Daftar Barang Seminar Kit *{" "}
          {form.kit ? (
            <Badge tone="gold" className="ml-1">
              Versi {form.kit.versionNo}
            </Badge>
          ) : null}
        </p>
        <span className="text-[12px] tabular-nums text-fg-muted" data-testid="kit-count">
          {items.length} dari {KIT_LIMITS.maxItems} barang
        </span>
      </div>
      {signed ? (
        <Notice tone="info">Sudah ada penerimaan bertanda tangan. Perubahan disimpan sebagai versi baru; bukti lama tidak berubah dan barang baru dianggap tidak berlaku untuk penerimaan lama.</Notice>
      ) : null}
      <ol className="flex flex-col gap-2" aria-label="Daftar barang">
        {items.map((it, i) => (
          <li key={it.key} className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-2 sm:grid-cols-[1.5rem_minmax(0,1fr)_auto]">
            <span className="mt-2.5 text-right text-[12.5px] tabular-nums text-fg-muted">{i + 1}.</span>
            <div className="min-w-0">
              <Input
                value={it.label}
                onChange={(e) => update(i, { label: e.target.value })}
                maxLength={Math.max(KIT_LIMITS.labelMax, it.label.length)}
                aria-label={`Nama barang ${i + 1}`}
                placeholder="Nama barang"
                data-testid="kit-item-input"
                aria-invalid={fields[`item${i}`] || it.label.trim().length > KIT_LIMITS.labelMax ? true : undefined}
                aria-describedby={`${ids}-c${i}${fields[`item${i}`] ? ` ${ids}-e${i}` : ""}`}
              />
              <div className="mt-1 flex items-start justify-between gap-2">
                <FieldError id={`${ids}-e${i}`}>{fields[`item${i}`] ?? (it.label.trim().length > KIT_LIMITS.labelMax ? `Maksimal ${KIT_LIMITS.labelMax} karakter.` : null)}</FieldError>
                {/* Penghitung hanya saat mendekati batas (tidak meramaikan daftar pendek). */}
                <span id={`${ids}-c${i}`} className={cn("ml-auto text-[11.5px] tabular-nums", it.label.trim().length >= 60 ? (it.label.trim().length > KIT_LIMITS.labelMax ? "text-danger" : "text-fg-muted") : "sr-only")} data-testid="kit-char-count">
                  {it.label.trim().length}/{KIT_LIMITS.labelMax} karakter
                </span>
              </div>
            </div>
            {/* Ponsel: tombol urut/hapus di bawah input agar nama barang tetap lebar; ≥ 640 px: di samping. */}
            <div className="col-start-2 -mt-1 flex justify-end gap-0.5 sm:col-start-auto sm:mt-0">
              <Button type="button" size="sm" variant="ghost" className="px-2" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Naikkan barang ${i + 1}`}>
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button type="button" size="sm" variant="ghost" className="px-2" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`Turunkan barang ${i + 1}`}>
                <ArrowDown aria-hidden="true" />
              </Button>
              <Button type="button" size="sm" variant="ghost" className="px-2 text-danger" onClick={() => setItems((cur) => cur.filter((_, j) => j !== i))} disabled={items.length === 1} aria-label={`Hapus barang ${i + 1} dari daftar`}>
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          </li>
        ))}
      </ol>
      {fields.items ? <FieldError id={`${ids}-items`}>{fields.items}</FieldError> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => setItems((cur) => [...cur, { key: uuid(), id: null, label: "" }])} disabled={items.length >= KIT_LIMITS.maxItems} aria-describedby={items.length >= KIT_LIMITS.maxItems ? `${ids}-max` : undefined} data-testid="kit-add">
            <Plus aria-hidden="true" /> Tambah barang
          </Button>
          {items.length >= KIT_LIMITS.maxItems ? (
            <span id={`${ids}-max`} className="text-[12px] text-fg-muted" data-testid="kit-max">
              Batas {KIT_LIMITS.maxItems} barang tercapai.
            </span>
          ) : null}
        </div>
        <Button type="button" size="sm" onClick={() => void save()} loading={busy} disabled={!dirty || busy} data-testid="kit-save">
          Simpan daftar barang
        </Button>
      </div>
      {msg ? <Notice tone={msg.tone} testId="kit-msg">{msg.text}</Notice> : null}
      {history.length ? (
        <div className="rounded-[12px] border border-glass-line">
          <button type="button" onClick={() => setShowHistory((x) => !x)} aria-expanded={showHistory} className="flex w-full items-center justify-between gap-2 rounded-[12px] px-3.5 py-2.5 text-left text-[13px] font-medium text-fg hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus" data-testid="kit-history-toggle">
            <span className="inline-flex items-center gap-2">
              <History className="size-4 text-fg-muted" aria-hidden="true" /> Riwayat versi ({history.length})
            </span>
            <ChevronDown className={cn("size-4 text-fg-muted transition-transform motion-reduce:transition-none", showHistory && "rotate-180")} aria-hidden="true" />
          </button>
          {showHistory ? (
            <ol className="flex flex-col divide-y divide-glass-line border-t border-glass-line" data-testid="kit-history">
              {history.map((h) => (
                <li key={h.versionNo} className="px-3.5 py-2.5 text-[12.5px]">
                  <p className="font-medium text-fg">
                    Versi {h.versionNo} · {nf.format(h.receipts)} penerimaan aktif
                  </p>
                  <p className="text-fg-muted">{new Date(h.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium", timeStyle: "short" })} WIB</p>
                  <p className="mt-1 break-words text-fg">{h.items.map((i) => i.label).join(" · ")}</p>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ── Ringkasan ──────────────────────────────────────────────────────────────────

/** Kartu ringkas form pendukung yang aktif (Ringkasan). */
export function AuxSummaryCards({ activityId, refreshKey = 0, onOpen }: { activityId: string; refreshKey?: number; onOpen?: (tab: "monitoring" | "pengaturan") => void }) {
  const { data } = useAuxOverview(activityId, refreshKey);
  const forms = (data?.forms ?? []).filter((f) => f.enabled);
  if (!forms.length) return null;
  return (
    <section aria-label="Administrasi pendukung" className="grid gap-4 md:grid-cols-2" data-testid="aux-summary">
      {forms.map((f) => {
        const meta = AUX_META[f.type];
        return (
          <article key={f.id} className="glass flex flex-col gap-3 rounded-[var(--radius-card)] p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <meta.icon className="size-5 shrink-0 text-accent-fg" aria-hidden="true" />
                <h3 className="text-[14.5px] font-semibold text-fg">{meta.title}</h3>
              </div>
              {f.gate ? <GateBadge state={f.gate.state} manual={f.gate.manual} mode={f.gate.mode} /> : <Badge tone="warning">Belum siap</Badge>}
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-fg-muted">Jadwal</dt>
              <dd className="text-fg">{f.window ? windowLabel(f.window) : "Belum diatur"}</dd>
              {f.type === "CHECKIN" ? (
                <>
                  <dt className="text-fg-muted">Lokasi</dt>
                  <dd className="break-words text-fg">{f.location ?? "Belum diisi"}</dd>
                </>
              ) : (
                <>
                  <dt className="text-fg-muted">Barang</dt>
                  <dd className="text-fg">{f.kit ? `${f.kit.items.length} barang · Versi ${f.kit.versionNo}` : "Belum diatur"}</dd>
                </>
              )}
              <dt className="text-fg-muted">Tanda tangan</dt>
              <dd className="tabular-nums text-fg">{nf.format(f.activeRecords)} aktif</dd>
            </dl>
            {f.readiness.issues.length ? <p className="text-[12.5px] text-fg-muted">{f.readiness.issues.join(" ")}</p> : null}
            {onOpen ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => onOpen("monitoring")}>
                  Monitoring
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => onOpen("pengaturan")}>
                  Atur
                </Button>
              </div>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}

// ── Jadwal: subbagian Administrasi Pendukung + kontrol buka/tutup ─────────────

export function AuxScheduleSection({ activityId, published, refreshKey = 0, onChanged, onConfigure }: { activityId: string; published: boolean; refreshKey?: number; onChanged?: () => void; onConfigure?: () => void }) {
  const api = useAdminApi();
  const { data, reload } = useAuxOverview(activityId, refreshKey);
  const [target, setTarget] = React.useState<{ form: AuxFormSummary; mode: "IKUTI_JADWAL" | "PAKSA_BUKA" | "PAKSA_TUTUP" } | null>(null);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  const forms = (data?.forms ?? []).filter((f) => f.enabled);
  if (!forms.length) return null;

  async function apply() {
    if (!target?.form.window) return;
    setBusy(true);
    const r = await api(`/api/admin/activities/${activityId}/sessions`, { method: "POST", body: { action: "gate", sessionId: target.form.window.sessionId, formId: target.form.id, mode: target.mode, reason: reason || null } });
    setBusy(false);
    if (!r.ok) {
      setErr(r.fields?.reason ?? r.message);
      return;
    }
    setTarget(null);
    setReason("");
    setErr(null);
    void reload();
    onChanged?.();
  }

  const MODE_TEXT = { IKUTI_JADWAL: "Ikuti jadwal", PAKSA_BUKA: "Buka sekarang", PAKSA_TUTUP: "Tutup sekarang" } as const;
  return (
    <section className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby={`${ids}-t`} data-testid="aux-schedule">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
            Administrasi Pendukung
          </h2>
          <p className="text-[12.5px] text-fg-muted">Jendela pengisian terpisah dari sesi pembelajaran; tidak dihitung sebagai sesi.</p>
        </div>
        {onConfigure ? (
          <Button type="button" size="sm" variant="ghost" onClick={onConfigure}>
            Atur di Pengaturan
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col divide-y divide-glass-line">
        {forms.map((f) => {
          const meta = AUX_META[f.type];
          return (
            <li key={f.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 md:flex-row md:items-center md:justify-between">
              <div className="flex min-w-0 items-start gap-2.5">
                <meta.icon className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-fg">{meta.title}</p>
                  <p className="text-[12.5px] text-fg-muted">
                    {f.window ? windowLabel(f.window) : "Jadwal belum diatur"}
                    {f.type === "CHECKIN" && f.location ? ` · ${f.location}` : ""}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {f.gate ? <GateBadge state={f.gate.state} manual={f.gate.manual} mode={f.gate.mode} /> : <Badge tone="warning">Belum siap</Badge>}
                {published && f.window ? (
                  (["PAKSA_BUKA", "PAKSA_TUTUP", "IKUTI_JADWAL"] as const)
                    .filter((m) => m !== f.gate?.mode && !(m === "PAKSA_BUKA" && !f.readiness.ready))
                    .map((m) => (
                      <Button key={m} type="button" size="sm" variant="secondary" onClick={() => { setTarget({ form: f, mode: m }); setErr(null); }} data-testid={`aux-gate-${f.type}-${m}`}>
                        {MODE_TEXT[m]}
                      </Button>
                    ))
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {target ? (
        <div className="flex flex-col gap-3 rounded-[12px] border border-accent/40 bg-surface/60 p-4" role="group" aria-label="Konfirmasi perubahan status">
          <p className="text-[13.5px] font-medium text-fg">
            {MODE_TEXT[target.mode]} — {AUX_META[target.form.type].title}
          </p>
          <ReasonField id={`${ids}-r`} value={reason} onChange={setReason} label="Alasan *" error={err} />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setTarget(null)}>
              Batal
            </Button>
            <Button type="button" size="sm" onClick={() => void apply()} loading={busy} data-testid="aux-gate-confirm">
              Terapkan
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
