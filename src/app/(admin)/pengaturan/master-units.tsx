"use client";

import { Pencil, Plus, Power, Search, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ConfirmDialog, Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { useAdminApi } from "../_components/admin-context";

export type OrganizerRow = { id: string; name: string; shortName: string | null; sortOrder: number; isActive: boolean; version: number; references: number };
export type WorkUnitRow = { id: string; name: string; isActive: boolean; source: "IMPORT" | "MANUAL"; version: number; personCount: number };

const fmt = new Intl.NumberFormat("id-ID");

function useFilter<T extends { name: string; shortName?: string | null }>(rows: T[], q: string) {
  return React.useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return rows;
    return rows.filter((r) => r.name.toLowerCase().includes(k) || (r.shortName ?? "").toLowerCase().includes(k));
  }, [rows, q]);
}

function IconButton({ label, onClick, children, danger }: { label: string; onClick: () => void; children: React.ReactNode; danger?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-[8px] text-fg-muted transition-colors focus-visible:outline-2 focus-visible:outline-focus",
        danger ? "hover:bg-danger-soft hover:text-danger" : "hover:bg-surface-muted hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

type Confirm = { kind: "toggle" | "delete"; id: string; name: string; version: number; active: boolean; blocked?: string } | null;

/** Master Unit Penyelenggara (DEC-097): tanpa daftar hardcode; nama unik tanpa membedakan huruf besar/kecil. */
export function OrganizerManager({ rows }: { rows: OrganizerRow[] }) {
  const api = useAdminApi();
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [edit, setEdit] = React.useState<null | { row: OrganizerRow | null }>(null);
  const [form, setForm] = React.useState({ name: "", shortName: "", sortOrder: "0" });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<Confirm>(null);
  const [confirmError, setConfirmError] = React.useState<string | null>(null);
  const list = useFilter(rows, q);

  function open(row: OrganizerRow | null) {
    setForm({ name: row?.name ?? "", shortName: row?.shortName ?? "", sortOrder: String(row?.sortOrder ?? (rows.length ? Math.max(...rows.map((r) => r.sortOrder)) + 1 : 1)) });
    setErrors({});
    setFormError(null);
    setEdit({ row });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const sortOrder = Number(form.sortOrder);
    const body = { name: form.name, shortName: form.shortName.trim() || null, sortOrder: Number.isFinite(sortOrder) ? Math.trunc(sortOrder) : -1 };
    const res = edit?.row
      ? await api(`/api/admin/master/organizers/${edit.row.id}`, { method: "POST", body: { action: "update", version: edit.row.version, ...body } })
      : await api("/api/admin/master/organizers", { method: "POST", body });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.fields ?? {});
      setFormError(res.message);
      return;
    }
    setEdit(null);
    router.refresh();
  }

  async function runConfirm() {
    if (!confirm) return;
    setBusy(true);
    setConfirmError(null);
    const body = confirm.kind === "delete" ? { action: "delete", version: confirm.version, confirm: true } : { action: confirm.active ? "deactivate" : "activate", version: confirm.version };
    const res = await api(`/api/admin/master/organizers/${confirm.id}`, { method: "POST", body });
    setBusy(false);
    if (!res.ok) return setConfirmError(res.message);
    setConfirm(null);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="organizer-manager">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
          <Input aria-label="Cari unit penyelenggara" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari nama atau singkatan…" className="h-10 pl-9" />
        </div>
        <Button size="sm" onClick={() => open(null)}>
          <Plus aria-hidden="true" /> Tambah unit penyelenggara
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line-input/60 px-4 py-6 text-center text-[13px] text-fg-muted">
          Belum ada unit penyelenggara. Tambahkan daftar resmi unit penyelenggara kegiatan.
        </p>
      ) : (
        <div className="relative overflow-x-auto rounded-[12px] border border-glass-line">
          <table className="w-full min-w-[560px] text-left text-[13px]">
            <caption className="sr-only">Daftar unit penyelenggara</caption>
            <thead className="bg-surface-muted/70 text-fg-muted">
              <tr>
                <th scope="col" className="w-16 px-4 py-2.5 font-medium">Urutan</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Nama</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Singkatan</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium"><span className="sr-only">Aksi</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-glass-line bg-surface/50">
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="tabular px-4 py-2.5 text-fg-muted">{r.sortOrder}</td>
                  <td className="px-4 py-2.5 text-fg">{r.name}</td>
                  <td className="px-4 py-2.5 text-fg">{r.shortName ?? "-"}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={r.isActive ? "success" : "neutral"} dot>{r.isActive ? "Aktif" : "Nonaktif"}</Badge>
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <span className="inline-flex gap-0.5">
                      <IconButton label={`Ubah ${r.name}`} onClick={() => open(r)}><Pencil className="size-4" aria-hidden="true" /></IconButton>
                      <IconButton label={`${r.isActive ? "Nonaktifkan" : "Aktifkan"} ${r.name}`} onClick={() => { setConfirmError(null); setConfirm({ kind: "toggle", id: r.id, name: r.name, version: r.version, active: r.isActive }); }}>
                        <Power className="size-4" aria-hidden="true" />
                      </IconButton>
                      <IconButton danger label={`Hapus ${r.name}`} onClick={() => { setConfirmError(null); setConfirm({ kind: "delete", id: r.id, name: r.name, version: r.version, active: r.isActive, ...(r.references > 0 ? { blocked: "Unit ini sudah dipakai kegiatan sehingga tidak dapat dihapus. Nonaktifkan sebagai gantinya." } : {}) }); }}>
                        <Trash2 className="size-4" aria-hidden="true" />
                      </IconButton>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {edit ? (
        <Modal
          open
          onOpenChange={(o) => !o && setEdit(null)}
          title={edit.row ? "Ubah unit penyelenggara" : "Tambah unit penyelenggara"}
          description="Nama ditulis sesuai nomenklatur resmi. Perubahan nama tidak mengubah PDF final yang sudah diarsipkan."
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setEdit(null)}>Batal</Button>
              <Button size="sm" type="submit" form="form-organizer" loading={busy} loadingLabel="Menyimpan…">Simpan</Button>
            </>
          }
        >
          <form id="form-organizer" onSubmit={save} noValidate className="flex flex-col gap-4">
            {formError ? <p role="alert" className="rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">{formError}</p> : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="org-name">Nama unit *</Label>
              <Input id="org-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "org-name-err" : undefined} />
              <FieldError id="org-name-err">{errors.name}</FieldError>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="org-short">Singkatan (opsional)</Label>
                <Input id="org-short" value={form.shortName} onChange={(e) => setForm({ ...form, shortName: e.target.value })} aria-invalid={errors.shortName ? true : undefined} aria-describedby={errors.shortName ? "org-short-err" : undefined} />
                <FieldError id="org-short-err">{errors.shortName}</FieldError>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="org-order">Urutan tampil</Label>
                <Input id="org-order" inputMode="numeric" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} aria-invalid={errors.sortOrder ? true : undefined} aria-describedby={errors.sortOrder ? "org-order-err" : undefined} />
                <FieldError id="org-order-err">{errors.sortOrder}</FieldError>
              </div>
            </div>
          </form>
        </Modal>
      ) : null}

      {confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          tone={confirm.kind === "toggle" && !confirm.active ? "primary" : "danger"}
          title={confirm.kind === "delete" ? "Hapus unit penyelenggara?" : confirm.active ? "Nonaktifkan unit penyelenggara?" : "Aktifkan unit penyelenggara?"}
          confirmLabel={confirm.kind === "delete" ? "Hapus permanen" : confirm.active ? "Nonaktifkan" : "Aktifkan"}
          busy={busy}
          error={confirmError ?? confirm.blocked ?? null}
          onConfirm={() => void runConfirm()}
          description={
            confirm.kind === "delete" ? (
              <span><strong className="text-fg">{confirm.name}</strong> dihapus permanen hanya bila belum pernah dipakai kegiatan. Server memeriksa ulang sebelum menghapus.</span>
            ) : confirm.active ? (
              <span><strong className="text-fg">{confirm.name}</strong> tidak dapat dipilih untuk kegiatan baru. Kegiatan lama tetap memakai unit ini.</span>
            ) : (
              <span><strong className="text-fg">{confirm.name}</strong> dapat dipilih kembali untuk kegiatan baru.</span>
            )
          }
        />
      ) : null}
    </div>
  );
}

/** Referensi Unit Kerja internal (DEC-099) — dibentuk dari Excel database pegawai + tambahan manual. */
export function WorkUnitManager({ rows }: { rows: WorkUnitRow[] }) {
  const api = useAdminApi();
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [edit, setEdit] = React.useState<null | { row: WorkUnitRow | null }>(null);
  const [name, setName] = React.useState("");
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<Confirm>(null);
  const [confirmError, setConfirmError] = React.useState<string | null>(null);
  const list = useFilter(rows, q);

  function open(row: WorkUnitRow | null) {
    setName(row?.name ?? "");
    setErrors({});
    setFormError(null);
    setEdit({ row });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = edit?.row
      ? await api(`/api/admin/master/work-units/${edit.row.id}`, { method: "POST", body: { action: "rename", version: edit.row.version, name } })
      : await api("/api/admin/master/work-units", { method: "POST", body: { name } });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.fields ?? {});
      setFormError(res.message);
      return;
    }
    setEdit(null);
    router.refresh();
  }

  async function runConfirm() {
    if (!confirm) return;
    setBusy(true);
    setConfirmError(null);
    const body = confirm.kind === "delete" ? { action: "delete", version: confirm.version, confirm: true } : { action: confirm.active ? "deactivate" : "activate", version: confirm.version };
    const res = await api(`/api/admin/master/work-units/${confirm.id}`, { method: "POST", body });
    setBusy(false);
    if (!res.ok) return setConfirmError(res.message);
    setConfirm(null);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="work-unit-manager">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
          <Input aria-label="Cari unit kerja" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari unit kerja…" className="h-10 pl-9" />
        </div>
        <Button size="sm" variant="secondary" onClick={() => open(null)}>
          <Plus aria-hidden="true" /> Tambah unit kerja
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line-input/60 px-4 py-6 text-center text-[13px] text-fg-muted">
          Referensi masih kosong. Unit kerja dibentuk saat impor Database Pegawai (setelah dikonfirmasi) atau ditambahkan di sini.
        </p>
      ) : (
        <div className="relative max-h-[420px] overflow-auto rounded-[12px] border border-glass-line">
          <table className="w-full min-w-[560px] text-left text-[13px]">
            <caption className="sr-only">Referensi unit kerja</caption>
            <thead className="sticky top-0 bg-surface-muted text-fg-muted">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Unit kerja</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Pegawai</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium"><span className="sr-only">Aksi</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-glass-line bg-surface/50">
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5 text-fg">{r.name}</td>
                  <td className="tabular px-4 py-2.5 text-right text-fg">{fmt.format(r.personCount)}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={r.isActive ? "success" : "neutral"} dot>{r.isActive ? "Aktif" : "Nonaktif"}</Badge>
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <span className="inline-flex gap-0.5">
                      <IconButton label={`Ubah nama ${r.name}`} onClick={() => open(r)}><Pencil className="size-4" aria-hidden="true" /></IconButton>
                      <IconButton label={`${r.isActive ? "Nonaktifkan" : "Aktifkan"} ${r.name}`} onClick={() => { setConfirmError(null); setConfirm({ kind: "toggle", id: r.id, name: r.name, version: r.version, active: r.isActive }); }}>
                        <Power className="size-4" aria-hidden="true" />
                      </IconButton>
                      <IconButton danger label={`Hapus ${r.name}`} onClick={() => { setConfirmError(null); setConfirm({ kind: "delete", id: r.id, name: r.name, version: r.version, active: r.isActive, ...(r.personCount > 0 ? { blocked: "Unit kerja masih dirujuk data pegawai sehingga tidak dapat dihapus. Nonaktifkan sebagai gantinya." } : {}) }); }}>
                        <Trash2 className="size-4" aria-hidden="true" />
                      </IconButton>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {edit ? (
        <Modal
          open
          onOpenChange={(o) => !o && setEdit(null)}
          title={edit.row ? "Ubah nama unit kerja" : "Tambah unit kerja"}
          description="Gunakan nomenklatur resmi. Nama yang sama dengan beda huruf besar/kecil atau spasi dianggap ganda."
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setEdit(null)}>Batal</Button>
              <Button size="sm" type="submit" form="form-work-unit" loading={busy} loadingLabel="Menyimpan…">Simpan</Button>
            </>
          }
        >
          <form id="form-work-unit" onSubmit={save} noValidate className="flex flex-col gap-3">
            {formError ? <p role="alert" className="rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">{formError}</p> : null}
            <Label htmlFor="wu-name">Nama unit kerja *</Label>
            <Input id="wu-name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "wu-name-err" : undefined} />
            <FieldError id="wu-name-err">{errors.name}</FieldError>
          </form>
        </Modal>
      ) : null}

      {confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          tone={confirm.kind === "toggle" && !confirm.active ? "primary" : "danger"}
          title={confirm.kind === "delete" ? "Hapus unit kerja?" : confirm.active ? "Nonaktifkan unit kerja?" : "Aktifkan unit kerja?"}
          confirmLabel={confirm.kind === "delete" ? "Hapus permanen" : confirm.active ? "Nonaktifkan" : "Aktifkan"}
          busy={busy}
          error={confirmError ?? confirm.blocked ?? null}
          onConfirm={() => void runConfirm()}
          description={
            confirm.kind === "delete" ? (
              <span><strong className="text-fg">{confirm.name}</strong> dihapus permanen hanya bila tidak dirujuk data pegawai mana pun.</span>
            ) : confirm.active ? (
              <span><strong className="text-fg">{confirm.name}</strong> tidak dapat dipilih untuk data baru. Pegawai yang sudah memakai unit ini tidak berubah.</span>
            ) : (
              <span><strong className="text-fg">{confirm.name}</strong> dapat dipilih kembali.</span>
            )
          }
        />
      ) : null}
    </div>
  );
}
