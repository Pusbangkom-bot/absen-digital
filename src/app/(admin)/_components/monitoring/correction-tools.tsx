"use client";

import { Copy, KeyRound, Link2, ShieldCheck, UserCheck, X } from "lucide-react";
import * as React from "react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/field";
import { Select } from "@/shared/ui/select";
import { useAdminApi } from "../admin-context";
import { Notice, ReasonField } from "../activities/shared";
import { longDate, wibClock, wibDay } from "./monitoring-ui";

type Grant = { id: string; formType: string; sessionId: string; rosterEntryId: string; reason: string; validUntil: string; createdAt: string; status: "AKTIF" | "TERPAKAI" | "DICABUT" | "KEDALUWARSA" };
const STATUS: Record<Grant["status"], { label: string; tone: "success" | "neutral" | "warning" | "info" }> = {
  AKTIF: { label: "Aktif", tone: "success" },
  TERPAKAI: { label: "Terpakai", tone: "info" },
  DICABUT: { label: "Dicabut", tone: "neutral" },
  KEDALUWARSA: { label: "Kedaluwarsa", tone: "warning" },
};
/** TD-M7-03 (keputusan PO): 1, 6, 12, atau 24 jam; bawaan 24 jam. */
const VALIDITY = [
  { h: 1, label: "1 jam" },
  { h: 6, label: "6 jam" },
  { h: 12, label: "12 jam" },
  { h: 24, label: "24 jam" },
];
const when = (iso: string) => `${longDate(wibDay(iso))} pukul ${wibClock(iso)} WIB`;

/**
 * M7 §7 — Izinkan Isi Ulang (grant individual) di Detail Monitoring. Hanya untuk orang × form × sesi yang dipantau,
 * setelah tanda tangan sebelumnya dihapus. Tautan ditampilkan SEKALI (token tidak disimpan); sesi umum tetap tertutup.
 */
export function RefillSection({ activityId, entryId, formType, sessionId, name }: { activityId: string; entryId: string; formType: string; sessionId: string; name: string }) {
  const api = useAdminApi();
  const [grants, setGrants] = React.useState<Grant[] | null>(null);
  const [mode, setMode] = React.useState<"idle" | "create" | "revoke">("idle");
  const [reason, setReason] = React.useState("");
  const [hours, setHours] = React.useState(24);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [link, setLink] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let alive = true;
    void api<{ grants: Grant[] }>(`/api/admin/activities/${activityId}/akses-ulang?entri=${entryId}`).then((r) => {
      if (alive && r.ok) setGrants(r.data.grants.filter((g) => g.formType === formType && g.sessionId === sessionId));
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, entryId, formType, sessionId, tick]);
  const current = grants?.[0] ?? null;
  const open = current?.status === "AKTIF" ? current : null;

  async function create() {
    if (busy) return;
    if (reason.trim().length < 3) return setError("Alasan wajib diisi (minimal 3 karakter).");
    setBusy(true);
    const r = await api<{ link: string }>(`/api/admin/activities/${activityId}/akses-ulang`, { method: "POST", body: { action: "create", formType, sessionId, rosterEntryId: entryId, reason, validHours: hours } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setLink(r.data.link);
    setMode("idle");
    setReason("");
    setTick((x) => x + 1);
  }
  async function revoke() {
    if (!open || busy) return;
    if (reason.trim().length < 3) return setError("Alasan wajib diisi (minimal 3 karakter).");
    setBusy(true);
    const r = await api(`/api/admin/activities/${activityId}/akses-ulang`, { method: "POST", body: { action: "revoke", grantId: open.id, reason } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setLink(null);
    setMode("idle");
    setReason("");
    setTick((x) => x + 1);
  }
  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-[12px] border border-glass-line bg-surface/50 p-3.5" aria-label="Pengisian ulang individual" data-testid="refill-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-fg">
          <KeyRound className="size-4 text-fg-muted" aria-hidden="true" /> Pengisian ulang
        </p>
        {current ? (
          <Badge tone={STATUS[current.status].tone} data-testid="refill-status">
            {STATUS[current.status].label}
          </Badge>
        ) : null}
      </div>
      {open ? <p className="text-[12.5px] text-fg-muted">Berlaku sampai {when(open.validUntil)}. Hanya {name} pada sesi ini yang mendapat akses; sesi umum tetap tertutup.</p> : <p className="text-[12.5px] text-fg-muted">Beri akses pengisian ulang hanya untuk peserta ini pada sesi ini (setelah tanda tangan sebelumnya dihapus). Sesi umum tetap tertutup.</p>}
      {link ? (
        <div className="flex flex-col gap-2 rounded-[10px] border border-accent/40 bg-accent-soft/40 p-3" data-testid="refill-link">
          <p className="text-[12.5px] font-medium text-fg">Tautan pengisian ulang (ditampilkan sekali):</p>
          <p className="break-all font-mono text-[12px] text-fg">{link}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => void copy()} data-testid="refill-copy">
              <Copy aria-hidden="true" /> {copied ? "Tersalin" : "Salin Tautan"}
            </Button>
            <span className="text-[12px] text-fg-muted">Bila hilang, buat tautan pengganti — akses lama dicabut otomatis.</span>
          </div>
        </div>
      ) : null}
      {mode === "create" ? (
        <div className="flex flex-col gap-3">
          {open ? <Notice tone="info">Tautan pengganti akan mencabut akses yang masih aktif; tautan lama tidak dapat dipakai lagi.</Notice> : null}
          <ReasonField id="refill-reason" value={reason} onChange={(v) => { setReason(v); setError(null); }} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="refill-hours">Berlaku sampai</Label>
            <Select id="refill-hours" value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} data-testid="refill-hours">
              {VALIDITY.map((v) => (
                <option key={v.h} value={v.h}>
                  {v.label} dari sekarang
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => { setMode("idle"); setError(null); }} disabled={busy}>
              Batal
            </Button>
            <Button type="button" size="sm" onClick={() => void create()} loading={busy} loadingLabel="Membuat…" data-testid="refill-create">
              <Link2 aria-hidden="true" /> Buat Akses
            </Button>
          </div>
        </div>
      ) : mode === "revoke" ? (
        <div className="flex flex-col gap-3">
          <ReasonField id="refill-revoke-reason" value={reason} onChange={(v) => { setReason(v); setError(null); }} label="Alasan pencabutan *" />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => { setMode("idle"); setError(null); }} disabled={busy}>
              Batal
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={() => void revoke()} loading={busy} loadingLabel="Mencabut…" data-testid="refill-revoke-confirm">
              <X aria-hidden="true" /> Cabut Akses
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {open ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => { setMode("create"); setReason(""); setHours(24); setError(null); }} data-testid="refill-replace">
                <Link2 aria-hidden="true" /> Buat Tautan Pengganti
              </Button>
              <Button type="button" variant="secondary" size="sm" className="border-danger/45 text-danger hover:border-danger hover:bg-danger-soft" onClick={() => { setMode("revoke"); setReason(""); setError(null); }} data-testid="refill-revoke">
                <X aria-hidden="true" /> Cabut Akses
              </Button>
            </div>
          ) : (
            <Button type="button" variant="secondary" size="sm" onClick={() => { setMode("create"); setReason(""); setHours(24); setError(null); }} data-testid="refill-open">
              <KeyRound aria-hidden="true" /> Izinkan Isi Ulang
            </Button>
          )}
        </div>
      )}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}

type OtherView = { entryId: string; status: "PERLU_VERIFIKASI" | "TERVERIFIKASI"; resolution: { action: string; personName: string | null; reason: string; at: string } | null };
type Candidate = { personId: string; name: string; kind: "INTERNAL" | "EXTERNAL"; nipMasked: string | null; unit: string; match: "NIP" | "NAMA" };
const RES_LABEL: Record<string, string> = { VERIFIED_EXTERNAL: "Terverifikasi sebagai eksternal", LINKED_MASTER: "Ditautkan ke data master", PROMOTED_MASTER: "Dimasukkan ke data master" };

/**
 * M7 §9 — tinjau identitas Lainnya (manual). Tidak menggabung otomatis; catatan & tanda tangan historis tetap sama;
 * roster/penyebut/statistik tidak berubah.
 */
export function OtherResolutionSection({ activityId, entryId }: { activityId: string; entryId: string }) {
  const api = useAdminApi();
  const [view, setView] = React.useState<OtherView | null>(null);
  const [cands, setCands] = React.useState<Candidate[] | null>(null);
  const [open, setOpen] = React.useState(false);
  const [action, setAction] = React.useState<"VERIFIED_EXTERNAL" | "LINKED_MASTER" | "PROMOTED_MASTER" | "REOPENED">("VERIFIED_EXTERNAL");
  const [personId, setPersonId] = React.useState<string | null>(null);
  const [dupOk, setDupOk] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  const ids = React.useId();
  React.useEffect(() => {
    let alive = true;
    void api<{ entries: OtherView[] }>(`/api/admin/activities/${activityId}/lainnya`).then((r) => {
      if (alive && r.ok) setView(r.data.entries.find((e) => e.entryId === entryId) ?? null);
    });
    return () => {
      alive = false;
    };
  }, [api, activityId, entryId, tick]);
  async function start() {
    setOpen(true);
    setError(null);
    setReason("");
    setAction(view?.status === "TERVERIFIKASI" ? "REOPENED" : "VERIFIED_EXTERNAL");
    const r = await api<{ candidates: Candidate[] }>(`/api/admin/activities/${activityId}/lainnya?kandidat=${entryId}`);
    if (r.ok) setCands(r.data.candidates);
  }
  async function submit() {
    if (busy) return;
    if (reason.trim().length < 3) return setError("Alasan wajib diisi (minimal 3 karakter).");
    if (action === "LINKED_MASTER" && !personId) return setError("Pilih data master yang akan ditautkan.");
    setBusy(true);
    const r = await api(`/api/admin/activities/${activityId}/lainnya`, { method: "POST", body: { entryId, action, personId: action === "LINKED_MASTER" ? personId : null, reason, confirmPossibleDuplicate: dupOk } });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setOpen(false);
    setTick((x) => x + 1);
  }
  if (!view) return null;
  return (
    <section className="flex flex-col gap-3 rounded-[12px] border border-glass-line bg-surface/50 p-3.5" aria-label="Verifikasi identitas Lainnya" data-testid="other-resolution">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-fg">
          <UserCheck className="size-4 text-fg-muted" aria-hidden="true" /> Identitas Lainnya
        </p>
        <Badge tone={view.status === "TERVERIFIKASI" ? "success" : "warning"} data-testid="other-status">
          {view.status === "TERVERIFIKASI" ? "Terverifikasi" : "Perlu verifikasi"}
        </Badge>
      </div>
      {view.resolution ? (
        <p className="text-[12.5px] text-fg-muted">
          {RES_LABEL[view.resolution.action] ?? "Terverifikasi"}
          {view.resolution.personName ? ` (${view.resolution.personName})` : ""} · {longDate(wibDay(view.resolution.at))}
        </p>
      ) : null}
      <p className="text-[12px] text-fg-muted">Catatan dan tanda tangan historis tetap sama; roster dan statistik tidak berubah.</p>
      {!open ? (
        <div>
          <Button type="button" variant="secondary" size="sm" onClick={() => void start()} data-testid="other-review">
            <ShieldCheck aria-hidden="true" /> {view.status === "TERVERIFIKASI" ? "Batalkan verifikasi" : "Tinjau identitas"}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {view.status === "PERLU_VERIFIKASI" ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-[13px] font-medium text-fg">Tindakan</legend>
              {(
                [
                  ["VERIFIED_EXTERNAL", "Verifikasi sebagai peserta eksternal"],
                  ["LINKED_MASTER", "Tautkan ke data master yang sudah ada"],
                  ["PROMOTED_MASTER", "Masukkan ke data master (eksternal)"],
                ] as const
              ).map(([v, l]) => (
                <label key={v} className="flex cursor-pointer items-center gap-2.5 text-[13.5px] text-fg">
                  <input type="radio" name={`${ids}-act`} checked={action === v} onChange={() => setAction(v)} className="size-4 accent-[var(--accent)]" data-testid={`other-action-${v}`} />
                  {l}
                </label>
              ))}
            </fieldset>
          ) : null}
          {action === "LINKED_MASTER" ? (
            cands && cands.length ? (
              <ul className="flex flex-col divide-y divide-glass-line rounded-[10px] border border-glass-line" aria-label="Kandidat data master">
                {cands.map((c) => (
                  <li key={c.personId} className="px-3 py-2 text-[13px]">
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <input type="radio" name={`${ids}-cand`} checked={personId === c.personId} onChange={() => setPersonId(c.personId)} className="mt-1 size-4 accent-[var(--accent)]" />
                      <span>
                        <span className="font-medium text-fg">{c.name}</span> <Badge tone="neutral">{c.match === "NIP" ? "NIP sama" : "Nama sama"}</Badge>
                        <span className="block text-[12px] text-fg-muted">
                          {c.kind === "INTERNAL" ? "Internal" : "Eksternal"} · {c.unit}
                          {c.nipMasked ? ` · NIP ${c.nipMasked}` : ""}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12.5px] text-fg-muted">Tidak ada kandidat data master yang cocok.</p>
            )
          ) : null}
          {action === "PROMOTED_MASTER" ? (
            <label className="flex items-start gap-2.5 text-[12.5px] text-fg">
              <input type="checkbox" checked={dupOk} onChange={(e) => setDupOk(e.target.checked)} className="mt-0.5 size-4 accent-[#C5A66D]" />
              Saya sudah memeriksa kemungkinan duplikat nama pada data master.
            </label>
          ) : null}
          <ReasonField id="other-reason" value={reason} onChange={(v) => { setReason(v); setError(null); }} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)} disabled={busy}>
              Batal
            </Button>
            <Button type="button" size="sm" onClick={() => void submit()} loading={busy} loadingLabel="Menyimpan…" data-testid="other-submit">
              Simpan
            </Button>
          </div>
        </div>
      )}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}
