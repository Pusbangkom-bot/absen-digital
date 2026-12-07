"use client";

import { BedDouble, CalendarClock, Check, ChevronDown, CircleAlert, Info, Loader2, MapPin, PackageCheck, RefreshCw, Search, UserRound } from "lucide-react";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { Modal } from "@/shared/ui/dialog";
import { FieldError, Input, Label } from "@/shared/ui/field";
import { ClearSignatureButton, SignatureField, type SignatureHandle } from "./signature-field";

// ── Tipe kontrak API publik (allowlist) ─────────────────────────────────────
type Session = { id: string; date: string; endDate: string; dateLabel: string; endDateLabel: string | null; start: string; end: string; title: string | null };
type Status = "TERBUKA" | "BELUM_DIBUKA" | "DITUTUP" | "FINAL" | "TIDAK_ADA_SESI";
export type PublicStateView = {
  form: { ref: string; type: "PESERTA" | "PENGAJAR" | "UMUM" | "NARASUMBER" | "SEMINAR_KIT" | "CHECKIN"; kind: "PELATIHAN" | "NONPELATIHAN"; title: string; activityName: string; organizerName: string | null; allowOther: boolean; location?: string | null; trial?: boolean };
  status: Status;
  sessions: Session[];
  nextOpen: { dateLabel: string; time: string } | null;
  serverTime: string;
  /** M6.1: daftar barang versi berlaku (hanya Seminar Kit & saat terbuka). */
  kit?: { versionId: string; items: Array<{ id: string; label: string }> } | null;
};
type NameItem = { id: string; name: string; hint: string | null };
type Identity = { entry: { id: string; name: string; nip: string | null; positionTitle: string; unitName: string; unitLabel: string }; sessions: Session[] };
type Receipt = { replayed: boolean; name: string; session: Session; recordedAt: string; recordedAtLabel: string; kit?: { checked: number; total: number } };
type ApiErr = { ok: false; status: number; code: string; message: string; fields?: Record<string, string>; network?: boolean };
type ApiOk<T> = { ok: true; status: number; data: T };

const TIMEOUT_MS = 25_000;

async function call<T>(body: Record<string, unknown>): Promise<ApiOk<T> | ApiErr> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch("/api/public/attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ctrl.signal });
    const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string; fields?: Record<string, string> } } | null;
    if (res.ok) return { ok: true, status: res.status, data: json as T };
    return { ok: false, status: res.status, code: json?.error?.code ?? "INTERNAL", message: json?.error?.message ?? "Terjadi kesalahan pada sistem. Silakan coba lagi.", ...(json?.error?.fields ? { fields: json.error.fields } : {}) };
  } catch {
    return { ok: false, status: 0, code: "NETWORK", message: "Status pengiriman belum dapat dipastikan. Coba kirim ulang.", network: true };
  } finally {
    window.clearTimeout(timer);
  }
}

/** UUID v4 dari getRandomValues (tersedia juga di konteks HTTP non-aman pada jaringan lokal UAT). */
function uuidV4(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const REMEMBER_PREFIX = "absen-digital:ingat:";
function rememberRead(ref: string): string | null {
  try {
    const v = localStorage.getItem(REMEMBER_PREFIX + ref);
    return v && /^[0-9a-f-]{36}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
function rememberWrite(ref: string, entryId: string | null) {
  try {
    if (entryId) localStorage.setItem(REMEMBER_PREFIX + ref, entryId);
    else localStorage.removeItem(REMEMBER_PREFIX + ref);
  } catch {
    /* penyimpanan tidak tersedia — fitur ingat nama nonaktif */
  }
}

function sessionLine(s: Session): string {
  const date = s.endDateLabel ? `${s.dateLabel} ${s.start} WIB – ${s.endDateLabel} ${s.end} WIB` : `${s.dateLabel} · ${s.start}–${s.end} WIB`;
  return date;
}

const STATUS_COPY: Record<Exclude<Status, "TERBUKA">, { title: string; body: string }> = {
  BELUM_DIBUKA: { title: "Absensi belum dibuka", body: "Silakan kembali sesuai jadwal." },
  DITUTUP: { title: "Absensi sedang ditutup", body: "Hubungi penyelenggara bila diperlukan." },
  FINAL: { title: "Daftar hadir telah final", body: "Daftar hadir ini tidak lagi menerima pengisian." },
  TIDAK_ADA_SESI: { title: "Belum ada sesi mengajar yang dapat diisi", body: "Hubungi penyelenggara bila Anda seharusnya mengajar pada sesi yang sedang berlangsung." },
};

/** M6.1: salinan status khusus form pendukung (Seminar Kit / Check-in). */
const AUX_STATUS_COPY: Record<Exclude<Status, "TERBUKA">, { title: string; body: string }> = {
  BELUM_DIBUKA: { title: "Pengisian belum dibuka", body: "Silakan kembali sesuai jadwal pengisian." },
  DITUTUP: { title: "Pengisian sedang ditutup", body: "Hubungi panitia bila diperlukan." },
  FINAL: { title: "Daftar telah final", body: "Daftar ini tidak lagi menerima pengisian." },
  TIDAK_ADA_SESI: { title: "Pengisian belum tersedia", body: "Hubungi panitia bila diperlukan." },
};

type Selection = { kind: "entry"; id: string; name: string; identity: Identity | null } | { kind: "other" } | null;
type OtherFields = { name: string; nip: string; positionTitle: string; institution: string };
const EMPTY_OTHER: OtherFields = { name: "", nip: "", positionTitle: "", institution: "" };
type Phase = { t: "form" } | { t: "pending" } | { t: "uncertain" } | { t: "success"; receipt: Receipt };

export function PublicAttendance({ token, initial }: { token: string; initial: PublicStateView }) {
  const [state, setState] = React.useState<PublicStateView>(initial);
  const [refreshing, setRefreshing] = React.useState(false);
  const [selection, setSelection] = React.useState<Selection>(null);
  const [other, setOther] = React.useState<OtherFields>(EMPTY_OTHER);
  const [sessionId, setSessionId] = React.useState<string | null>(null);
  const [sigEmpty, setSigEmpty] = React.useState(true);
  const [remember, setRemember] = React.useState(false);
  const [phase, setPhase] = React.useState<Phase>({ t: "form" });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [alert, setAlert] = React.useState<{ tone: "danger" | "warning" | "info"; text: string } | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const sigRef = React.useRef<SignatureHandle | null>(null);
  /** Upaya kirim terakhir: kunci idempotensi + badan permintaan PERSIS (dipakai ulang saat hasil belum pasti). */
  const attempt = React.useRef<{ key: string; fp: string; body: Record<string, unknown> } | null>(null);
  const alertRef = React.useRef<HTMLDivElement | null>(null);
  const formType = state.form.type;
  const isKit = formType === "SEMINAR_KIT";
  const isAux = isKit || formType === "CHECKIN";
  const withTitle = state.form.kind === "PELATIHAN" && !isAux;
  const [kitChecked, setKitChecked] = React.useState<string[]>([]);
  const kitItems = state.kit?.items ?? [];
  const kitVersion = state.kit?.versionId ?? null;
  // Versi daftar barang berubah → centang lama tidak dibawa (harus dipilih & ditandatangani ulang).
  const kitVersionRef = React.useRef(kitVersion);
  React.useEffect(() => {
    if (kitVersionRef.current !== kitVersion) {
      kitVersionRef.current = kitVersion;
      setKitChecked([]);
    }
  }, [kitVersion]);

  const sessions: Session[] = selection?.kind === "entry" && selection.identity ? selection.identity.sessions : state.sessions;
  const effectiveSession = sessions.length === 1 ? sessions[0]!.id : sessionId && sessions.some((s) => s.id === sessionId) ? sessionId : null;
  const staleSession = !!sessionId && sessions.length > 1 && !sessions.some((s) => s.id === sessionId);

  /** Nama/sesi berubah → tanda tangan draf & upaya idempotensi lama dibuang (tidak dibawa ke konteks baru). */
  const resetSignature = React.useCallback((why: string | null) => {
    const had = sigRef.current && !sigRef.current.isEmpty();
    sigRef.current?.clear();
    attempt.current = null;
    if (had && why) setNotice(why);
  }, []);

  const refresh = React.useCallback(async () => {
    setRefreshing(true);
    const r = await call<PublicStateView>({ action: "state", token });
    if (r.ok) setState(r.data);
    setSelection((cur) => cur);
    setRefreshing(false);
    return r;
  }, [token]);

  const loadIdentity = React.useCallback(
    async (id: string, name: string, opts: { silent?: boolean } = {}) => {
      const r = await call<Identity>({ action: "identity", token, entryId: id });
      if (r.ok) {
        setSelection({ kind: "entry", id, name: r.data.entry.name, identity: r.data });
        return true;
      }
      if (r.code === "PARTICIPANT_MISMATCH") {
        rememberWrite(initial.form.ref, null);
        setRemember(false);
        setSelection(null);
        if (!opts.silent) setAlert({ tone: "warning", text: "Pilihan tidak tersedia lagi. Silakan pilih kembali." });
        else setNotice("Nama yang diingat di perangkat ini tidak tersedia lagi dan telah dilupakan.");
        return false;
      }
      setSelection({ kind: "entry", id, name, identity: null });
      setAlert({ tone: r.code === "NOT_ASSIGNED" ? "info" : "warning", text: r.message });
      return false;
    },
    [token, initial.form.ref],
  );

  // Ingat nama: validasi ulang terhadap roster terkini; tidak memulihkan tanda tangan, tidak mengirim otomatis.
  React.useEffect(() => {
    const remembered = rememberRead(initial.form.ref);
    if (!remembered || initial.status !== "TERBUKA") return;
    let alive = true;
    void (async () => {
      const r = await call<Identity>({ action: "identity", token, entryId: remembered });
      if (!alive) return;
      setRemember(true);
      if (r.ok) setSelection({ kind: "entry", id: remembered, name: r.data.entry.name, identity: r.data });
      else if (r.code === "PARTICIPANT_MISMATCH") {
        rememberWrite(initial.form.ref, null);
        setRemember(false);
        setNotice("Nama yang diingat di perangkat ini tidak tersedia lagi dan telah dilupakan.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [token, initial.form.ref, initial.status]);

  // Perbarui daftar sesi saat tab kembali aktif (tanpa menghapus tanda tangan).
  const selRef = React.useRef(selection);
  React.useEffect(() => {
    selRef.current = selection;
  });
  React.useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      void refresh().then(() => {
        const sel = selRef.current;
        if (sel?.kind === "entry") void call<Identity>({ action: "identity", token, entryId: sel.id }).then((r) => {
          if (r.ok) setSelection((cur) => (cur?.kind === "entry" && cur.id === sel.id ? { ...cur, identity: r.data } : cur));
        });
      });
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [refresh, token]);

  React.useEffect(() => {
    if (alert) alertRef.current?.focus();
  }, [alert]);

  function choose(item: NameItem | "other") {
    setPickerOpen(false);
    setErrors({});
    setAlert(null);
    const same = item === "other" ? selection?.kind === "other" : selection?.kind === "entry" && selection.id === item.id;
    if (!same) {
      resetSignature("Tanda tangan dihapus karena nama berubah. Silakan tanda tangani kembali.");
      setSessionId(null);
    }
    if (item === "other") {
      setSelection({ kind: "other" });
      return;
    }
    setSelection({ kind: "entry", id: item.id, name: item.name, identity: null });
    void loadIdentity(item.id, item.name).then((ok) => {
      if (ok && remember) rememberWrite(initial.form.ref, item.id);
    });
  }

  function chooseSession(id: string) {
    if (id === effectiveSession) return;
    resetSignature("Tanda tangan dihapus karena sesi berubah. Silakan tanda tangani kembali.");
    setSessionId(id);
  }

  function toggleKit(id: string, on: boolean) {
    resetSignature("Tanda tangan dihapus karena centang barang berubah. Silakan tanda tangani kembali.");
    setKitChecked((cur) => (on ? (cur.includes(id) ? cur : [...cur, id]) : cur.filter((x) => x !== id)));
    if (on && errors.kit) {
      setErrors(({ kit: _k, ...rest }) => rest);
      setAlert(null);
    }
  }

  function toggleRemember(on: boolean) {
    setRemember(on);
    rememberWrite(initial.form.ref, on && selection?.kind === "entry" ? selection.id : null);
  }

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (phase.t === "pending") return;
    setAlert(null);
    setNotice(null);
    // Hasil sebelumnya belum pasti → kirim ulang badan yang SAMA (kunci & tanda tangan identik), bukan TTD baru.
    if (phase.t === "uncertain" && attempt.current) {
      await send(attempt.current.body);
      return;
    }
    const errs: Record<string, string> = {};
    if (!selection) errs.name = "Silakan pilih nama.";
    if (selection?.kind === "other") {
      if (!other.name.trim()) errs.otherName = "Nama lengkap wajib diisi.";
      if (!other.positionTitle.trim()) errs.otherPosition = "Jabatan wajib diisi.";
      if (!other.institution.trim()) errs.otherInstitution = "Asal Instansi wajib diisi.";
    }
    if (!effectiveSession) errs.session = isAux ? "Pengisian tidak sedang dibuka." : sessions.length ? "Silakan pilih sesi." : "Tidak ada sesi yang sedang dibuka.";
    if (isKit && kitChecked.length === 0) errs.kit = "Centang minimal satu barang yang Anda terima.";
    const png = sigRef.current?.toPng() ?? null;
    if (!png) errs.signature = isKit ? "Silakan tanda tangani penerimaan." : formType === "CHECKIN" ? "Silakan tanda tangani check-in." : "Silakan tanda tangani daftar hadir.";
    setErrors(errs);
    if (Object.keys(errs).length) {
      setAlert({ tone: "danger", text: Object.values(errs)[0]! });
      return;
    }
    const identity = selection!.kind === "entry" ? { entryId: selection!.id } : { other: { name: other.name, nip: other.nip.trim() || null, positionTitle: other.positionTitle, institution: other.institution } };
    // Urutan centang mengikuti urutan barang (payload deterministik untuk idempotensi).
    const kit = isKit && kitVersion ? { versionId: kitVersion, items: kitItems.filter((i) => kitChecked.includes(i.id)).map((i) => i.id) } : null;
    const fp = JSON.stringify([effectiveSession, identity, png, kit]);
    // Kunci yang SAMA untuk payload identik, kunci baru bila payload berubah.
    if (!attempt.current || attempt.current.fp !== fp) {
      const key = uuidV4();
      attempt.current = { key, fp, body: { action: "submit", token, sessionId: effectiveSession, idempotencyKey: key, signature: png, ...identity, ...(kit ? { kit } : {}) } };
    }
    await send(attempt.current.body);
  }

  async function send(body: Record<string, unknown>) {
    setPhase({ t: "pending" });
    const r = await call<{ receipt: Receipt }>(body);
    if (r.ok) {
      attempt.current = null;
      if (remember && selection?.kind === "entry") rememberWrite(initial.form.ref, selection.id);
      setPhase({ t: "success", receipt: r.data.receipt });
      return;
    }
    if (r.network || r.status >= 500) {
      setPhase({ t: "uncertain" });
      setAlert({ tone: "warning", text: "Status pengiriman belum dapat dipastikan. Coba kirim ulang — kehadiran tidak akan tercatat ganda." });
      return;
    }
    setPhase({ t: "form" });
    if (r.fields) setErrors(r.fields);
    if (r.code === "ALREADY_SIGNED" || r.code === "ATTENDANCE_VOIDED") attempt.current = null;
    if (r.code === "KIT_VERSION_STALE") {
      // Daftar barang diperbarui panitia: muat ulang, centang & tanda tangan harus diulang.
      setKitChecked([]);
      resetSignature(null);
      void refresh();
    }
    if (r.code === "PARTICIPANT_MISMATCH" || r.code === "SESSION_MISMATCH") {
      setSelection(null);
      resetSignature(null);
      void refresh();
    }
    if (r.code === "SESSION_NOT_OPEN" || r.code === "NOT_ASSIGNED") void refresh();
    if (r.code === "USE_EXISTING_IDENTITY") {
      setErrors({ otherNip: "NIP ini sudah terdaftar pada daftar hadir. Pilih nama Anda dari daftar." });
    }
    setAlert({ tone: r.code === "ALREADY_SIGNED" ? "info" : "danger", text: r.message });
  }

  function backToForm() {
    setPhase({ t: "form" });
    setErrors({});
    setAlert(null);
    setNotice(null);
    setSessionId(null);
    setOther(EMPTY_OTHER);
    setKitChecked([]);
    attempt.current = null;
    const keep = remember && selection?.kind === "entry" ? selection : null;
    setSelection(keep ? { ...keep, identity: null } : null);
    void refresh().then(() => {
      if (keep) void loadIdentity(keep.id, keep.name, { silent: true });
    });
  }

  // ── Tampilan ──────────────────────────────────────────────────────────────
  if (phase.t === "success") {
    const s = phase.receipt.session;
    return (
      <Shell state={state}>
        <section aria-live="polite" className="flex flex-col items-center gap-3 px-1 py-6 text-center" data-testid="public-success">
          <span className="flex size-14 items-center justify-center rounded-full border border-success/40 bg-success/10 text-success">
            <Check className="size-7" aria-hidden="true" strokeWidth={2.25} />
          </span>
          <h2 className="text-[19px] font-semibold tracking-[-0.01em] text-fg" tabIndex={-1} ref={(el) => el?.focus()}>
            {isKit ? "Penerimaan Seminar Kit berhasil dicatat" : formType === "CHECKIN" ? "Check-in berhasil dicatat" : "Kehadiran berhasil dicatat"}
          </h2>
          <p className="text-[15px] font-medium text-fg">{phase.receipt.name}</p>
          {phase.receipt.kit ? (
            <p className="text-[14px] text-fg" data-testid="public-kit-receipt">
              {phase.receipt.kit.checked}/{phase.receipt.kit.total} barang dicentang
            </p>
          ) : null}
          {withTitle && s.title ? <p className="text-[14px] text-fg">{s.title}</p> : null}
          <p className="text-[13.5px] text-fg-muted">{sessionLine(s)}</p>
          <p className="text-[12.5px] text-fg-muted">Tercatat {phase.receipt.recordedAtLabel}</p>
          <p className="text-[13.5px] text-fg">Terima kasih.</p>
          <Button type="button" variant="secondary" onClick={backToForm} className="mt-2" data-testid="public-back">
            {isAux ? "Kembali" : "Kembali ke Daftar Hadir"}
          </Button>
        </section>
      </Shell>
    );
  }

  if (state.status !== "TERBUKA") {
    const copy = (isAux ? AUX_STATUS_COPY : STATUS_COPY)[state.status];
    return (
      <Shell state={state}>
        <section className="flex flex-col items-center gap-3 py-8 text-center" data-testid={`public-status-${state.status}`}>
          <span className="flex size-12 items-center justify-center rounded-full border border-glass-line bg-surface-muted text-fg-muted">
            <CalendarClock className="size-6" aria-hidden="true" />
          </span>
          <h2 className="text-[17px] font-semibold text-fg">{copy.title}</h2>
          <p className="max-w-xs text-[13.5px] text-fg-muted">
            {copy.body}
            {state.status === "BELUM_DIBUKA" && state.nextOpen ? ` Dibuka ${state.nextOpen.dateLabel} pukul ${state.nextOpen.time} WIB.` : ""}
          </p>
          {state.status !== "FINAL" ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void refresh()} loading={refreshing} loadingLabel="Memperbarui…">
              <RefreshCw aria-hidden="true" /> Perbarui
            </Button>
          ) : null}
        </section>
      </Shell>
    );
  }

  const pending = phase.t === "pending";
  const entryIdentity = selection?.kind === "entry" ? selection.identity : null;
  const personLabel = formType === "PENGAJAR" ? "Nama pengajar" : formType === "NARASUMBER" ? "Nama narasumber" : "Nama peserta";

  return (
    <Shell state={state}>
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-5" aria-busy={pending}>
        <div aria-live="polite" className="contents">
          {alert ? (
            <div
              ref={alertRef}
              tabIndex={-1}
              role={alert.tone === "danger" ? "alert" : "status"}
              data-testid="public-alert"
              className={cn(
                "flex items-start gap-2 rounded-[12px] border px-3.5 py-3 text-[13.5px] focus-visible:outline-2 focus-visible:outline-focus",
                alert.tone === "danger" ? "border-danger/40 bg-danger-soft text-fg" : alert.tone === "warning" ? "border-warning/45 bg-warning/10 text-fg" : "border-accent/40 bg-accent-soft text-fg",
              )}
            >
              <CircleAlert className={cn("mt-0.5 size-4 shrink-0", alert.tone === "danger" ? "text-danger" : alert.tone === "warning" ? "text-warning" : "text-accent-fg")} aria-hidden="true" />
              <span>{alert.text}</span>
            </div>
          ) : null}
          {notice ? (
            <p className="flex items-start gap-2 rounded-[12px] border border-glass-line bg-surface-muted px-3.5 py-2.5 text-[13px] text-fg" data-testid="public-notice">
              <Info className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" /> {notice}
            </p>
          ) : null}
        </div>

        {/* Nama */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pick-name">
            {personLabel} <span aria-hidden="true" className="text-danger">*</span>
          </Label>
          <button
            id="pick-name"
            type="button"
            onClick={() => setPickerOpen(true)}
            aria-haspopup="dialog"
            aria-describedby={errors.name ? "err-name" : undefined}
            data-testid="pick-name"
            className={cn(
              "flex h-12 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border bg-surface px-3.5 text-left text-[15px]",
              "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
              errors.name ? "border-danger" : "border-line-input hover:border-fg-muted",
            )}
          >
            <span className={cn("truncate", selection ? "text-fg" : "text-fg-muted")}>
              {selection?.kind === "other" ? "Lainnya (tidak ada di daftar)" : selection?.kind === "entry" ? selection.name : "Cari dan pilih nama"}
            </span>
            <ChevronDown className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          </button>
          <FieldError id="err-name">{errors.name}</FieldError>
        </div>

        {/* Identitas (read-only, dari snapshot daftar kegiatan) */}
        {selection?.kind === "entry" ? (
          entryIdentity ? (
            <section aria-label="Identitas" className="rounded-[14px] border border-glass-line bg-surface-muted/60 px-4 py-3" data-testid="public-identity">
              <p className="mb-2 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-accent-fg">{formType === "PENGAJAR" ? "Identitas Pengajar" : formType === "NARASUMBER" ? "Identitas Narasumber" : "Identitas Peserta"}</p>
              <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[14px]">
                <dt className="text-fg-muted">NIP</dt>
                <dd className="break-all font-medium tabular-nums text-fg" data-testid="identity-nip">{entryIdentity.entry.nip ?? "-"}</dd>
                <dt className="text-fg-muted">Jabatan</dt>
                <dd className="text-fg">{entryIdentity.entry.positionTitle}</dd>
                <dt className="text-fg-muted">{entryIdentity.entry.unitLabel}</dt>
                <dd className="text-fg">{entryIdentity.entry.unitName}</dd>
              </dl>
            </section>
          ) : (
            <p className="flex items-center gap-2 text-[13px] text-fg-muted">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Memuat identitas…
            </p>
          )
        ) : null}

        {selection?.kind === "other" ? (
          <section aria-label="Identitas Lainnya" className="flex flex-col gap-3 rounded-[14px] border border-glass-line bg-surface-muted/60 px-4 py-4" data-testid="public-other">
            <OtherInput id="o-name" label="Nama lengkap dan gelar" required value={other.name} error={errors.otherName} onChange={(v) => setOther({ ...other, name: v })} autoComplete="name" maxLength={300} />
            <OtherInput id="o-nip" label="NIP (jika memiliki)" value={other.nip} error={errors.otherNip} onChange={(v) => setOther({ ...other, nip: v })} inputMode="numeric" maxLength={40} hint="Kosongkan bila tidak memiliki NIP." />
            <OtherInput id="o-pos" label="Jabatan" required value={other.positionTitle} error={errors.otherPosition} onChange={(v) => setOther({ ...other, positionTitle: v })} maxLength={300} />
            <OtherInput id="o-inst" label="Asal Instansi" required value={other.institution} error={errors.otherInstitution} onChange={(v) => setOther({ ...other, institution: v })} autoComplete="organization" maxLength={300} />
          </section>
        ) : null}

        {/* M6.1: form pendukung — satu jendela pengisian (konteks, bukan pilihan) + checklist barang */}
        {isAux && selection && entryIdentity ? (
          <p className="flex items-start gap-2 text-[13px] text-fg-muted" data-testid="public-window">
            <CalendarClock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              Jadwal pengisian: {sessions[0] ? sessionLine(sessions[0]) : "tidak sedang dibuka"}
            </span>
          </p>
        ) : null}
        {isAux && errors.session ? <FieldError id="err-session">{errors.session}</FieldError> : null}

        {isKit && selection && entryIdentity ? (
          <fieldset className="flex flex-col gap-2" aria-describedby={["kit-help", errors.kit ? "err-kit" : null].filter(Boolean).join(" ")} data-testid="public-kit">
            <legend className="mb-0.5 text-[13px] font-medium text-fg">
              Seminar Kit yang diterima <span aria-hidden="true" className="text-danger">*</span>
            </legend>
            <p id="kit-help" className="text-[12.5px] leading-snug text-fg-muted">
              Centang hanya barang yang benar-benar Anda terima.
            </p>
            {kitItems.map((it) => {
              const on = kitChecked.includes(it.id);
              return (
                <label
                  key={it.id}
                  className={cn(
                    "flex min-h-12 cursor-pointer items-start gap-3 rounded-[12px] border px-3.5 py-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus",
                    on ? "border-accent bg-accent-soft/60" : "border-line-input bg-surface hover:border-fg-muted",
                  )}
                  data-testid="kit-option"
                >
                  <input type="checkbox" checked={on} onChange={(e) => toggleKit(it.id, e.target.checked)} disabled={pending} className="mt-0.5 size-[18px] shrink-0 accent-[#C5A66D]" />
                  <span className="min-w-0 break-words text-[14.5px] text-fg">{it.label}</span>
                </label>
              );
            })}
            <p className="text-[13px] font-medium tabular-nums text-fg" aria-live="polite" data-testid="kit-count">
              {kitChecked.length}/{kitItems.length} barang dicentang
            </p>
            <p className="text-[12px] leading-snug text-fg-muted">Penerimaan sebagian diperbolehkan. Barang yang tidak dicentang dicatat sebagai belum dikonfirmasi diterima.</p>
            <FieldError id="err-kit">{errors.kit}</FieldError>
          </fieldset>
        ) : null}

        {/* Sesi */}
        {!isAux && selection && (selection.kind === "other" || entryIdentity) ? (
          <fieldset className="flex flex-col gap-2" aria-describedby={errors.session ? "err-session" : undefined}>
            <legend className="mb-1.5 text-[13px] font-medium text-fg">
              {withTitle ? "Mata Pelatihan" : "Sesi"} <span aria-hidden="true" className="text-danger">*</span>
            </legend>
            {sessions.length === 0 ? <p className="text-[13.5px] text-fg-muted">Tidak ada sesi yang sedang dibuka.</p> : null}
            {sessions.map((s) => {
              const checked = effectiveSession === s.id;
              return (
                <label
                  key={s.id}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-[12px] border px-3.5 py-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus",
                    checked ? "border-accent bg-accent-soft/60" : "border-line-input bg-surface hover:border-fg-muted",
                  )}
                  data-testid="session-option"
                >
                  <input type="radio" name="session" value={s.id} checked={checked} onChange={() => chooseSession(s.id)} className="mt-1 size-4 accent-[#C5A66D]" />
                  <span className="flex min-w-0 flex-col">
                    {withTitle && s.title ? <span className="text-[14.5px] font-medium text-fg">{s.title}</span> : null}
                    <span className={cn("text-[13px]", withTitle && s.title ? "text-fg-muted" : "font-medium text-fg")}>{sessionLine(s)}</span>
                  </span>
                </label>
              );
            })}
            {sessions.length === 1 ? <p className="text-[12px] text-fg-muted">Hanya satu sesi yang sedang dibuka — sudah terpilih.</p> : null}
            {staleSession ? <p className="text-[12.5px] text-fg">Sesi yang Anda pilih sebelumnya tidak lagi dibuka. Pilih sesi lain.</p> : null}
            <FieldError id="err-session">{errors.session}</FieldError>
          </fieldset>
        ) : null}

        {/* Tanda tangan */}
        {selection ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-end justify-between gap-2">
              <span className="text-[13px] font-medium text-fg" id="sig-label">
                {isKit ? "Tanda tangan penerimaan" : formType === "CHECKIN" ? "Tanda tangan check-in" : "Tanda tangan"} <span aria-hidden="true" className="text-danger">*</span>
              </span>
              <ClearSignatureButton onClick={() => sigRef.current?.clear()} disabled={pending || sigEmpty} />
            </div>
            <SignatureField
              ref={sigRef}
              invalid={!!errors.signature}
              describedBy={errors.signature ? "err-signature sig-help" : "sig-help"}
              onChange={(empty) => {
                setSigEmpty(empty);
                // Goresan baru/hapus = payload baru → upaya lama (dan kuncinya) tidak dipakai lagi.
                attempt.current = null;
                if (phase.t === "uncertain") setPhase({ t: "form" });
                if (!empty && errors.signature) setErrors(({ signature: _s, ...rest }) => rest);
              }}
              onResizeNotice={setNotice}
            />
            <p id="sig-help" className="text-[12px] leading-snug text-fg-muted">
              Gambar tanda tangan Anda sendiri. Tanda tangan sederhana berbasis goresan, bukan Tanda Tangan Elektronik tersertifikasi.
            </p>
            <p className="text-[12.5px] leading-snug text-fg-muted" data-testid="signature-help">
              Apabila Anda mengalami kesulitan dalam mengisi tanda tangan, silakan menghubungi panitia atau penyelenggara kegiatan.
            </p>
            <FieldError id="err-signature">{errors.signature}</FieldError>
          </div>
        ) : null}

        {selection?.kind === "entry" ? (
          <label className="flex items-start gap-2.5 text-[13.5px] text-fg">
            <input type="checkbox" checked={remember} onChange={(e) => toggleRemember(e.target.checked)} className="mt-0.5 size-4 accent-[#C5A66D]" data-testid="remember-name" />
            <span>
              Ingat nama saya di perangkat ini
              <span className="block text-[12px] text-fg-muted">Hanya pilihan nama yang disimpan (bukan NIP atau tanda tangan). Hapus centang untuk melupakan.</span>
            </span>
          </label>
        ) : null}

        <Button type="submit" size="lg" className="mt-1 h-12 w-full text-[15px]" loading={pending} loadingLabel={isAux ? "Mengirim…" : "Mengirim daftar hadir…"} disabled={pending || !selection} data-testid="public-submit">
          {phase.t === "uncertain" ? "Kirim Ulang" : isKit ? "Kirim Penerimaan Seminar Kit" : formType === "CHECKIN" ? "Kirim Check-in" : "Kirim Daftar Hadir"}
        </Button>
      </form>

      <NamePicker open={pickerOpen} onOpenChange={setPickerOpen} token={token} allowOther={state.form.allowOther && !isAux && formType === "UMUM"} personLabel={personLabel} onPick={choose} />
    </Shell>
  );
}

function OtherInput({ id, label, required, value, error, onChange, hint, ...rest }: { id: string; label: string; required?: boolean; value: string; error?: string | undefined; onChange: (v: string) => void; hint?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "id">) {
  const describedBy = [error ? `${id}-err` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        {label} {required ? <span aria-hidden="true" className="text-danger">*</span> : null}
      </Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-required={required || undefined} aria-describedby={describedBy} {...rest} />
      {hint ? <p id={`${id}-hint`} className="text-[12px] text-fg-muted">{hint}</p> : null}
      <FieldError id={`${id}-err`}>{error}</FieldError>
    </div>
  );
}

function NamePicker({ open, onOpenChange, token, allowOther, personLabel, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; token: string; allowOther: boolean; personLabel: string; onPick: (i: NameItem | "other") => void }) {
  const [q, setQ] = React.useState("");
  const [items, setItems] = React.useState<NameItem[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const seq = React.useRef(0);

  const load = React.useCallback(
    async (query: string, after: string | null) => {
      const n = ++seq.current;
      setLoading(true);
      const r = await call<{ items: NameItem[]; nextCursor: string | null }>({ action: "names", token, q: query || null, cursor: after });
      if (n !== seq.current) return;
      setLoading(false);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      setError(null);
      setItems((cur) => (after ? [...cur, ...r.data.items] : r.data.items));
      setCursor(r.data.nextCursor);
    },
    [token],
  );

  React.useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => void load(q.trim(), null), q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [open, q, load]);

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Pilih ${personLabel.toLowerCase()}`} description="Pilih hanya nama Anda sendiri. Identitas akan ditampilkan untuk Anda periksa." testId="name-picker">
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ketik nama…" aria-label="Cari nama" className="pl-9" autoComplete="off" maxLength={60} data-testid="name-search" />
        </div>
        {error ? <p className="text-[13px] text-danger">{error}</p> : null}
        <ul className="flex flex-col gap-1" aria-label="Daftar nama" aria-busy={loading}>
          {items.map((it) => (
            <li key={it.id}>
              <button
                type="button"
                onClick={() => onPick(it)}
                className="flex w-full items-start gap-2.5 rounded-[10px] px-3 py-2.5 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus"
                data-testid="name-option"
              >
                <UserRound className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-[14.5px] text-fg">{it.name}</span>
                  {it.hint ? <span className="text-[12px] text-fg-muted">{it.hint}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {!loading && items.length === 0 && !error ? (
          <p className="text-[13px] text-fg-muted" data-testid="name-empty">
            {q ? "Nama tidak ditemukan." : "Belum ada nama yang dapat dipilih."} Nama belum tersedia? Hubungi penyelenggara.
          </p>
        ) : null}
        {loading ? (
          <p className="flex items-center gap-2 text-[13px] text-fg-muted">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Memuat…
          </p>
        ) : null}
        {cursor && !loading ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => void load(q.trim(), cursor)}>
            Muat lebih banyak
          </Button>
        ) : null}
        {allowOther ? (
          <button
            type="button"
            onClick={() => onPick("other")}
            className="mt-1 rounded-[10px] border border-dashed border-line-input px-3 py-2.5 text-left text-[14px] text-fg hover:border-accent focus-visible:outline-2 focus-visible:outline-focus"
            data-testid="name-other"
          >
            Lainnya — nama saya tidak ada di daftar
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

function Shell({ state, children }: { state: PublicStateView; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1.5 border-b border-glass-line pb-4">
        <p className="inline-flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.16em] text-accent-fg" data-testid="public-form-title">
          {state.form.type === "SEMINAR_KIT" ? <PackageCheck className="size-4" aria-hidden="true" /> : state.form.type === "CHECKIN" ? <BedDouble className="size-4" aria-hidden="true" /> : null}
          {state.form.title}
        </p>
        <h1 className="text-[20px] font-semibold leading-snug tracking-[-0.015em] text-fg">{state.form.activityName}</h1>
        {state.form.organizerName ? <p className="text-[13.5px] text-fg-muted">{state.form.organizerName}</p> : null}
        {state.form.type === "CHECKIN" && state.form.location ? (
          <p className="flex items-start gap-1.5 text-[13.5px] text-fg" data-testid="public-location">
            <MapPin className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="min-w-0 break-words">Lokasi: {state.form.location}</span>
          </p>
        ) : null}
        <p className="mt-1 inline-flex items-center gap-2 text-[13px] font-medium" data-testid="public-open-badge">
          <span aria-hidden="true" className={cn("size-2 rounded-full", state.status === "TERBUKA" ? "bg-success" : "bg-fg-muted")} />
          <span className={state.status === "TERBUKA" ? "text-[#166534] dark:text-success" : "text-fg-muted"}>{state.status === "TERBUKA" ? "Absensi sedang dibuka" : "Absensi tidak sedang dibuka"}</span>
        </p>
      </header>
      {children}
    </div>
  );
}
