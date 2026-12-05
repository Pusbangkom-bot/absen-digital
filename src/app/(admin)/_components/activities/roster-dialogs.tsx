"use client";

import { Check, ChevronLeft, ChevronRight, Info, Search } from "lucide-react";
import * as React from "react";
import type { FormType } from "@/modules/activities/client";
import { detectPositionLevel, formatRank, PERSON_LIMITS, PNS_GRADES, POSITION_LEVEL_LABEL, POSITION_LEVELS, PPPK_GRADES, type PersonKind, type PositionLevel } from "@/modules/master-data/client";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { UnitCombobox, type UnitOption } from "../master/unit-combobox";
import { Notice, nf, ReasonField } from "./shared";

type PersonRow = { id: string; kind: PersonKind; name: string; nip: string | null; positionTitle: string; workUnitName: string | null; institution: string | null; rankScheme: "PNS" | "PPPK" | null; rankGrade: string | null; positionLevel: PositionLevel };
type PageData = { items: PersonRow[]; total: number; page: number; pageCount: number };
export type AddResult = { added: number; skippedExisting: number; skippedInactive: number; skippedNipConflict: number; afterPublish: boolean };

export function resultText(r: AddResult, noun: string): string {
  const parts = [`${nf.format(r.added)} ${noun} ditambahkan`];
  if (r.skippedExisting) parts.push(`${nf.format(r.skippedExisting)} sudah terdaftar dilewati`);
  if (r.skippedInactive) parts.push(`${nf.format(r.skippedInactive)} nonaktif dilewati`);
  if (r.skippedNipConflict) parts.push(`${nf.format(r.skippedNipConflict)} NIP bentrok dilewati`);
  return `${parts.join(", ")}.${r.afterPublish ? " Ditandai sebagai tambahan setelah publikasi; QR tetap sama." : ""}`;
}

/**
 * Pilih dari Master: pencarian server-side (POST — kata kunci/NIP tidak masuk URL), filter, multi-pilih
 * lintas halaman & lintas tab (Internal/Eksternal). Tidak memuat seluruh master ke peramban.
 */
export function MasterPickerDialog({ open, onOpenChange, activityId, formType, noun, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; activityId: string; formType: FormType; noun: string; onAdded: (r: AddResult) => void }) {
  const api = useAdminApi();
  const [kind, setKind] = React.useState<PersonKind>("INTERNAL");
  const [q, setQ] = React.useState("");
  const [unit, setUnit] = React.useState<UnitOption | null>(null);
  const [level, setLevel] = React.useState("");
  const [rank, setRank] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [data, setData] = React.useState<PageData | null>(null);
  const [registered, setRegistered] = React.useState<Set<string>>(new Set());
  const [selected, setSelected] = React.useState<Map<string, string>>(new Map());
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ids = React.useId();

  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    const t = window.setTimeout(async () => {
      setLoading(true);
      const res = await api<PageData>("/api/admin/master/persons/search", {
        method: "POST",
        body: { kind, q: q.trim(), status: "ACTIVE", level: level || null, rank: rank || null, unit: kind === "INTERNAL" ? (unit?.id ?? null) : null, sort: "admin", page, pageSize: 25 },
      });
      if (!alive) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setError(null);
      setData(res.data);
      const m = await api<{ personIds: string[] }>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "membership", formType, personIds: res.data.items.map((i) => i.id) } });
      if (alive && m.ok) setRegistered(new Set(m.data.personIds));
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [api, open, kind, q, unit, level, rank, page, activityId, formType]);

  function toggle(p: PersonRow) {
    setSelected((s) => {
      const n = new Map(s);
      if (n.has(p.id)) n.delete(p.id);
      else n.set(p.id, p.name);
      return n;
    });
  }

  async function add() {
    setBusy(true);
    setError(null);
    const res = await api<AddResult>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "add-master", formType, personIds: [...selected.keys()] } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    onAdded(res.data);
    onOpenChange(false);
  }

  const selectable = (data?.items ?? []).filter((p) => !registered.has(p.id));
  const allOnPage = selectable.length > 0 && selectable.every((p) => selected.has(p.id));

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Pilih ${noun} dari Master`}
      description="Cari berdasarkan nama, NIP, jabatan, atau unit. Pilihan dipertahankan saat berpindah halaman. Hanya data master aktif yang dapat dipilih."
      size="lg"
      testId="master-picker"
      footer={
        <>
          <span className="mr-auto self-center text-[13px] text-fg-muted" aria-live="polite" data-testid="picker-selected">
            {nf.format(selected.size)} dipilih
          </span>
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button type="button" size="sm" onClick={add} loading={busy} loadingLabel="Menambahkan…" disabled={selected.size === 0 || selected.size > 200} data-testid="picker-add">
            Tambahkan {selected.size ? nf.format(selected.size) : ""} {noun}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Jenis data master" className="inline-flex w-fit rounded-[10px] border border-glass-line bg-surface/60 p-0.5">
          {(["INTERNAL", "EXTERNAL"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => {
                setKind(k);
                setPage(1);
                setUnit(null);
              }}
              className={cn("h-8 rounded-[8px] px-3 text-[12.5px] font-medium", kind === k ? "bg-primary text-primary-fg" : "text-fg-muted hover:text-fg")}
            >
              {k === "INTERNAL" ? "Internal (Database Pegawai)" : "Eksternal"}
            </button>
          ))}
        </div>
        <div className="relative">
          <label htmlFor={`${ids}-q`} className="sr-only">
            Cari
          </label>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
          <Input id={`${ids}-q`} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Cari nama, NIP, jabatan…" className="pl-9" autoComplete="off" data-testid="picker-search" />
        </div>
        <div className={cn("grid gap-2", kind === "INTERNAL" ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
          {kind === "INTERNAL" ? <UnitCombobox id={`${ids}-unit`} value={unit} onChange={(u) => { setUnit(u); setPage(1); }} placeholder="Semua unit kerja" allowClear compact label="Filter unit kerja" /> : null}
          <Select aria-label="Filter tingkat jabatan" value={level} onChange={(e) => { setLevel(e.target.value); setPage(1); }}>
            <option value="">Semua tingkat</option>
            {POSITION_LEVELS.map((l) => (
              <option key={l} value={l}>
                {POSITION_LEVEL_LABEL[l]}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter golongan" value={rank} onChange={(e) => { setRank(e.target.value); setPage(1); }}>
            <option value="">Semua golongan</option>
            <option value="PNS">PNS</option>
            <option value="PPPK">PPPK</option>
            <option value="NONE">Tanpa golongan</option>
          </Select>
        </div>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <div className="relative overflow-x-auto rounded-[12px] border border-glass-line" aria-busy={loading}>
          <table className="w-full min-w-[560px] text-left text-[13px]">
            <thead className="bg-surface-muted/70 text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
              <tr>
                <th scope="col" className="w-10 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label="Pilih semua di halaman ini"
                    checked={allOnPage}
                    onChange={() =>
                      setSelected((s) => {
                        const n = new Map(s);
                        for (const p of selectable) {
                          if (allOnPage) n.delete(p.id);
                          else n.set(p.id, p.name);
                        }
                        return n;
                      })
                    }
                    className="size-4 accent-[var(--accent)]"
                  />
                </th>
                <th scope="col" className="px-3 py-2">Nama</th>
                <th scope="col" className="px-3 py-2">NIP</th>
                <th scope="col" className="px-3 py-2">Jabatan</th>
                <th scope="col" className="px-3 py-2">{kind === "INTERNAL" ? "Unit Kerja" : "Instansi"}</th>
              </tr>
            </thead>
            <tbody className={cn("divide-y divide-glass-line", loading && "opacity-60")}>
              {(data?.items ?? []).map((p) => {
                const reg = registered.has(p.id);
                return (
                  <tr key={p.id} className={cn("align-top", reg ? "bg-surface-muted/40" : "hover:bg-surface/80")}>
                    <td className="px-3 py-2.5">
                      {reg ? (
                        <Check className="size-4 text-success" aria-label="Sudah terdaftar" />
                      ) : (
                        <input type="checkbox" aria-label={`Pilih ${p.name}`} checked={selected.has(p.id)} onChange={() => toggle(p)} className="size-4 accent-[var(--accent)]" />
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-medium text-fg">{p.name}</span>
                      {reg ? (
                        <Badge tone="success" className="ml-2">
                          Sudah terdaftar
                        </Badge>
                      ) : null}
                    </td>
                    <td className="tabular whitespace-nowrap px-3 py-2.5 text-fg">{p.nip ?? "-"}</td>
                    <td className="px-3 py-2.5 text-fg">
                      {p.positionTitle}
                      <span className="block text-[11.5px] text-fg-muted">{formatRank(p.rankScheme && p.rankGrade ? { scheme: p.rankScheme, grade: p.rankGrade } : null)}</span>
                    </td>
                    <td className="px-3 py-2.5 text-fg">{kind === "INTERNAL" ? p.workUnitName : p.institution}</td>
                  </tr>
                );
              })}
              {data && data.items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-fg-muted">
                    Tidak ada data aktif yang cocok.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between text-[12.5px] text-fg-muted">
          <span>{data ? `${nf.format(data.total)} data aktif` : "Memuat…"}</span>
          <span className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={!data || data.page <= 1} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="tabular">
              {data?.page ?? 1} / {data?.pageCount ?? 1}
            </span>
            <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={!data || data.page >= data.pageCount} onClick={() => setPage((p) => p + 1)}>
              <ChevronRight aria-hidden="true" />
            </Button>
          </span>
        </div>
        {selected.size > 200 ? <Notice tone="warning">Maksimal 200 orang per penambahan. Gunakan “Tambah per Unit” untuk jumlah besar.</Notice> : null}
      </div>
    </Modal>
  );
}

type UnitPreview = { unit: { id: string; name: string }; totalActive: number; alreadyRegistered: number; netNew: number; items: Array<{ id: string; name: string; nip: string | null; positionTitle: string; registered: boolean }>; page: number; pageCount: number };

/** Tambah seluruh pegawai AKTIF satu unit (sekali jalan, bukan grup tersimpan) — pratinjau → konfirmasi. */
export function UnitAddDialog({ open, onOpenChange, activityId, formType, noun, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; activityId: string; formType: FormType; noun: string; onAdded: (msg: string) => void }) {
  const api = useAdminApi();
  const [unit, setUnit] = React.useState<UnitOption | null>(null);
  const [page, setPage] = React.useState(1);
  const [preview, setPreview] = React.useState<UnitPreview | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ids = React.useId();
  React.useEffect(() => {
    if (!unit) return;
    let alive = true;
    void api<UnitPreview>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "unit-preview", formType, workUnitId: unit.id, page } }).then((r) => {
      if (!alive) return;
      if (r.ok) setPreview(r.data);
      else setError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [api, unit, page, activityId, formType]);

  const shown = unit ? preview : null;
  async function confirm() {
    const preview = shown;
    if (!preview) return;
    setBusy(true);
    setError(null);
    const res = await api<AddResult & { unitName: string }>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "add-unit", formType, workUnitId: preview.unit.id, expectedNetNew: preview.netNew } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      if (res.code === "VERSION_CONFLICT") setPage((p) => p); // pratinjau dimuat ulang oleh efek
      return;
    }
    onAdded(`${res.data.unitName}: ${resultText(res.data, noun)}`);
    onOpenChange(false);
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Tambah seluruh pegawai aktif dari satu unit"
      description="Penambahan sekali jalan — tidak membuat grup tersimpan. Pegawai yang sudah terdaftar dilewati."
      size="lg"
      testId="unit-add"
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button type="button" size="sm" onClick={confirm} loading={busy} loadingLabel="Menambahkan…" disabled={!shown || shown.netNew === 0} data-testid="unit-add-confirm">
            Tambahkan {shown ? nf.format(shown.netNew) : ""} pegawai
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-u`}>Unit kerja</Label>
          <UnitCombobox id={`${ids}-u`} value={unit} onChange={(u) => { setUnit(u); setPage(1); }} />
        </div>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {shown ? (
          <>
            <dl className="grid grid-cols-3 gap-2 text-center" data-testid="unit-preview-counts">
              {[
                ["Pegawai aktif", shown.totalActive],
                ["Sudah terdaftar", shown.alreadyRegistered],
                ["Akan ditambahkan", shown.netNew],
              ].map(([l, v]) => (
                <div key={String(l)} className="rounded-[12px] border border-glass-line bg-surface/60 px-3 py-2.5">
                  <dt className="text-[11.5px] text-fg-muted">{l}</dt>
                  <dd className="tabular text-[18px] font-semibold text-fg">{nf.format(Number(v))}</dd>
                </div>
              ))}
            </dl>
            <ul className="divide-y divide-glass-line rounded-[12px] border border-glass-line text-[13px]">
              {shown.items.map((p) => (
                <li key={p.id} className="flex items-start justify-between gap-3 px-3 py-2">
                  <span className="min-w-0">
                    <span className="font-medium text-fg">{p.name}</span>
                    <span className="block text-[12px] text-fg-muted">
                      {p.nip ?? "-"} · {p.positionTitle}
                    </span>
                  </span>
                  {p.registered ? <Badge tone="success">Sudah terdaftar</Badge> : <Badge tone="gold">Akan ditambahkan</Badge>}
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-end gap-2 text-[12.5px] text-fg-muted">
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman sebelumnya" disabled={shown.page <= 1} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="tabular">
                {shown.page} / {shown.pageCount}
              </span>
              <Button type="button" variant="secondary" size="sm" aria-label="Halaman berikutnya" disabled={shown.page >= shown.pageCount} onClick={() => setPage((p) => p + 1)}>
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </>
        ) : (
          <p className="text-[13px] text-fg-muted">Pilih unit kerja untuk melihat pratinjau jumlah pegawai aktif.</p>
        )}
      </div>
    </Modal>
  );
}

type Errors = Partial<Record<"name" | "nip" | "positionTitle" | "unit" | "institution" | "rank" | "positionLevel", string>>;

/** Tambah manual: aturan validasi master M2; tersimpan pada kegiatan saja (tidak membuat data master). */
export function ManualEntryDialog({ open, onOpenChange, activityId, formType, noun, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; activityId: string; formType: FormType; noun: string; onSaved: (msg: string) => void }) {
  const api = useAdminApi();
  const [kind, setKind] = React.useState<PersonKind>("INTERNAL");
  const [name, setName] = React.useState("");
  const [nip, setNip] = React.useState("");
  const [positionTitle, setPositionTitle] = React.useState("");
  const [unit, setUnit] = React.useState<UnitOption | null>(null);
  const [institution, setInstitution] = React.useState("");
  const [rank, setRank] = React.useState("");
  const [levelOverride, setLevelOverride] = React.useState("");
  const [errors, setErrors] = React.useState<Errors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [dup, setDup] = React.useState<string | null>(null);
  const [confirmDup, setConfirmDup] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  const fid = (f: string) => `${ids}-${f}`;
  const detected = detectPositionLevel(positionTitle);
  const formRef = React.useRef<HTMLFormElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    const grade = rank ? rank.split(":")[1]! : null;
    const res = await api<{ id: string; afterPublish: boolean }>(`/api/admin/activities/${activityId}/roster`, {
      method: "POST",
      body: { action: "add-manual", formType, kind, name, nip: nip.trim() ? nip : null, positionTitle, workUnitId: kind === "INTERNAL" ? (unit?.id ?? null) : null, institution: kind === "EXTERNAL" ? institution : null, rank: grade, positionLevelOverride: (levelOverride || null) as PositionLevel | null, confirmPossibleDuplicate: confirmDup },
    });
    setBusy(false);
    if (res.ok) {
      onSaved(`${name.trim()} ditambahkan sebagai ${noun} (input manual — tersimpan pada kegiatan ini saja).${res.data.afterPublish ? " Ditandai sebagai tambahan setelah publikasi; QR tetap sama." : ""}`);
      onOpenChange(false);
      return;
    }
    if (res.code === "DUPLICATE") {
      setDup(res.message);
      setErrors({});
    } else if (res.fields) {
      setErrors(res.fields as Errors);
      setFormError(res.message);
      window.setTimeout(() => formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
    } else setFormError(res.message);
  }
  const field = (key: keyof Errors) => ({ "aria-invalid": errors[key] ? true : undefined, "aria-describedby": errors[key] ? fid(`${key}-err`) : undefined });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Tambah ${noun} Manual`}
      description="Identitas disimpan pada kegiatan ini saja. Memasukkan ke Database Pegawai/Eksternal adalah tindakan terpisah. Kolom bertanda * wajib diisi."
      size="lg"
      testId="manual-entry"
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button type="submit" form={fid("form")} size="sm" loading={busy} loadingLabel="Menyimpan…" disabled={!!dup && !confirmDup}>
            Simpan
          </Button>
        </>
      }
    >
      <form id={fid("form")} ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {formError ? <Notice tone="danger">{formError}</Notice> : null}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[13px] font-medium text-fg">Asal</legend>
          <div className="inline-flex w-fit rounded-[10px] border border-glass-line bg-surface/60 p-0.5">
            {(["INTERNAL", "EXTERNAL"] as const).map((k) => (
              <label key={k} className={cn("flex h-8 cursor-pointer items-center rounded-[8px] px-3 text-[12.5px] font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus", kind === k ? "bg-primary text-primary-fg" : "text-fg-muted")}>
                <input type="radio" name={fid("kind")} value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
                {k === "INTERNAL" ? "Internal (Setjen DPR RI)" : "Eksternal"}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fid("name")}>Nama lengkap dan gelar *</Label>
          <Input id={fid("name")} value={name} onChange={(e) => setName(e.target.value)} maxLength={PERSON_LIMITS.name + 20} autoComplete="off" {...field("name")} />
          <FieldError id={fid("name-err")}>{errors.name}</FieldError>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("nip")}>NIP (bila ada)</Label>
            <Input id={fid("nip")} value={nip} onChange={(e) => setNip(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="Angka saja, kosongkan bila tidak ada" className="tabular" {...field("nip")} />
            <FieldError id={fid("nip-err")}>{errors.nip}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("rank")}>Golongan (bila ada)</Label>
            <Select id={fid("rank")} value={rank} onChange={(e) => setRank(e.target.value)} {...field("rank")}>
              <option value="">Tanpa golongan</option>
              <optgroup label="PNS">
                {PNS_GRADES.map((g) => (
                  <option key={g} value={`PNS:${g}`}>
                    {g}
                  </option>
                ))}
              </optgroup>
              <optgroup label="PPPK">
                {PPPK_GRADES.map((g) => (
                  <option key={g} value={`PPPK:${g}`}>
                    PPPK {g}
                  </option>
                ))}
              </optgroup>
            </Select>
            <FieldError id={fid("rank-err")}>{errors.rank}</FieldError>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fid("position")}>Jabatan *</Label>
          <Input id={fid("position")} value={positionTitle} onChange={(e) => setPositionTitle(e.target.value)} maxLength={PERSON_LIMITS.position + 20} autoComplete="off" {...field("positionTitle")} />
          <FieldError id={fid("positionTitle-err")}>{errors.positionTitle}</FieldError>
        </div>
        {kind === "INTERNAL" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("unit")}>Unit Kerja *</Label>
            <UnitCombobox id={fid("unit")} value={unit} onChange={setUnit} invalid={!!errors.unit} describedBy={errors.unit ? fid("unit-err") : undefined} />
            <FieldError id={fid("unit-err")}>{errors.unit}</FieldError>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("institution")}>Instansi *</Label>
            <Input id={fid("institution")} value={institution} onChange={(e) => setInstitution(e.target.value)} maxLength={PERSON_LIMITS.institution + 20} autoComplete="off" {...field("institution")} />
            <FieldError id={fid("institution-err")}>{errors.institution}</FieldError>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fid("level")}>Tingkat jabatan (pengurutan)</Label>
          <Select id={fid("level")} value={levelOverride} onChange={(e) => setLevelOverride(e.target.value)}>
            <option value="">Otomatis — terdeteksi {POSITION_LEVEL_LABEL[detected.level]}</option>
            {POSITION_LEVELS.map((l) => (
              <option key={l} value={l}>
                Koreksi manual: {POSITION_LEVEL_LABEL[l]}
              </option>
            ))}
          </Select>
          <p className="flex items-start gap-1.5 text-[12px] leading-snug text-fg-muted">
            <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>Dideteksi dari teks jabatan dengan aturan yang sama dengan Database Pegawai.</span>
          </p>
        </div>
        {dup ? (
          <div role="alert" className="rounded-[12px] border border-warning/40 bg-warning/10 p-3.5 text-[13px] text-fg">
            <p className="font-medium text-fg">Kemungkinan data ganda</p>
            <p className="mt-1 text-fg-muted">{dup}</p>
            <label className="mt-3 flex items-start gap-2.5">
              <input type="checkbox" checked={confirmDup} onChange={(e) => setConfirmDup(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
              <span>Saya sudah memeriksa; simpan sebagai orang yang berbeda.</span>
            </label>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

type RefreshPreview = { before: Record<string, string | null>; after: Record<string, string | null>; changed: string[]; version: number; personInactive: boolean };
const REFRESH_LABEL: Record<string, string> = { name: "Nama", nip: "NIP", positionTitle: "Jabatan", unitName: "Unit/Instansi", positionLevel: "Tingkat", rank: "Golongan" };

/** Refresh dari Master per entri (DEC-116): pratinjau sebelum/sesudah, alasan wajib, audit. */
export function RefreshDialog({ open, onOpenChange, activityId, entryId, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; activityId: string; entryId: string | null; onDone: (msg: string) => void }) {
  const api = useAdminApi();
  const [pv, setPv] = React.useState<RefreshPreview | null>(null);
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ids = React.useId();
  React.useEffect(() => {
    if (!open || !entryId) return;
    void api<RefreshPreview>(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "refresh-preview", entryId } }).then((r) => (r.ok ? setPv(r.data) : setError(r.message)));
  }, [api, open, entryId, activityId]);
  async function submit() {
    if (!pv || !entryId) return;
    setBusy(true);
    const r = await api(`/api/admin/activities/${activityId}/roster`, { method: "POST", body: { action: "refresh", entryId, version: pv.version, reason } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onDone("Identitas diperbarui dari master. Catatan kehadiran yang sudah tersimpan tidak berubah.");
    onOpenChange(false);
  }
  const show = (k: string, v: string | null) => (k === "positionLevel" && v ? POSITION_LEVEL_LABEL[v as PositionLevel] : (v ?? "-"));
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Perbarui identitas dari master"
      description="Snapshot pada kegiatan tidak mengikuti master secara otomatis. Tinjau perbedaan lalu isi alasan."
      size="lg"
      testId="refresh-dialog"
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button type="button" size="sm" onClick={submit} loading={busy} disabled={!pv || pv.changed.length === 0}>
            Perbarui snapshot
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {pv ? (
          <>
            {pv.personInactive ? <Notice tone="warning">Data master orang ini nonaktif.</Notice> : null}
            {pv.changed.length === 0 ? <Notice>Snapshot sudah sama dengan data master.</Notice> : null}
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[480px] text-left text-[13px]">
                <thead className="text-[11.5px] uppercase tracking-[0.06em] text-fg-muted">
                  <tr>
                    <th scope="col" className="py-1.5 pr-3">Kolom</th>
                    <th scope="col" className="py-1.5 pr-3">Pada kegiatan</th>
                    <th scope="col" className="py-1.5">Master terkini</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-glass-line">
                  {Object.keys(REFRESH_LABEL).map((k) => (
                    <tr key={k} className={cn(pv.changed.includes(k) && "bg-accent-soft/40")}>
                      <th scope="row" className="py-2 pr-3 font-medium text-fg-muted">{REFRESH_LABEL[k]}</th>
                      <td className="break-words py-2 pr-3 text-fg">{show(k, pv.before[k] ?? null)}</td>
                      <td className="break-words py-2 text-fg">{show(k, pv.after[k] ?? null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ReasonField id={`${ids}-r`} value={reason} onChange={setReason} label="Alasan pembaruan *" />
          </>
        ) : !error ? (
          <p className="text-[13px] text-fg-muted">Memuat perbandingan…</p>
        ) : null}
      </div>
    </Modal>
  );
}
