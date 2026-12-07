"use client";

import { Activity, ArrowLeft, CalendarDays, Copy, FolderArchive, LayoutGrid, QrCode, Settings, Trash2, UserCog, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { formTitle, type FormType } from "@/modules/activities/client";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { DocumentPanel } from "../documents/document-panel";
import { MonitoringPanel } from "../monitoring/monitoring-panel";
import { AttendanceLog } from "./attendance-log";
import { AUX_META, AuxScheduleSection, AuxSettingsPanel, AuxSummaryCards } from "./aux-admin";
import { DeleteActivityDialog } from "./delete-activity-dialog";
import { DuplicateDialog } from "./duplicate-dialog";
import { AccessPanel, QrPanel } from "./qr-card";
import { RosterPanel } from "./roster-panel";
import { GateBoard, NonTrainingSchedule, ToleranceSettings, TrainingSchedule } from "./schedule-panel";
import { FinalizationPanel } from "./finalization-panel";
import { RetentionHoldCard } from "./retention-hold";
import { LifecycleBadge, Notice, nf, PageHero, ReasonField, rentang, StatTile } from "./shared";
import type { ActivityDetail } from "./wizard";

type Tab = "ringkasan" | "partisipan" | "pengajar" | "narasumber" | "jadwal" | "absensi" | "monitoring" | "dokumen" | "pengaturan";

/** Activity Workspace (lampiran UX §K): pengelolaan kegiatan terpublikasi, termasuk Monitoring dan Dokumen. */
export function ActivityWorkspace({ initial, organizers }: { initial: ActivityDetail; organizers: Array<{ id: string; name: string }> }) {
  const api = useAdminApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [a, setA] = React.useState(initial);
  const [dup, setDup] = React.useState(false);
  const [del, setDel] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  const versionRef = React.useRef(initial.version);
  const training = a.kind === "PELATIHAN";
  const hasNarasumber = !training && a.narasumber.enabled;
  const tabs: Array<{ key: Tab; label: string; icon: typeof Users; disabled?: boolean }> = [
    { key: "ringkasan", label: "Ringkasan", icon: LayoutGrid },
    { key: "partisipan", label: "Partisipan", icon: Users },
    ...(training ? [{ key: "pengajar" as Tab, label: "Pengajar", icon: UserCog }] : []),
    ...(hasNarasumber ? [{ key: "narasumber" as Tab, label: "Narasumber", icon: UserCog }] : []),
    { key: "jadwal", label: training ? "Jadwal" : "Sesi Absensi", icon: CalendarDays },
    { key: "absensi", label: "QR & Absensi", icon: QrCode },
    { key: "monitoring", label: "Monitoring", icon: Activity },
    { key: "dokumen", label: "Dokumen", icon: FolderArchive },
    { key: "pengaturan", label: "Pengaturan", icon: Settings },
  ];
  // Urutan QR: Peserta, Pengajar/Narasumber, Seminar Kit, Check-in (hanya form aktif). QR yang sudah ada tidak berubah.
  const qrForms: Array<{ formType: FormType; title: string; scheme: string }> = [
    ...a.forms.map((f) => ({
      formType: f.type as FormType,
      title: training
        ? `QR ${formTitle(a.kind, f.type)}`
        : f.type === "NARASUMBER"
          ? "QR Daftar Hadir Narasumber"
          : hasNarasumber
            ? "QR Daftar Hadir Peserta"
            : "QR Daftar Hadir",
      scheme: training
        ? f.type === "PENGAJAR"
          ? "Pengajar · seluruh sesi pelatihan"
          : "Peserta · seluruh sesi pelatihan"
        : f.type === "NARASUMBER"
          ? `Narasumber FGD · ${a.attendanceMode === "HARIAN" ? "harian" : "satu kali"} · ${nf.format(a.counts.sessions)} sesi`
          : `${hasNarasumber ? "Peserta FGD" : "Daftar hadir"} · ${a.attendanceMode === "HARIAN" ? "harian" : "satu kali"} · ${nf.format(a.counts.sessions)} sesi`,
    })),
    ...(a.auxForms ?? []).filter((f) => f.enabled).map((f) => ({ formType: f.type as FormType, title: `QR ${AUX_META[f.type].title}`, scheme: "Administrasi pendukung · satu jendela pengisian" })),
  ];
  const tabParam = params.get("tab") as Tab | null;
  const tab: Tab = tabs.some((t) => t.key === tabParam) ? tabParam! : "ringkasan";
  const ids = React.useId();

  const reload = React.useCallback(async () => {
    const r = await api<{ activity: ActivityDetail }>(`/api/admin/activities/${a.id}`);
    if (r.ok) {
      setA(r.data.activity);
      versionRef.current = r.data.activity.version;
    }
  }, [api, a.id]);
  const getVersion = React.useCallback(() => versionRef.current, []);
  const changed = React.useCallback(() => {
    void reload();
    setTick((x) => x + 1);
  }, [reload]);

  function select(t: Tab) {
    const p = new URLSearchParams(params.toString());
    if (t === "ringkasan") p.delete("tab");
    else p.set("tab", t);
    // M9.3B.2: tab murni sisi klien — komponen server halaman ini tidak memakai `tab` (data tab dimuat lewat API
    // masing-masing), jadi `router.replace` hanya memicu render RSC ulang yang sia-sia (sesi + getActivity). History
    // API native disinkronkan App Router dengan `useSearchParams`; URL/deep link `?tab=` tetap sama, tanpa scroll.
    window.history.replaceState(null, "",`${pathname}${p.toString() ? `?${p}` : ""}`);
  }

  function onTabKey(e: React.KeyboardEvent, i: number) {
    const enabled = tabs.filter((t) => !t.disabled);
    const cur = enabled.findIndex((t) => t.key === tabs[i]!.key);
    let n = -1;
    if (e.key === "ArrowRight") n = (cur + 1) % enabled.length;
    if (e.key === "ArrowLeft") n = (cur - 1 + enabled.length) % enabled.length;
    if (n >= 0) {
      e.preventDefault();
      select(enabled[n]!.key);
      window.setTimeout(() => document.getElementById(`${ids}-tab-${enabled[n]!.key}`)?.focus(), 0);
    }
  }

  // Kembali ke Monitoring Center / Dokumen & Arsip dengan filter yang sama (hanya jalur internal yang diterima).
  const back = params.get("kembali");
  const backHref = back && /^\/(monitoring|dokumen)(\?[\w=&%.\-+]*)?$/.test(back) ? back : null;
  const backLabel = backHref?.startsWith("/dokumen") ? "Kembali ke Dokumen & Arsip" : "Kembali ke Monitoring Center";

  return (
    <div className="flex flex-col gap-5">
      {backHref ? (
        <Link href={backHref} className="inline-flex w-fit items-center gap-1.5 rounded-[8px] text-[13px] font-medium text-accent-fg underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus" data-testid="back-monitoring">
          <ArrowLeft className="size-4" aria-hidden="true" /> {backLabel}
        </Link>
      ) : null}
      <PageHero
        eyebrow={`Kegiatan · ${a.category.label}`}
        title={a.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <LifecycleBadge status={a.status} timeLabel={a.timeLabel} />
            <span>
              {rentang(a.startDate, a.endDate)} · {a.organizerName ?? a.organizer?.name ?? "-"}
              {a.location ? ` · ${a.location}` : ""}
            </span>
          </span>
        }
        actions={
          <Button type="button" variant="secondary" size="sm" onClick={() => setDup(true)} data-testid="workspace-duplicate">
            <Copy aria-hidden="true" /> Duplikasi
          </Button>
        }
      >
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Ringkasan jumlah">
          <StatTile label="Peserta terdaftar" value={nf.format(a.counts.participants)} tone="gold" />
          {training ? (
            <StatTile label="Pengajar" value={nf.format(a.counts.teachers)} />
          ) : hasNarasumber ? (
            <StatTile label="Narasumber" value={nf.format(a.counts.speakers)} hint={a.allowOther ? "Pilihan Lainnya aktif (Peserta)" : undefined} />
          ) : (
            <StatTile label="Pilihan Lainnya" value={a.allowOther ? "Aktif" : "Nonaktif"} hint={a.counts.others ? `${nf.format(a.counts.others)} identitas tambahan` : undefined} />
          )}
          <StatTile label="Sesi" value={nf.format(a.counts.sessions)} hint={a.counts.cancelledSessions ? `${a.counts.cancelledSessions} dibatalkan` : undefined} />
          <StatTile
            label="Daftar hadir"
            value={a.forms.length}
            hint={training ? "Peserta & Pengajar" : hasNarasumber ? `Peserta & Narasumber · ${a.attendanceMode === "HARIAN" ? "Harian" : "Satu kali"}` : a.attendanceMode === "HARIAN" ? "Harian" : "Satu kali"}
          />
        </dl>
      </PageHero>

      {/* M8 Final Recovery: pita lengket tepat di bawah header global (tanpa celah) dengan latar hampir opak — konten yang
          digulir tidak tampak menumpuk di belakang tab; tinggi tetap sehingga offset konten lain dapat diperhitungkan. */}
      <div className="sticky top-[calc(4rem+1px)] z-10 -my-2 bg-background py-2" data-testid="workspace-tabs-bar">
      <div role="tablist" aria-label="Bagian ruang kerja kegiatan" className="glass-strong flex gap-1 overflow-x-auto rounded-[14px] p-1 shadow-[0_10px_28px_-22px_rgb(8_15_28/0.55)]">
        {tabs.map((t, i) => (
          <button
            key={t.key}
            id={`${ids}-tab-${t.key}`}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            aria-controls={`${ids}-panel`}
            aria-disabled={t.disabled || undefined}
            tabIndex={tab === t.key ? 0 : -1}
            onClick={() => !t.disabled && select(t.key)}
            onKeyDown={(e) => onTabKey(e, i)}
            className={cn(
              "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
              tab === t.key ? "bg-primary text-primary-fg" : t.disabled ? "cursor-not-allowed text-fg-muted/70" : "text-fg-muted hover:bg-surface-muted hover:text-fg",
            )}
            data-testid={`tab-${t.key}`}
          >
            <t.icon className="size-4" aria-hidden="true" /> {t.label}
            {t.disabled ? <span className="rounded-full border border-line-input/50 px-1.5 text-[10.5px]">Segera</span> : null}
          </button>
        ))}
      </div>
      </div>

      <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-tab-${tab}`} className="flex flex-col gap-5">
        {tab === "ringkasan" ? (
          <>
            <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <section className="glass relative overflow-hidden rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby="identitas-t" data-testid="identity-panel">
                <h2 id="identitas-t" className="text-[15px] font-semibold text-fg">
                  Informasi kegiatan
                </h2>
                <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
                  {[
                    ["Nama kegiatan", a.name],
                    ["Jenis kegiatan", a.category.legacy ? `${a.category.label} (kategori asal: ${a.category.sourceName})` : a.category.label],
                    ["Unit penyelenggara", a.organizerName ?? "-"],
                    ["Hari & Tanggal", rentang(a.startDate, a.endDate)],
                    ["Tempat", a.location ?? "-"],
                    [
                      "Daftar hadir",
                      training
                        ? "Peserta & Pengajar · satu QR per daftar hadir"
                        : hasNarasumber
                          ? `Peserta & Narasumber · ${a.attendanceMode === "HARIAN" ? "Harian" : "Satu kali"} · ${nf.format(a.counts.sessions)} sesi · satu QR per daftar hadir`
                          : `${a.attendanceMode === "HARIAN" ? "Harian" : "Satu kali"} · ${nf.format(a.counts.sessions)} sesi · satu QR`,
                    ],
                  ].map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[12px] text-fg-muted">{k}</dt>
                      <dd className="break-words text-[14px] font-medium text-fg">{v}</dd>
                    </div>
                  ))}
                </dl>
              </section>
              <AccessPanel activityId={a.id} forms={qrForms} refreshKey={tick} onOpen={() => select("absensi")} />
            </div>
            {a.status !== "DRAF" ? <FinalizationPanel activityId={a.id} activityName={a.name} trial={!!a.trial} onChanged={changed} onGoTab={(t) => select(t)} /> : null}
            {training ? <AuxSummaryCards activityId={a.id} refreshKey={tick} onOpen={(t) => select(t)} /> : null}
          </>
        ) : null}
        {tab === "partisipan" ? <RosterPanel activityId={a.id} formType={training ? "PESERTA" : "UMUM"} published={a.status === "DIPUBLIKASIKAN"} noun="peserta" title={hasNarasumber ? "Peserta FGD" : "Partisipan"} onChanged={changed} refreshKey={tick} /> : null}
        {tab === "pengajar" && training ? <RosterPanel activityId={a.id} formType="PENGAJAR" published={a.status === "DIPUBLIKASIKAN"} noun="pengajar" title="Pengajar" onChanged={changed} refreshKey={tick} /> : null}
        {tab === "narasumber" && hasNarasumber ? <RosterPanel activityId={a.id} formType="NARASUMBER" published={a.status === "DIPUBLIKASIKAN"} noun="narasumber" title="Narasumber FGD" onChanged={changed} refreshKey={tick} /> : null}
        {tab === "jadwal" ? (
          training ? (
            <>
              <TrainingSchedule activityId={a.id} published={a.status === "DIPUBLIKASIKAN"} range={{ start: a.startDate, end: a.endDate }} onChanged={changed} refreshKey={tick} />
              <AuxScheduleSection activityId={a.id} published={a.status === "DIPUBLIKASIKAN"} refreshKey={tick} onChanged={changed} onConfigure={() => select("pengaturan")} />
            </>
          ) : (
            <NonTrainingSchedule activityId={a.id} getVersion={getVersion} published={a.status === "DIPUBLIKASIKAN"} range={{ start: a.startDate, end: a.endDate }} mode={a.attendanceMode} onSaved={() => changed()} refreshKey={tick} />
          )
        ) : null}
        {tab === "absensi" ? (
          <>
            <section aria-label="QR daftar hadir" className={cn("grid gap-5", qrForms.length > 1 && "xl:grid-cols-2")} data-testid="qr-grid">
              {qrForms.map((f) => (
                <QrPanel key={`${f.formType}-${a.status}`} activityId={a.id} formType={f.formType} title={f.title} scheme={f.scheme} refreshKey={tick} wide={qrForms.length === 1} />
              ))}
            </section>
            <GateBoard
              activityId={a.id}
              published={a.status === "DIPUBLIKASIKAN"}
              refreshKey={tick}
              onChanged={changed}
              headerAction={
                <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => select("monitoring")} data-testid="absensi-open-monitoring">
                  <Activity aria-hidden="true" /> Buka Monitoring
                </Button>
              }
            />
            <AttendanceLog activityId={a.id} training={training} hasNarasumber={hasNarasumber} refreshKey={tick} />
            <ToleranceSettings key={`tol${a.version}`} activityId={a.id} getVersion={getVersion} forms={a.forms.map((f) => ({ id: f.id, type: f.type, openBeforeMin: f.openBeforeMin, closeAfterMin: f.closeAfterMin }))} onSaved={() => changed()} />
          </>
        ) : null}
        {tab === "monitoring" ? <MonitoringPanel activityId={a.id} activityName={a.name} training={training} hasNarasumber={hasNarasumber} allowOther={a.allowOther} auxForms={(a.auxForms ?? []).filter((f) => f.enabled).map((f) => f.type)} /> : null}
        {tab === "dokumen" ? <DocumentPanel key={`doc-${tick}`} activityId={a.id} onGoTab={(t) => select(t)} onDeleteActivity={() => setDel(true)} /> : null}
        {tab === "pengaturan" && training ? <AuxSettingsPanel activityId={a.id} published={a.status === "DIPUBLIKASIKAN"} refreshKey={tick} onChanged={changed} /> : null}
        {tab === "pengaturan" ? <RetentionHoldCard activityId={a.id} /> : null}
        {tab === "pengaturan" ? <SettingsTab a={a} organizers={organizers} getVersion={getVersion} onSaved={changed} onDuplicate={() => setDup(true)} onDelete={() => setDel(true)} /> : null}
      </div>
      {dup ? <DuplicateDialog source={{ id: a.id, name: a.name, startDate: a.startDate, endDate: a.endDate }} onOpenChange={setDup} /> : null}
      {del ? (
        <DeleteActivityDialog
          activityId={a.id}
          onClose={() => setDel(false)}
          onDeleted={(mode) => {
            setDel(false);
            router.replace(`/kegiatan?dihapus=${mode === "PERMANENT" ? "permanen" : "logis"}`);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function SettingsTab({ a, organizers, getVersion, onSaved, onDuplicate, onDelete }: { a: ActivityDetail; organizers: Array<{ id: string; name: string }>; getVersion: () => number; onSaved: () => void; onDuplicate: () => void; onDelete: () => void }) {
  const api = useAdminApi();
  const [name, setName] = React.useState(a.name);
  const [location, setLocation] = React.useState(a.location ?? "");
  const [organizerId, setOrganizerId] = React.useState(a.organizer?.id ?? "");
  const [startDate, setStartDate] = React.useState(a.startDate ?? "");
  const [endDate, setEndDate] = React.useState(a.endDate ?? "");
  const [reason, setReason] = React.useState("");
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [msg, setMsg] = React.useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [other, setOther] = React.useState(a.allowOther);
  const [nsPending, setNsPending] = React.useState<boolean | null>(null);
  const [nsBusy, setNsBusy] = React.useState(false);
  const nsOn = nsPending ?? a.narasumber.enabled;
  const ids = React.useId();

  async function saveInfo(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const r = await api(`/api/admin/activities/${a.id}`, { method: "POST", body: { action: "update", version: getVersion(), reason, patch: { name, location: location || null, organizerId: organizerId || null, startDate: startDate || null, endDate: endDate || null } } });
    setBusy(false);
    if (!r.ok) {
      setFields(r.fields ?? {});
      setMsg({ tone: "danger", text: r.message });
      return;
    }
    setFields({});
    setReason("");
    setMsg({ tone: "success", text: "Perubahan identitas kegiatan disimpan dan dicatat." });
    onSaved();
  }

  async function toggleOther(v: boolean) {
    setOther(v);
    const r = await api(`/api/admin/activities/${a.id}`, { method: "POST", body: { action: "options", version: getVersion(), allowOther: v } });
    if (!r.ok) {
      setOther(!v);
      setMsg({ tone: "danger", text: r.message });
      return;
    }
    setMsg({ tone: "success", text: `Pilihan Lainnya ${v ? "diaktifkan" : "dinonaktifkan"} (tercatat di log audit).` });
    onSaved();
  }

  async function toggleNarasumber(v: boolean) {
    if (nsBusy) return;
    setNsBusy(true);
    setNsPending(v);
    const r = await api(`/api/admin/activities/${a.id}`, { method: "POST", body: { action: "narasumber", version: getVersion(), enabled: v } });
    setNsBusy(false);
    setNsPending(null);
    if (!r.ok) {
      setMsg({ tone: "danger", text: r.message });
      return;
    }
    setMsg({ tone: "success", text: `Daftar Hadir Narasumber ${v ? "diaktifkan" : "dinonaktifkan"} (tercatat di log audit).` });
    onSaved();
  }

  return (
    <div className="flex flex-col gap-5">
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <form onSubmit={saveInfo} className="glass flex flex-col gap-4 rounded-[var(--radius-card)] p-5 sm:p-6" aria-labelledby={`${ids}-t`} noValidate>
        <h2 id={`${ids}-t`} className="text-[15px] font-semibold text-fg">
          Identitas kegiatan
        </h2>
        <p className="text-[12.5px] text-fg-muted">Jenis kegiatan dan struktur daftar hadir terkunci setelah publikasi; QR tidak berubah. Perubahan wajib disertai alasan.</p>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="flex flex-col gap-1.5 lg:col-span-2">
            <Label htmlFor={`${ids}-n`}>Nama kegiatan *</Label>
            <Input id={`${ids}-n`} value={name} onChange={(e) => setName(e.target.value)} maxLength={300} aria-invalid={fields.name ? true : undefined} />
            <FieldError id={`${ids}-n-err`}>{fields.name}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-o`}>Unit penyelenggara *</Label>
            <Select id={`${ids}-o`} value={organizerId} onChange={(e) => setOrganizerId(e.target.value)}>
              {a.organizer && !organizers.some((o) => o.id === a.organizer!.id) ? <option value={a.organizer.id}>{a.organizer.name} (nonaktif)</option> : null}
              {organizers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
            <FieldError id={`${ids}-o-err`}>{fields.organizer}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-l`}>Tempat</Label>
            <Input id={`${ids}-l`} value={location} onChange={(e) => setLocation(e.target.value)} maxLength={300} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-sd`}>Tanggal mulai *</Label>
            <Input id={`${ids}-sd`} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} aria-invalid={fields.startDate ? true : undefined} />
            <FieldError id={`${ids}-sd-err`}>{fields.startDate}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-ed`}>Tanggal selesai *</Label>
            <Input id={`${ids}-ed`} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} aria-invalid={fields.endDate ? true : undefined} />
            <FieldError id={`${ids}-ed-err`}>{fields.endDate}</FieldError>
          </div>
        </div>
        <ReasonField id={`${ids}-r`} value={reason} onChange={setReason} label="Alasan perubahan *" error={fields.reason ?? null} />
        <div className="flex justify-end">
          <Button type="submit" size="sm" loading={busy}>
            Simpan perubahan
          </Button>
        </div>
      </form>
      {a.narasumber.supported && a.status !== "FINAL" ? (
        <section className="glass rounded-[var(--radius-card)] p-5 sm:p-6" aria-label="Daftar Hadir Narasumber">
          <label className="flex items-start gap-3 text-[13.5px]">
            <input
              type="checkbox"
              checked={nsOn}
              disabled={nsBusy || (nsOn && a.narasumber.hasEvidence)}
              onChange={(e) => void toggleNarasumber(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--accent)]"
              data-testid="settings-narasumber"
            />
            <span>
              <span className="font-medium text-fg">Daftar Hadir Narasumber (FGD)</span>
              <span className="block text-fg-muted">
                {nsOn && a.narasumber.hasEvidence
                  ? "Daftar hadir Narasumber sudah memiliki catatan kehadiran sehingga tidak dapat dinonaktifkan."
                  : "QR Code, roster, monitoring, dokumen, dan arsip Narasumber terpisah dari Peserta. Dapat dinonaktifkan apabila belum ada catatan kehadiran."}
              </span>
            </span>
          </label>
        </section>
      ) : null}
      {a.kind === "NONPELATIHAN" ? (
        <section className="glass rounded-[var(--radius-card)] p-5 sm:p-6" aria-label="Pilihan Lainnya">
          <label className="flex items-start gap-3 text-[13.5px]">
            <input type="checkbox" checked={other} onChange={(e) => void toggleOther(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" data-testid="settings-other" />
            <span>
              <span className="font-medium text-fg">Pilihan “Lainnya” bagi peserta yang belum terdaftar</span>
              <span className="block text-fg-muted">Hanya nonpelatihan. Isian Lainnya yang valid langsung tercatat pada kegiatan ini (tidak masuk master otomatis).</span>
            </span>
          </label>
        </section>
      ) : null}
      <section className="glass flex flex-col gap-3 rounded-[var(--radius-card)] p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6" aria-label="Tindakan lain">
        <div>
          <p className="text-[14px] font-medium text-fg">Duplikasi kegiatan</p>
          <p className="text-[12.5px] text-fg-muted">Buat draf baru dari struktur kegiatan ini. Catatan, tanda tangan, dan arsip tidak ikut disalin.</p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={onDuplicate}>
          <Copy aria-hidden="true" /> Duplikasi
        </Button>
      </section>
      <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft/40 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6" aria-labelledby="risk-title" data-testid="danger-zone">
        <div className="flex flex-col gap-1">
          <h2 id="risk-title" className="text-[14px] font-semibold text-fg">
            Tindakan berisiko
          </h2>
          <p className="text-[12.5px] text-fg-muted">Kegiatan dapat dihapus setelah semua tanda tangan aktif dihapus melalui Monitoring. Seluruh daftar hadir dan QR tidak lagi tersedia; riwayat dan arsip yang sah tetap tersimpan.</p>
        </div>
        <Button type="button" variant="secondary" size="sm" className="border-danger/40 text-danger hover:border-danger hover:bg-danger-soft" onClick={onDelete} data-testid="workspace-delete">
          <Trash2 aria-hidden="true" /> Hapus Kegiatan…
        </Button>
      </section>
    </div>
  );
}
