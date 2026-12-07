"use client";

import { ArrowLeft, ArrowRight, Check, CircleAlert, CloudOff, Info, Loader2, LogOut, PartyPopper, RefreshCw, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import type { AuxFormSummary } from "@/modules/activities/client";
import { CATEGORIES, type ActivityKind, type CategoryCode } from "@/modules/activities/client";
import { Button, buttonVariants } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ConfirmDialog } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { RosterPanel } from "./roster-panel";
import { AuxSettingsPanel } from "./aux-admin";
import { GateBoard, NonTrainingSchedule, ToleranceSettings, TrainingSchedule } from "./schedule-panel";
import { jamDariIso, Notice, nf, rentang, uuid } from "./shared";

export type ActivityDetail = {
  id: string;
  kind: ActivityKind;
  category: { code: CategoryCode; name: string; sourceCode: string; sourceName: string; form: string | null; label: string; legacy: boolean };
  activityForm: string | null;
  name: string;
  organizer: { id: string; name: string; active: boolean } | null;
  organizerName: string | null;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  status: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  attendanceMode: "SEKALI" | "HARIAN" | null;
  allowOther: boolean;
  datesReviewed: boolean;
  duplicatedFrom: { id: string; name: string } | null;
  wizardStep: number;
  version: number;
  updatedAt: string;
  forms: Array<{ id: string; type: "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER"; openBeforeMin: number; closeAfterMin: number; version: number }>;
  counts: { participants: number; teachers: number; speakers: number; sessions: number; cancelledSessions: number; others: number };
  /** M9.4.1: status daftar hadir Narasumber khusus kategori FGD. */
  narasumber: { supported: boolean; enabled: boolean; formId: string | null; count: number; activeRecords: number; hasEvidence: boolean };
  timeLabel: "TERJADWAL" | "BERLANGSUNG" | "SELESAI" | null;
  /** M6.1: form pendukung (Seminar Kit / Check-in). */
  auxForms?: AuxFormSummary[];
  /** M7: tujuan kegiatan & siklus final. */
  trial?: { source: "ADMIN_NO_RECORDS" | "PO_AUTHORIZATION"; markedAt: string } | null;
  cleared?: boolean;
  finalVersionNo?: number | null;
};
type Issue = { code: string; message: string; step: 1 | 2 | 3 | 4; sessionIds?: string[] };
type Check = { errors: Issue[]; warnings: Issue[]; ackKey: string };
type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; at: string } | { kind: "failed"; message: string } | { kind: "conflict" } | { kind: "invalid"; message: string };
type Info = { name: string; organizerId: string; startDate: string; endDate: string; location: string; activityForm: string };
type InfoErrors = Partial<Record<"name" | "organizer" | "startDate" | "endDate" | "location" | "category" | "activityForm", string>>;

const STEPS = ["Informasi", "Peserta", "Jadwal", "Absensi", "Publikasi"] as const;

function infoOf(a: ActivityDetail | null): Info {
  return { name: a?.name ?? "", organizerId: a?.organizer?.id ?? "", startDate: a?.startDate ?? "", endDate: a?.endDate ?? "", location: a?.location ?? "", activityForm: a?.activityForm ?? "" };
}

/**
 * SMART ACTIVITY WIZARD (lampiran UX M3, CF-20 → satu halaman bertahap). Draf disimpan di SERVER secara otomatis
 * (debounce untuk teks, transaksi untuk mutasi), versi optimistik mencegah dua perangkat saling menimpa,
 * tidak ada PII di localStorage. Publikasi hanya setelah validasi server akhir.
 */
export function ActivityWizard({ initial, organizers }: { initial: ActivityDetail | null; organizers: Array<{ id: string; name: string }> }) {
  const api = useAdminApi();
  const router = useRouter();
  const [activity, setActivity] = React.useState<ActivityDetail | null>(initial);
  const [step, setStep] = React.useState<number>(initial ? Math.min(Math.max(initial.wizardStep, 1), 5) : 1);
  const [info, setInfo] = React.useState<Info>(infoOf(initial));
  const [errors, setErrors] = React.useState<InfoErrors>({});
  const [save, setSave] = React.useState<SaveState>({ kind: "idle" });
  const [creating, setCreating] = React.useState(false);
  const [pendingCategory, setPendingCategory] = React.useState<{ code: CategoryCode; message: string } | null>(null);
  const [exitError, setExitError] = React.useState<string | null>(null);
  const [childKey, setChildKey] = React.useState(0);
  const createKey = React.useRef<string | null>(null);
  const versionRef = React.useRef(initial?.version ?? 0);
  const pending = React.useRef<Record<string, unknown>>({});
  const timer = React.useRef<number | null>(null);
  const chain = React.useRef<Promise<boolean>>(Promise.resolve(true));
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const ids = React.useId();
  const id = activity?.id ?? null;
  const training = activity?.kind === "PELATIHAN";

  const reload = React.useCallback(async () => {
    if (!id) return;
    const r = await api<{ activity: ActivityDetail }>(`/api/admin/activities/${id}`);
    if (r.ok) {
      setActivity(r.data.activity);
      versionRef.current = r.data.activity.version;
    }
  }, [api, id]);

  /** Kirim perubahan tertunda (berurutan). Mengembalikan true hanya bila server mengonfirmasi. */
  const flush = React.useCallback((): Promise<boolean> => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const run = async (): Promise<boolean> => {
      if (!id) return true;
      const patch = pending.current;
      if (Object.keys(patch).length === 0) return true;
      pending.current = {};
      setSave({ kind: "saving" });
      const r = await api<{ version: number }>(`/api/admin/activities/${id}`, { method: "POST", body: { action: "update", version: versionRef.current, patch } });
      if (r.ok) {
        versionRef.current = r.data.version;
        setErrors({});
        setSave({ kind: "saved", at: new Date().toISOString() });
        return true;
      }
      pending.current = { ...patch, ...pending.current };
      if (r.code === "VERSION_CONFLICT") setSave({ kind: "conflict" });
      else if (r.code === "VALIDATION_FAILED" && r.fields) {
        setErrors(r.fields as InfoErrors);
        setSave({ kind: "invalid", message: r.message });
      } else setSave({ kind: "failed", message: r.message });
      return false;
    };
    chain.current = chain.current.then(run, run);
    return chain.current;
  }, [api, id]);

  function queue(patch: Record<string, unknown>, delay = 800) {
    pending.current = { ...pending.current, ...patch };
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), delay);
  }

  function setField<K extends keyof Info>(k: K, v: string) {
    setInfo((x) => ({ ...x, [k]: v }));
    setErrors((e) => ({ ...e, [k === "organizerId" ? "organizer" : k]: undefined }));
    if (!id) return;
    const map: Record<keyof Info, string> = { name: "name", organizerId: "organizerId", startDate: "startDate", endDate: "endDate", location: "location", activityForm: "activityForm" };
    const value = v === "" && k !== "name" ? null : v;
    queue({ [map[k]]: value }, k === "name" || k === "location" || k === "activityForm" ? 800 : 150);
  }

  // Simpan sebelum menutup tab/peramban bila masih ada perubahan tertunda.
  React.useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (Object.keys(pending.current).length > 0 || save.kind === "saving") {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [flush, save.kind]);

  async function chooseCategory(code: CategoryCode, confirmReset = false) {
    setErrors((e) => ({ ...e, category: undefined }));
    if (!id) {
      if (creating) return;
      setCreating(true);
      createKey.current ??= uuid();
      const r = await api<{ id: string }>("/api/admin/activities", { method: "POST", body: { createKey: createKey.current, categoryCode: code } });
      if (!r.ok) {
        setCreating(false);
        setErrors({ category: r.message });
        return;
      }
      const d = await api<{ activity: ActivityDetail }>(`/api/admin/activities/${r.data.id}`);
      setCreating(false);
      if (d.ok) {
        setActivity(d.data.activity);
        versionRef.current = d.data.activity.version;
        window.history.replaceState(null, "", `/kegiatan/${r.data.id}/wizard`);
        setSave({ kind: "saved", at: new Date().toISOString() });
        // Isian yang sudah diketik sebelum draf terbentuk ikut disimpan.
        const typed: Record<string, unknown> = {};
        if (info.name) typed.name = info.name;
        if (info.organizerId) typed.organizerId = info.organizerId;
        if (info.startDate) typed.startDate = info.startDate;
        if (info.endDate) typed.endDate = info.endDate;
        if (info.location) typed.location = info.location;
        if (info.activityForm && code === "LAINNYA") typed.activityForm = info.activityForm;
        if (Object.keys(typed).length) {
          pending.current = typed;
        }
      }
      return;
    }
    if (activity && activity.category.code === code) return;
    await flush();
    setSave({ kind: "saving" });
    const r = await api<{ version: number; reset: boolean }>(`/api/admin/activities/${id}`, { method: "POST", body: { action: "category", version: versionRef.current, categoryCode: code, confirmReset } });
    if (!r.ok) {
      if (r.fields?.category === "CONFIRM_RESET") {
        setSave({ kind: "saved", at: new Date().toISOString() });
        setPendingCategory({ code, message: r.message });
        return;
      }
      setSave(r.code === "VERSION_CONFLICT" ? { kind: "conflict" } : { kind: "failed", message: r.message });
      return;
    }
    versionRef.current = r.data.version;
    setPendingCategory(null);
    setSave({ kind: "saved", at: new Date().toISOString() });
    await reload();
    setChildKey((x) => x + 1);
  }

  // Draf yang baru dibuat: kirim isian yang sudah diketik sebelumnya.
  React.useEffect(() => {
    if (id && Object.keys(pending.current).length) void flush();
  }, [id, flush]);

  function validateStep1(): boolean {
    const e: InfoErrors = {};
    if (!activity) e.category = "Pilih jenis kegiatan.";
    if (!info.name.trim()) e.name = "Nama kegiatan wajib diisi.";
    if (!info.organizerId) e.organizer = "Unit penyelenggara wajib dipilih.";
    if (!info.startDate) e.startDate = "Tanggal mulai wajib diisi.";
    if (!info.endDate) e.endDate = "Tanggal selesai wajib diisi.";
    if (info.startDate && info.endDate && info.endDate < info.startDate) e.endDate = "Tanggal selesai tidak boleh sebelum tanggal mulai.";
    setErrors(e);
    if (Object.keys(e).length) {
      window.setTimeout(() => document.querySelector<HTMLElement>(`[data-wizard] [aria-invalid=true], [data-wizard] [data-error=true]`)?.focus(), 0);
      return false;
    }
    return true;
  }

  async function go(next: number) {
    if (next > step && step === 1 && !validateStep1()) return;
    if (!id) return;
    pending.current = { ...pending.current, wizardStep: Math.max(next, 1) };
    const ok = await flush();
    if (!ok) return;
    await reload();
    setStep(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => headingRef.current?.focus(), 50);
  }

  async function saveAndExit() {
    setExitError(null);
    if (id) pending.current = { ...pending.current, wizardStep: step };
    const ok = await flush();
    if (!ok) {
      setExitError("Perubahan terakhir belum tersimpan di server. Coba lagi atau tetap di halaman ini.");
      return;
    }
    router.push("/kegiatan");
  }

  async function reloadAfterConflict() {
    pending.current = {};
    await reload();
    const r = id ? await api<{ activity: ActivityDetail }>(`/api/admin/activities/${id}`) : null;
    if (r?.ok) setInfo(infoOf(r.data.activity));
    setSave({ kind: "idle" });
  }

  const [dataTick, setDataTick] = React.useState(0);
  const onChildChange = React.useCallback(() => {
    void reload();
    setDataTick((x) => x + 1);
  }, [reload]);
  const getVersion = React.useCallback(() => versionRef.current, []);
  const published = activity?.status === "DIPUBLIKASIKAN";

  return (
    <div className="flex flex-col gap-5" data-wizard>
      <section className="glass relative overflow-hidden rounded-[var(--radius-panel)] px-5 py-5 sm:px-7">
        <div aria-hidden="true" className="hairline-gold absolute inset-x-6 bottom-0 h-px" />
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <nav aria-label="Lokasi" className="text-[12px] text-fg-muted">
              <Link href="/kegiatan" className="hover:text-fg hover:underline">
                Kegiatan
              </Link>{" "}
              / {activity ? "Draf kegiatan" : "Buat Kegiatan Baru"}
            </nav>
            <h1 ref={headingRef} tabIndex={-1} className="mt-1 break-words text-[24px] font-semibold leading-tight tracking-[-0.02em] text-fg focus-visible:outline-none sm:text-[26px]">
              {info.name.trim() || "Buat Kegiatan Baru"}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12.5px] text-fg-muted">
              <span>{activity ? `Draf • ${activity.category.label}` : "Draf baru"}</span>
              <SaveIndicator state={save} hasDraft={!!activity} onRetry={() => void flush()} onReload={reloadAfterConflict} />
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={saveAndExit} data-testid="wizard-save-exit">
              <LogOut aria-hidden="true" /> Simpan & Keluar
            </Button>
            {exitError ? (
              <p role="alert" className="max-w-xs text-right text-[12px] text-danger">
                {exitError}{" "}
                <button type="button" className="underline" onClick={() => void saveAndExit()}>
                  Coba lagi
                </button>
              </p>
            ) : null}
          </div>
        </div>
        <Stepper step={step} canNavigate={!!id && !!info.name && !!info.startDate} onGo={(s) => void go(s)} training={training} hasNarasumber={!!activity?.narasumber.enabled} />
      </section>

      {step === 1 ? (
        <section className="glass flex flex-col gap-5 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby={`${ids}-s1`}>
          <h2 id={`${ids}-s1`} className="text-[16px] font-semibold text-fg">
            1. Informasi Kegiatan
          </h2>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-[13px] font-medium text-fg">Jenis kegiatan *</legend>
            <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-describedby={errors.category ? `${ids}-cat-err` : undefined}>
              {CATEGORIES.map((c) => {
                const on = activity?.category.code === c.code;
                return (
                  <button
                    key={c.code}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={creating || published}
                    data-error={errors.category ? true : undefined}
                    onClick={() => void chooseCategory(c.code)}
                    className={cn(
                      "flex min-h-[52px] items-center justify-center rounded-[12px] border px-3 py-2 text-center text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                      on ? "border-accent bg-accent-soft text-accent-soft-fg shadow-[0_8px_22px_-16px_var(--glow-gold)]" : "border-glass-line bg-surface/60 text-fg hover:border-accent/60",
                    )}
                    data-testid={`category-${c.code}`}
                  >
                    {on ? <Check className="mr-1.5 size-4 shrink-0" aria-hidden="true" /> : null}
                    {c.name}
                  </button>
                );
              })}
            </div>
            {creating ? (
              <p className="flex items-center gap-1.5 text-[12.5px] text-fg-muted" role="status">
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Membuat draf di server…
              </p>
            ) : null}
            <FieldError id={`${ids}-cat-err`}>{errors.category}</FieldError>
            {activity ? (
              <Notice tone="info">
                {activity.kind === "PELATIHAN"
                  ? "Pelatihan: 2 daftar hadir — Peserta dan Pengajar. Masing-masing satu QR tetap untuk semua sesi."
                  : activity.category.code === "FGD"
                    ? "FGD: mendukung Daftar Hadir Peserta dan Daftar Hadir Narasumber terpisah (aktif secara default, dapat dinonaktifkan bila tidak diperlukan). Masing-masing satu QR tetap."
                    : "Nonpelatihan: 1 daftar hadir, satu kali untuk seluruh kegiatan atau satu kali per hari. Satu QR."}
                {activity.category.code === "LAINNYA" ? " “Kegiatan Lainnya” adalah jenis kegiatan; berbeda dari pilihan “Peserta Lainnya” (peserta tambahan) pada pengaturan absensi." : ""}
              </Notice>
            ) : (
              <p className="text-[12.5px] text-fg-muted">Draf dibuat di server begitu jenis kegiatan dipilih, lalu tersimpan otomatis.</p>
            )}
          </fieldset>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-1.5 lg:col-span-2">
              <Label htmlFor={`${ids}-name`}>Nama kegiatan *</Label>
              <Input id={`${ids}-name`} value={info.name} onChange={(e) => setField("name", e.target.value)} onBlur={() => void flush()} maxLength={300} autoComplete="off" aria-invalid={errors.name ? true : undefined} aria-describedby={`${ids}-name-hint${errors.name ? ` ${ids}-name-err` : ""}`} data-testid="info-name" />
              <p id={`${ids}-name-hint`} className="text-[12px] text-fg-muted">
                Tulis nama kegiatan saja (tanpa awalan “Peserta/Pengajar Pelatihan”); awalan dokumen dibentuk otomatis.
              </p>
              <FieldError id={`${ids}-name-err`}>{errors.name}</FieldError>
            </div>
            {activity?.category.code === "LAINNYA" ? (
              <div className="flex flex-col gap-1.5 lg:col-span-2">
                <Label htmlFor={`${ids}-form`}>Bentuk kegiatan *</Label>
                <Input
                  id={`${ids}-form`}
                  value={info.activityForm}
                  onChange={(e) => setField("activityForm", e.target.value)}
                  onBlur={() => void flush()}
                  maxLength={100}
                  autoComplete="off"
                  placeholder="Contoh: Benchmarking, Pendampingan, Studi Banding"
                  aria-invalid={errors.activityForm ? true : undefined}
                  aria-describedby={`${ids}-form-hint${errors.activityForm ? ` ${ids}-form-err` : ""}`}
                  data-testid="info-activity-form"
                />
                <p id={`${ids}-form-hint`} className="text-[12px] text-fg-muted" data-testid="info-activity-form-preview">
                  Tampil sebagai: <span className="font-medium text-fg">Kegiatan Lainnya · {info.activityForm.trim() || "…"}</span>. Nama kegiatan tetap diisi terpisah di atas.
                </p>
                <FieldError id={`${ids}-form-err`}>{errors.activityForm}</FieldError>
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-org`}>Unit penyelenggara *</Label>
              {organizers.length ? (
                <Select id={`${ids}-org`} value={info.organizerId} onChange={(e) => setField("organizerId", e.target.value)} aria-invalid={errors.organizer ? true : undefined} aria-describedby={errors.organizer ? `${ids}-org-err` : undefined} data-testid="info-organizer">
                  <option value="">Pilih unit penyelenggara aktif…</option>
                  {organizers.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <Notice tone="warning">
                  Belum ada unit penyelenggara aktif.{" "}
                  <Link href="/pengaturan#unit-penyelenggara" className="font-medium underline">
                    Tambahkan di Pengaturan
                  </Link>{" "}
                  — draf ini tetap tersimpan.
                </Notice>
              )}
              <FieldError id={`${ids}-org-err`}>{errors.organizer}</FieldError>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-loc`}>Tempat (opsional)</Label>
              <Input id={`${ids}-loc`} value={info.location} onChange={(e) => setField("location", e.target.value)} onBlur={() => void flush()} maxLength={300} autoComplete="off" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-sd`}>Tanggal mulai *</Label>
              <Input id={`${ids}-sd`} type="date" value={info.startDate} onChange={(e) => setField("startDate", e.target.value)} aria-invalid={errors.startDate ? true : undefined} aria-describedby={errors.startDate ? `${ids}-sd-err` : undefined} data-testid="info-start" />
              <FieldError id={`${ids}-sd-err`}>{errors.startDate}</FieldError>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-ed`}>Tanggal selesai *</Label>
              <Input id={`${ids}-ed`} type="date" value={info.endDate} min={info.startDate || undefined} onChange={(e) => setField("endDate", e.target.value)} aria-invalid={errors.endDate ? true : undefined} aria-describedby={errors.endDate ? `${ids}-ed-err` : undefined} data-testid="info-end" />
              <FieldError id={`${ids}-ed-err`}>{errors.endDate}</FieldError>
            </div>
          </div>
          {activity?.duplicatedFrom && !activity.datesReviewed ? (
            <Notice tone="warning" title="Hasil duplikasi — tanggal wajib ditinjau">
              Disalin dari “{activity.duplicatedFrom.name}”. Periksa tanggal dan jadwal; konfirmasi tinjauan dilakukan di langkah Publikasi.
            </Notice>
          ) : null}
        </section>
      ) : null}

      {step === 2 && id && activity ? (
        <div className="flex flex-col gap-5">
          {activity.narasumber.supported ? (
            <NarasumberToggle
              activityId={id}
              enabled={activity.narasumber.enabled}
              hasEvidence={activity.narasumber.hasEvidence}
              getVersion={getVersion}
              onSaved={(v) => {
                versionRef.current = v;
                void reload();
                setChildKey((x) => x + 1);
              }}
            />
          ) : null}
          <RosterPanel
            key={`p-${childKey}`}
            activityId={id}
            formType={training ? "PESERTA" : "UMUM"}
            published={false}
            noun="peserta"
            title={activity.narasumber.supported ? "2. Daftar Peserta FGD" : "2. Daftar Peserta"}
            onChanged={onChildChange}
          />
          {activity.narasumber.supported && activity.narasumber.enabled ? (
            <RosterPanel
              key={`ns-${childKey}`}
              activityId={id}
              formType="NARASUMBER"
              published={false}
              noun="narasumber"
              title="Daftar Narasumber FGD"
              onChanged={onChildChange}
            />
          ) : null}
        </div>
      ) : null}
      {step === 2 && activity && !training ? (
        <Notice>Nonpelatihan boleh melanjutkan tanpa peserta awal. Publikasi hanya bila ada minimal satu peserta atau pilihan “Lainnya” diaktifkan (langkah 4).</Notice>
      ) : null}

      {step === 3 && id && activity ? (
        training ? (
          <div className="flex flex-col gap-5">
            <RosterPanel key={`t-${childKey}`} activityId={id} formType="PENGAJAR" published={false} noun="pengajar" title="Daftar Pengajar" onChanged={onChildChange} compact refreshKey={dataTick} />
            <TrainingSchedule key={`s-${childKey}`} activityId={id} published={false} range={{ start: activity.startDate, end: activity.endDate }} onChanged={onChildChange} refreshKey={dataTick} />
          </div>
        ) : (
          <NonTrainingSchedule
            key={`n-${childKey}-${activity.startDate}-${activity.endDate}`}
            activityId={id}
            getVersion={getVersion}
            published={false}
            range={{ start: activity.startDate, end: activity.endDate }}
            mode={activity.attendanceMode}
            onSaved={(v) => {
              versionRef.current = v;
              void reload();
            }}
          />
        )
      ) : null}

      {step === 4 && id && activity ? (
        <div className="flex flex-col gap-5">
          <ToleranceSettings
            key={`tol-${activity.version}`}
            activityId={id}
            getVersion={getVersion}
            forms={activity.forms.map((f) => ({ id: f.id, type: f.type, openBeforeMin: f.openBeforeMin, closeAfterMin: f.closeAfterMin }))}
            onSaved={(v) => {
              versionRef.current = v;
              void reload();
              setChildKey((x) => x + 1);
            }}
          />
          {training ? (
            <AuxSettingsPanel
              activityId={id}
              published={false}
              refreshKey={childKey}
              onChanged={() => {
                void reload();
              }}
            />
          ) : null}
          {!training ? <OtherToggle activityId={id} allowOther={activity.allowOther} getVersion={getVersion} onSaved={(v) => { versionRef.current = v; void reload(); }} /> : null}
          <GateBoard activityId={id} published={false} refreshKey={childKey} />
        </div>
      ) : null}

      {step === 5 && id && activity ? (
        <ReviewStep activity={activity} versionRef={versionRef} onEdit={(s) => void go(s)} onReload={reload} />
      ) : null}

      {step < 5 ? (
        <div className="sticky bottom-3 z-20 flex items-center justify-between gap-2 rounded-[14px] border border-glass-line bg-surface/85 px-4 py-3 shadow-[0_12px_30px_-20px_rgb(16_29_48/0.6)] backdrop-blur-md">
          <Button type="button" variant="secondary" size="sm" onClick={() => void go(step - 1)} disabled={step === 1}>
            <ArrowLeft aria-hidden="true" /> Kembali
          </Button>
          <span className="whitespace-nowrap text-[12px] text-fg-muted sm:hidden">Langkah {step} dari 5</span>
          <Button type="button" size="sm" onClick={() => void go(step + 1)} disabled={!id || creating} data-testid="wizard-next">
            Lanjutkan <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      {pendingCategory ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setPendingCategory(null)}
          title="Ganti jenis kegiatan?"
          description={pendingCategory.message}
          confirmLabel="Ganti & reset bagian terdampak"
          onConfirm={() => void chooseCategory(pendingCategory.code, true)}
        />
      ) : null}
    </div>
  );
}

function SaveIndicator({ state, hasDraft, onRetry, onReload }: { state: SaveState; hasDraft: boolean; onRetry: () => void; onReload: () => void }) {
  return (
    <span role="status" aria-live="polite" className="inline-flex items-center gap-1.5" data-testid="save-state">
      {state.kind === "saving" ? (
        <>
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Menyimpan…
        </>
      ) : state.kind === "saved" ? (
        <>
          <Check className="size-3.5 text-success" aria-hidden="true" /> Draf tersimpan pukul {jamDariIso(state.at)}
        </>
      ) : state.kind === "failed" ? (
        <span className="inline-flex items-center gap-1.5 text-danger">
          <CloudOff className="size-3.5" aria-hidden="true" /> Gagal menyimpan — {state.message}
          <button type="button" className="font-medium underline" onClick={onRetry}>
            Coba lagi
          </button>
        </span>
      ) : state.kind === "conflict" ? (
        <span className="inline-flex items-center gap-1.5 text-danger">
          <TriangleAlert className="size-3.5" aria-hidden="true" /> Data telah diubah pada perangkat lain.
          <button type="button" className="font-medium underline" onClick={onReload}>
            Muat versi terbaru
          </button>
        </span>
      ) : state.kind === "invalid" ? (
        <span className="inline-flex items-center gap-1.5 text-danger">
          <CircleAlert className="size-3.5" aria-hidden="true" /> Belum tersimpan — periksa isian yang ditandai.
        </span>
      ) : (
        <span>{hasDraft ? "Tersimpan di server" : "Belum dibuat — pilih jenis kegiatan"}</span>
      )}
    </span>
  );
}

function Stepper({ step, canNavigate, onGo, training, hasNarasumber }: { step: number; canNavigate: boolean; onGo: (s: number) => void; training: boolean; hasNarasumber: boolean }) {
  return (
    <ol className="mt-5 hidden grid-cols-5 gap-2 sm:grid" aria-label="Langkah pembuatan kegiatan">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const state = n === step ? "current" : n < step ? "done" : "todo";
        return (
          <li key={label}>
            <button
              type="button"
              onClick={() => onGo(n)}
              disabled={!canNavigate || n === step}
              aria-current={state === "current" ? "step" : undefined}
              className={cn(
                "flex w-full items-center gap-2 rounded-[12px] border px-3 py-2 text-left text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-default",
                state === "current" ? "border-accent bg-accent-soft font-semibold text-accent-soft-fg" : state === "done" ? "border-success/40 text-fg hover:border-accent/60" : "border-glass-line text-fg-muted hover:border-accent/40",
              )}
            >
              <span className={cn("tabular flex size-6 shrink-0 items-center justify-center rounded-full border text-[11.5px]", state === "done" ? "border-success/50 text-success" : "border-accent/50")}>{state === "done" ? <Check className="size-3.5" aria-hidden="true" /> : n}</span>
              <span className="truncate">{n === 2 && hasNarasumber ? "Peserta & Narasumber" : n === 3 ? (training ? "Jadwal & Pengajar" : "Jadwal") : label}</span>
              <span className="sr-only">{state === "done" ? " (selesai)" : state === "current" ? " (langkah aktif)" : ""}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function NarasumberToggle({
  activityId,
  enabled,
  hasEvidence,
  getVersion,
  onSaved,
}: {
  activityId: string;
  enabled: boolean;
  hasEvidence: boolean;
  getVersion: () => number;
  onSaved: (v: number) => void;
}) {
  const api = useAdminApi();
  const [pending, setPending] = React.useState<boolean | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const on = pending ?? enabled;
  async function toggle(v: boolean) {
    if (busy) return;
    setBusy(true);
    setPending(v);
    const r = await api<{ version: number; enabled: boolean }>(`/api/admin/activities/${activityId}`, {
      method: "POST",
      body: { action: "narasumber", version: getVersion(), enabled: v },
    });
    setBusy(false);
    setPending(null);
    if (!r.ok) {
      return setError(r.message);
    }
    setError(null);
    onSaved(r.data.version);
  }
  return (
    <section className="glass flex flex-col gap-2 rounded-[var(--radius-card)] p-4 sm:p-5" data-testid="narasumber-toggle">
      <label className="flex items-start gap-3 text-[13.5px]">
        <input
          type="checkbox"
          checked={on}
          disabled={busy || (on && hasEvidence)}
          onChange={(e) => void toggle(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--accent)]"
          data-testid="narasumber-toggle-checkbox"
        />
        <span>
          <span className="font-medium text-fg">Aktifkan Daftar Hadir Narasumber (FGD)</span>
          <span className="block text-fg-muted">
            {on && hasEvidence
              ? "Daftar hadir Narasumber sudah memiliki catatan kehadiran sehingga tidak dapat dinonaktifkan."
              : "QR Code, daftar nama, monitoring, dokumen, dan arsip Narasumber dikelola terpisah dari Peserta. Dapat dinonaktifkan apabila FGD tidak memerlukan daftar hadir narasumber."}
          </span>
        </span>
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}

function OtherToggle({ activityId, allowOther, getVersion, onSaved }: { activityId: string; allowOther: boolean; getVersion: () => number; onSaved: (v: number) => void }) {
  const api = useAdminApi();
  const [on, setOn] = React.useState(allowOther);
  const [error, setError] = React.useState<string | null>(null);
  async function toggle(v: boolean) {
    setOn(v);
    const r = await api<{ version: number }>(`/api/admin/activities/${activityId}`, { method: "POST", body: { action: "options", version: getVersion(), allowOther: v } });
    if (!r.ok) {
      setOn(!v);
      return setError(r.message);
    }
    setError(null);
    onSaved(r.data.version);
  }
  return (
    <section className="glass flex flex-col gap-2 rounded-[var(--radius-card)] p-4 sm:p-5" data-testid="other-toggle">
      <label className="flex items-start gap-3 text-[13.5px]">
        <input type="checkbox" checked={on} onChange={(e) => void toggle(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
        <span>
          <span className="font-medium text-fg">Aktifkan pilihan “Lainnya” bagi peserta yang belum terdaftar</span>
          <span className="block text-fg-muted">Hanya untuk nonpelatihan. Isian Lainnya yang valid langsung tercatat pada kegiatan (tidak masuk master otomatis). Dapat diubah setelah publikasi (tercatat).</span>
        </span>
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}

function ReviewStep({ activity, versionRef, onEdit, onReload }: { activity: ActivityDetail; versionRef: React.MutableRefObject<number>; onEdit: (s: number) => void; onReload: () => Promise<void> }) {
  const api = useAdminApi();
  const router = useRouter();
  const [check, setCheck] = React.useState<Check | null>(null);
  const [ack, setAck] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  const training = activity.kind === "PELATIHAN";
  React.useEffect(() => {
    let alive = true;
    void api<{ activity: ActivityDetail; check: Check }>(`/api/admin/activities/${activity.id}?periksa=1`).then((r) => {
      if (!alive || !r.ok) return;
      setCheck(r.data.check);
      versionRef.current = r.data.activity.version;
    });
    return () => {
      alive = false;
    };
  }, [api, activity.id, tick, versionRef]);

  async function confirmDates() {
    const r = await api<{ version: number }>(`/api/admin/activities/${activity.id}`, { method: "POST", body: { action: "update", version: versionRef.current, patch: { datesReviewed: true } } });
    if (!r.ok) return setError(r.message);
    versionRef.current = r.data.version;
    await onReload();
    setTick((x) => x + 1);
  }

  async function publish() {
    if (!check) return;
    setBusy(true);
    setError(null);
    const r = await api<{ status: string }>(`/api/admin/activities/${activity.id}`, { method: "POST", body: { action: "publish", version: versionRef.current, ackKey: check.warnings.length ? check.ackKey : null } });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      setAck(false);
      setTick((x) => x + 1);
      return;
    }
    setDone(true);
  }

  if (done) {
    return (
      <section className="glass flex flex-col items-center gap-4 rounded-[var(--radius-card)] px-6 py-10 text-center" data-testid="publish-success">
        <span className="flex size-12 items-center justify-center rounded-[14px] border border-success/40 bg-success/10 text-success">
          <PartyPopper className="size-6" aria-hidden="true" />
        </span>
        <h2 className="text-[18px] font-semibold text-fg">Kegiatan berhasil dipublikasikan.</h2>
        <p className="max-w-lg text-[13.5px] text-fg-muted">QR daftar hadir tersedia di Ruang Kerja Kegiatan (tab QR &amp; Absensi) dan menerima pengisian saat sesi dibuka.</p>
        <Button type="button" onClick={() => router.push(`/kegiatan/${activity.id}`)} data-testid="open-workspace">
          Buka Ruang Kerja Kegiatan <ArrowRight aria-hidden="true" />
        </Button>
      </section>
    );
  }

  const blockStep = (s: number) => check?.errors.some((e) => e.step === s);
  const sections = [
    { s: 1, label: "Informasi" },
    { s: 2, label: "Peserta" },
    { s: 3, label: training ? "Jadwal & Pengajar" : "Jadwal" },
    { s: 4, label: "Pengaturan" },
  ];
  return (
    <section className="glass flex flex-col gap-5 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="review-title" data-testid="review-step">
      <h2 id="review-title" className="text-[16px] font-semibold text-fg">
        5. Tinjau & Publikasikan
      </h2>
      <div className="rounded-[14px] border border-glass-line bg-surface/60 p-4">
        <p className="text-[15px] font-semibold text-fg">
          {activity.name || "(Nama belum diisi)"} <span className="font-normal text-fg-muted">| {activity.category.label}</span>
        </p>
        <p className="mt-1 text-[13px] text-fg-muted">
          {rentang(activity.startDate, activity.endDate)} | {activity.organizer?.name ?? "Penyelenggara belum dipilih"}
          {activity.location ? ` | ${activity.location}` : ""}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4" data-testid="review-counts">
          <div><dt className="text-fg-muted">Peserta</dt><dd className="tabular font-semibold text-fg">{nf.format(activity.counts.participants)}</dd></div>
          {training ? <div><dt className="text-fg-muted">Pengajar terdaftar</dt><dd className="tabular font-semibold text-fg">{nf.format(activity.counts.teachers)}</dd></div> : null}
          {!training && activity.narasumber.enabled ? <div><dt className="text-fg-muted">Narasumber terdaftar</dt><dd className="tabular font-semibold text-fg">{nf.format(activity.counts.speakers)}</dd></div> : null}
          <div><dt className="text-fg-muted">Sesi</dt><dd className="tabular font-semibold text-fg">{nf.format(activity.counts.sessions)}</dd></div>
          <div><dt className="text-fg-muted">Daftar hadir</dt><dd className="tabular font-semibold text-fg">{activity.forms.length}</dd></div>
        </dl>
      </div>
      <ul className="flex flex-wrap gap-2" aria-label="Kelengkapan bagian">
        {sections.map(({ s, label }) => (
          <li key={s}>
            <button type="button" onClick={() => onEdit(s)} className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] focus-visible:outline-2 focus-visible:outline-focus", blockStep(s) ? "border-danger/40 text-danger" : "border-success/40 text-fg")}>
              {blockStep(s) ? <CircleAlert className="size-3.5" aria-hidden="true" /> : <Check className="size-3.5 text-success" aria-hidden="true" />}
              {label} <span className="text-fg-muted">· Edit</span>
            </button>
          </li>
        ))}
      </ul>
      {!check ? <p className="text-[13px] text-fg-muted" role="status">Memeriksa kelengkapan di server…</p> : null}
      {check && check.errors.length ? (
        <div className="flex flex-col gap-2" data-testid="publish-errors">
          <p className="text-[13.5px] font-medium text-danger">Belum dapat dipublikasikan ({check.errors.length}):</p>
          {check.errors.map((e, i) => (
            <div key={i} className="flex items-start justify-between gap-3 rounded-[12px] border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
              <span>{e.message}</span>
              {e.code === "DATES_REVIEW" ? (
                <Button type="button" size="sm" variant="secondary" onClick={() => void confirmDates()} data-testid="confirm-dates">
                  Tanggal sudah ditinjau
                </Button>
              ) : (
                <button type="button" className="shrink-0 font-medium underline" onClick={() => onEdit(e.step)}>
                  Edit bagian
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {check && check.warnings.length ? (
        <div className="flex flex-col gap-2" data-testid="publish-warnings">
          <p className="text-[13.5px] font-medium text-fg">Peringatan ({check.warnings.length}):</p>
          {check.warnings.map((w, i) => (
            <Notice key={i} tone="warning">{w.message}</Notice>
          ))}
          <label className="flex items-start gap-2.5 text-[13px] text-fg">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" data-testid="publish-ack" />
            <span>Saya telah meninjau peringatan dan jadwal kegiatan.</span>
          </label>
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Notice tone="info">
        <span className="inline-flex items-start gap-1.5">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> Setelah dipublikasikan, kegiatan diedit melalui Ruang Kerja Kegiatan.
        </span>
      </Notice>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <span className="flex gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => onEdit(4)}>
            <ArrowLeft aria-hidden="true" /> Kembali
          </Button>
          <Link href="/kegiatan" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Simpan Draf
          </Link>
          <button type="button" className={buttonVariants({ variant: "ghost", size: "sm" })} onClick={() => setTick((x) => x + 1)}>
            <RefreshCw aria-hidden="true" /> Periksa ulang
          </button>
        </span>
        <Button type="button" onClick={publish} loading={busy} loadingLabel="Memublikasikan…" disabled={!check || check.errors.length > 0 || (check.warnings.length > 0 && !ack)} data-testid="publish">
          Publikasikan
        </Button>
      </div>
    </section>
  );
}
