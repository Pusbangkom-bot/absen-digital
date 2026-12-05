"use client";

import { BedDouble, CalendarClock, Check, CircleAlert, Clock, Loader2, MapPin, PackageCheck, UserRound } from "lucide-react";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/ui/cn";
import { ClearSignatureButton, SignatureField, type SignatureHandle } from "../../h/_components/signature-field";

type Session = { id: string; dateLabel: string; endDateLabel: string | null; start: string; end: string; title?: string | null };
type State = {
  status: "AKTIF" | "TERPAKAI" | "DICABUT" | "KEDALUWARSA";
  activityName: string;
  trial: boolean;
  formType: string;
  formTitle: string;
  session: Session;
  person: { name: string; unit: string };
  location: string | null;
  validUntilLabel: string;
  kit: { versionId: string; items: Array<{ id: string; label: string }> } | null;
};
type Receipt = { name: string; recordedAtLabel: string; kit?: { checked: number; total: number } };

function uuidV4(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const STATUS_TEXT: Record<Exclude<State["status"], "AKTIF">, string> = {
  TERPAKAI: "Tautan ini sudah dipakai. Kehadiran Anda telah tercatat.",
  DICABUT: "Tautan ini sudah dicabut oleh panitia. Hubungi panitia bila masih diperlukan.",
  KEDALUWARSA: "Masa berlaku tautan ini sudah berakhir. Hubungi panitia bila masih diperlukan.",
};

/**
 * Pengisian ulang individual: identitas & sesi TETAP (dari grant), tanda tangan BARU wajib; Seminar Kit menampilkan
 * konfigurasi terbaru dan minimal satu centang. Tidak ada pilihan nama/sesi lain.
 */
export function CorrectionForm({ token, initial }: { token: string; initial: State }) {
  const sigRef = React.useRef<SignatureHandle | null>(null);
  const [empty, setEmpty] = React.useState(true);
  const [checked, setChecked] = React.useState<string[]>([]);
  const [phase, setPhase] = React.useState<"form" | "pending" | "done">("form");
  const [error, setError] = React.useState<string | null>(null);
  const [receipt, setReceipt] = React.useState<Receipt | null>(null);
  const attempt = React.useRef<{ fp: string; key: string } | null>(null);
  const isKit = initial.formType === "SEMINAR_KIT";
  const ids = React.useId();

  async function submit() {
    setError(null);
    if (isKit && checked.length === 0) return setError("Centang minimal satu barang yang benar-benar Anda terima.");
    const png = sigRef.current?.toPng() ?? null;
    if (!png) return setError("Silakan tanda tangani terlebih dahulu.");
    const kit = isKit && initial.kit ? { versionId: initial.kit.versionId, items: initial.kit.items.filter((i) => checked.includes(i.id)).map((i) => i.id) } : null;
    const fp = JSON.stringify([png, kit]);
    if (!attempt.current || attempt.current.fp !== fp) attempt.current = { fp, key: uuidV4() };
    setPhase("pending");
    try {
      const res = await fetch("/api/public/correction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submit", token, idempotencyKey: attempt.current.key, signature: png, ...(kit ? { kit } : {}) }),
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      const json = (await res.json().catch(() => null)) as { receipt?: Receipt; error?: { message?: string } } | null;
      if (res.ok && json?.receipt) {
        setReceipt(json.receipt);
        setPhase("done");
        return;
      }
      setPhase("form");
      setError(json?.error?.message ?? "Terjadi kesalahan. Silakan coba lagi.");
    } catch {
      setPhase("form");
      setError("Status pengiriman belum dapat dipastikan. Coba kirim ulang — kehadiran tidak akan tercatat ganda.");
    }
  }

  if (initial.status !== "AKTIF" && phase !== "done") {
    return (
      <section className="flex flex-col items-center gap-3 py-8 text-center" data-testid="correction-inactive">
        <span className="flex size-12 items-center justify-center rounded-full border border-glass-line bg-surface-muted text-fg-muted">
          <Clock className="size-6" aria-hidden="true" />
        </span>
        <h1 className="text-[18px] font-semibold text-fg">Pengisian ulang tidak tersedia</h1>
        <p className="max-w-xs text-[13.5px] text-fg-muted">{STATUS_TEXT[initial.status]}</p>
      </section>
    );
  }

  if (phase === "done" && receipt) {
    return (
      <section className="flex flex-col items-center gap-3 py-8 text-center" role="status" data-testid="correction-success">
        <span className="flex size-12 items-center justify-center rounded-full border border-success/40 bg-success/10 text-success">
          <Check className="size-6" aria-hidden="true" />
        </span>
        <h1 className="text-[18px] font-semibold text-fg">Terima kasih, {receipt.name}</h1>
        <p className="text-[13.5px] text-fg-muted">Tercatat {receipt.recordedAtLabel}.{receipt.kit ? ` ${receipt.kit.checked} dari ${receipt.kit.total} barang diterima.` : ""}</p>
      </section>
    );
  }

  const Icon = isKit ? PackageCheck : initial.formType === "CHECKIN" ? BedDouble : CalendarClock;
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      noValidate
      data-testid="correction-form"
    >
      <header className="flex flex-col gap-1.5">
        <p className="text-[11.5px] font-semibold uppercase tracking-[0.14em] text-accent-fg">Pengisian ulang · {initial.formTitle}</p>
        <h1 className="text-[18px] font-semibold leading-snug text-fg [overflow-wrap:anywhere]">{initial.activityName}</h1>
      </header>
      <dl className="grid gap-2.5 rounded-[14px] border border-glass-line bg-surface/60 p-4 text-[13.5px]">
        <div className="flex items-start gap-2.5">
          <UserRound className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <div>
            <dt className="sr-only">Nama</dt>
            <dd className="font-semibold text-fg">{initial.person.name}</dd>
            <dd className="text-[12.5px] text-fg-muted">{initial.person.unit}</dd>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <Icon className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <div>
            <dt className="sr-only">Sesi</dt>
            <dd className="text-fg">{initial.session.title ? `${initial.session.title} · ` : ""}{initial.session.dateLabel}</dd>
            <dd className="text-[12.5px] text-fg-muted">
              {initial.session.endDateLabel ? `sampai ${initial.session.endDateLabel} · ` : ""}
              {initial.session.start.replace(":", ".")}–{initial.session.end.replace(":", ".")} WIB
            </dd>
          </div>
        </div>
        {initial.location ? (
          <div className="flex items-start gap-2.5">
            <MapPin className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <div>
              <dt className="sr-only">Lokasi</dt>
              <dd className="text-fg">{initial.location}</dd>
            </div>
          </div>
        ) : null}
      </dl>
      <p className="text-[12.5px] text-fg-muted">Tautan ini hanya untuk nama di atas dan berlaku sampai {initial.validUntilLabel}. Bila bukan nama Anda, jangan mengisi dan hubungi panitia.</p>

      {isKit && initial.kit ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[13.5px] font-semibold text-fg">Barang yang Anda terima</legend>
          {initial.kit.items.map((it) => {
            const on = checked.includes(it.id);
            return (
              <label key={it.id} className={cn("flex cursor-pointer items-start gap-3 rounded-[12px] border px-3.5 py-3 text-[13.5px]", on ? "border-accent/60 bg-accent-soft/60" : "border-glass-line bg-surface/60")}>
                <input type="checkbox" checked={on} onChange={(e) => setChecked((x) => (e.target.checked ? [...x, it.id] : x.filter((y) => y !== it.id)))} className="mt-0.5 size-[18px] shrink-0 accent-[#C5A66D]" />
                <span className="text-fg [overflow-wrap:anywhere]">{it.label}</span>
              </label>
            );
          })}
        </fieldset>
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <span id={`${ids}-sig`} className="text-[13.5px] font-semibold text-fg">
            Tanda tangan baru *
          </span>
          <ClearSignatureButton onClick={() => sigRef.current?.clear()} disabled={empty || phase === "pending"} />
        </div>
        <SignatureField ref={sigRef} describedBy={`${ids}-sig`} onChange={setEmpty} />
      </div>

      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-[12px] border border-danger/30 bg-danger-soft px-3 py-2.5 text-[13px] text-danger" data-testid="correction-error">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {error}
        </p>
      ) : null}
      <Button type="submit" size="lg" loading={phase === "pending"} loadingLabel="Mengirim…" data-testid="correction-submit">
        {phase === "pending" ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />} Kirim
      </Button>
    </form>
  );
}
