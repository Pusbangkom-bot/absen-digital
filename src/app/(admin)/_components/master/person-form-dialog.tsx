"use client";

import { Info, RefreshCw } from "lucide-react";
import * as React from "react";
import {
  detectPositionLevel,
  PERSON_LIMITS,
  PNS_GRADES,
  POSITION_LEVEL_LABEL,
  POSITION_LEVELS,
  PPPK_GRADES,
  type PersonKind,
  type PositionLevel,
} from "@/modules/master-data/client";
import { Button } from "@/shared/ui/button";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { UnitCombobox, type UnitOption } from "./unit-combobox";

export type PersonDto = {
  id: string;
  kind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  workUnitId: string | null;
  workUnitName: string | null;
  institution: string | null;
  rankScheme: "PNS" | "PPPK" | null;
  rankGrade: string | null;
  positionLevel: PositionLevel;
  positionLevelSource: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE";
  version: number;
};

type Errors = Partial<Record<"name" | "nip" | "positionTitle" | "unit" | "institution" | "rank" | "positionLevel", string>>;

function rankValue(p: PersonDto | null): string {
  if (!p?.rankGrade) return "";
  return p.rankScheme === "PPPK" ? `PPPK:${p.rankGrade}` : `PNS:${p.rankGrade}`;
}

export function PersonFormDialog({
  kind,
  open,
  onOpenChange,
  person,
  onSaved,
}: {
  kind: PersonKind;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  person: PersonDto | null;
  onSaved: (p: PersonDto, mode: "create" | "update") => void;
}) {
  const api = useAdminApi();
  const internal = kind === "INTERNAL";
  const [current, setCurrent] = React.useState<PersonDto | null>(person);
  const [name, setName] = React.useState(person?.name ?? "");
  const [nip, setNip] = React.useState(person?.nip ?? "");
  const [positionTitle, setPositionTitle] = React.useState(person?.positionTitle ?? "");
  const [unit, setUnit] = React.useState<UnitOption | null>(person?.workUnitId ? { id: person.workUnitId, name: person.workUnitName ?? "" } : null);
  const [institution, setInstitution] = React.useState(person?.institution ?? "");
  const [rank, setRank] = React.useState(rankValue(person));
  const [levelOverride, setLevelOverride] = React.useState<string>(person?.positionLevelSource === "MANUAL" ? person.positionLevel : "");
  const [status, setStatus] = React.useState<"ACTIVE" | "INACTIVE">(person?.status ?? "ACTIVE");
  const [errors, setErrors] = React.useState<Errors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = React.useState<string | null>(null);
  const [confirmDuplicate, setConfirmDuplicate] = React.useState(false);
  const [conflict, setConflict] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const detected = detectPositionLevel(positionTitle);
  const ids = React.useId();
  const fid = (f: string) => `${ids}-${f}`;

  async function reloadLatest() {
    if (!current) return;
    const res = await api<{ person: PersonDto }>(`/api/admin/master/persons/${current.id}`);
    if (res.ok) {
      setCurrent(res.data.person);
      setConflict(false);
      setFormError("Versi terbaru dimuat. Isian Anda dipertahankan — periksa kembali lalu simpan.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    const [scheme, grade] = rank ? rank.split(":") : [null, null];
    void scheme;
    const data = {
      name,
      nip: nip.trim() ? nip : null,
      positionTitle,
      workUnitId: internal ? (unit?.id ?? null) : null,
      institution: internal ? null : institution,
      rank: grade ?? null,
      positionLevelOverride: (levelOverride || null) as PositionLevel | null,
      status,
      confirmPossibleDuplicate: confirmDuplicate,
    };
    const res = current
      ? await api<{ person: PersonDto }>(`/api/admin/master/persons/${current.id}`, { method: "POST", body: { action: "update", version: current.version, data } })
      : await api<{ person: PersonDto }>("/api/admin/master/persons", { method: "POST", body: { kind, ...data } });
    setBusy(false);
    if (res.ok) {
      setErrors({});
      onSaved(res.data.person, current ? "update" : "create");
      return;
    }
    if (res.code === "VALIDATION_FAILED" && res.fields) {
      setErrors(res.fields as Errors);
      setFormError(res.message);
    } else if (res.code === "DUPLICATE") {
      setDuplicateWarning(res.message);
      setErrors({});
    } else if (res.code === "VERSION_CONFLICT") {
      setConflict(true);
      setFormError(res.message);
    } else {
      setFormError(res.message);
    }
  }

  const title = current ? `Ubah data ${internal ? "pegawai" : "eksternal"}` : internal ? "Tambah Pegawai" : "Tambah Data Eksternal";
  const field = (key: keyof Errors) => ({ "aria-invalid": errors[key] ? true : undefined, "aria-describedby": errors[key] ? fid(`${key}-err`) : undefined });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={internal ? "Data utama pegawai Setjen DPR RI. Kolom bertanda * wajib diisi." : "Peserta eksternal ASN maupun non-ASN. Kolom bertanda * wajib diisi."}
      size="lg"
      testId="person-form"
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button type="submit" form={fid("form")} size="sm" loading={busy} loadingLabel="Menyimpan…" disabled={!!duplicateWarning && !confirmDuplicate}>
            Simpan
          </Button>
        </>
      }
    >
      <form id={fid("form")} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {formError ? (
          <div role="alert" className="flex items-start justify-between gap-3 rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
            <span>{formError}</span>
            {conflict ? (
              <Button type="button" size="sm" variant="secondary" onClick={reloadLatest}>
                <RefreshCw aria-hidden="true" /> Muat versi terbaru
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fid("name")}>Nama lengkap dan gelar *</Label>
          <Input id={fid("name")} value={name} onChange={(e) => setName(e.target.value)} maxLength={PERSON_LIMITS.name + 20} autoComplete="off" {...field("name")} />
          <FieldError id={fid("name-err")}>{errors.name}</FieldError>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("nip")}>NIP{internal ? "" : " (bila ada)"}</Label>
            <Input
              id={fid("nip")}
              value={nip}
              onChange={(e) => setNip(e.target.value)}
              inputMode="numeric"
              autoComplete="off"
              placeholder="Angka saja, kosongkan bila tidak ada"
              className="tabular"
              {...field("nip")}
            />
            <FieldError id={fid("nip-err")}>{errors.nip}</FieldError>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("rank")}>Golongan{internal ? "" : " (bila ada)"}</Label>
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

        {internal ? (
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

        <div className="grid gap-4 sm:grid-cols-2">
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
              <span>
                Dideteksi dari teks jabatan (aturan Formulirku).{detected.actingPrefix ? " Plt./Plh./Pj. diurutkan setara jabatan yang diemban." : ""} Pilih koreksi bila deteksi tidak tepat.
              </span>
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fid("status")}>Status</Label>
            <Select id={fid("status")} value={status} onChange={(e) => setStatus(e.target.value as "ACTIVE" | "INACTIVE")}>
              <option value="ACTIVE">Aktif — dapat dipilih untuk kegiatan baru</option>
              <option value="INACTIVE">Nonaktif — riwayat tetap tersimpan</option>
            </Select>
          </div>
        </div>

        {duplicateWarning ? (
          <div role="alert" className="rounded-[12px] border border-warning/40 bg-warning/10 p-3.5 text-[13px] text-fg">
            <p className="font-medium text-warning">Kemungkinan data ganda</p>
            <p className="mt-1 text-fg-muted">{duplicateWarning}</p>
            <label className="mt-3 flex items-start gap-2.5">
              <input type="checkbox" checked={confirmDuplicate} onChange={(e) => setConfirmDuplicate(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
              <span>Saya sudah memeriksa; simpan sebagai orang yang berbeda.</span>
            </label>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
