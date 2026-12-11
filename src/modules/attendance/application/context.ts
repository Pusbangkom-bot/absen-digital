import { auxFormReady, dateOnly, evaluateGate, formTitle, type FormType, type GateResult } from "@/modules/activities";
import { db, type Prisma } from "@/shared/db";
import { hariTanggalIndonesia } from "@/shared/time";
import { tokenShapeOk } from "../domain/identity";

export type Tx = Prisma.TransactionClient;
export type Client = Tx | ReturnType<typeof db>;

export type FormContext = {
  formId: string;
  formType: FormType;
  /** M6.1: form pendukung memakai roster PESERTA bersama; form utama = formId sendiri. */
  rosterFormId: string;
  /** M6.1: true untuk SEMINAR_KIT/CHECKIN. */
  aux: boolean;
  /** M6.1: kesiapan konfigurasi form pendukung (form utama selalu true). */
  ready: boolean;
  location: string | null;
  activityId: string;
  activityStatus: "DRAF" | "DIPUBLIKASIKAN" | "FINAL";
  kind: "PELATIHAN" | "NONPELATIHAN";
  categoryCode: string;
  activityName: string;
  organizerName: string | null;
  allowOther: boolean;
  openBeforeMin: number;
  closeAfterMin: number;
  /** M7: kegiatan uji coba (label UJI COBA di halaman publik). */
  trial: boolean;
  /** M9.5: true bila kegiatan nonpelatihan ini memiliki daftar hadir Narasumber aktif. */
  hasNarasumber: boolean;
};

/**
 * Token → konteks daftar hadir. Bentuk token diperiksa dulu (tanpa query) — anti-enumerasi murah.
 * Kegiatan DRAF diperlakukan sama dengan token tidak dikenal (QR aktif hanya setelah publikasi).
 */
export async function loadFormByToken(client: Client, token: unknown): Promise<FormContext | null> {
  if (!tokenShapeOk(token)) return null;
  const f = await client.attendanceForm.findUnique({
    where: { token },
    select: {
      id: true,
      formType: true,
      openBeforeMin: true,
      closeAfterMin: true,
      enabled: true,
      location: true,
      activity: { select: { id: true, status: true, kind: true, name: true, organizerName: true, allowOther: true, deletedAt: true, documentsClearedAt: true, trialMarkedAt: true, category: { select: { code: true } }, forms: { where: { formType: "NARASUMBER", enabled: true }, select: { id: true } } } },
    },
  });
  // Kegiatan DRAF atau dihapus logis (M5) = tautan tidak tersedia (respons generik, token tidak didaur ulang).
  // M6.1: form pendukung yang dinonaktifkan juga "tidak tersedia".
  // M6.1 Final Recovery: dokumen kegiatan uji coba dibersihkan → jalur publik nonaktif permanen (token tidak didaur ulang).
  if (!f || f.activity.status === "DRAF" || f.activity.deletedAt || f.activity.documentsClearedAt || !f.enabled) return null;
  const aux = f.formType === "SEMINAR_KIT" || f.formType === "CHECKIN";
  let rosterFormId = f.id;
  if (aux) {
    if (f.activity.kind !== "PELATIHAN") return null;
    const peserta = await client.attendanceForm.findFirst({ where: { activityId: f.activity.id, formType: "PESERTA" }, select: { id: true } });
    if (!peserta) return null;
    rosterFormId = peserta.id;
  }
  return {
    formId: f.id,
    formType: f.formType,
    rosterFormId,
    aux,
    ready: aux ? await auxFormReady(client, f.id, f.formType) : true,
    location: f.location,
    activityId: f.activity.id,
    activityStatus: f.activity.status,
    kind: f.activity.kind,
    categoryCode: f.activity.category.code,
    activityName: f.activity.name,
    organizerName: f.activity.organizerName,
    allowOther: f.formType === "UMUM" && f.activity.kind === "NONPELATIHAN" && f.activity.allowOther,
    openBeforeMin: f.openBeforeMin,
    closeAfterMin: f.closeAfterMin,
    trial: !!f.activity.trialMarkedAt,
    hasNarasumber: f.activity.kind === "NONPELATIHAN" && f.activity.forms.length > 0,
  };
}

export type PublicSession = {
  id: string;
  date: string;
  endDate: string;
  dateLabel: string;
  endDateLabel: string | null;
  start: string;
  end: string;
  /** Mata pelatihan (pelatihan); null untuk nonpelatihan. */
  title: string | null;
};

type SessionRow = {
  id: string;
  localDate: Date;
  endLocalDate: Date;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  title: string | null;
  status: "ACTIVE" | "CANCELLED";
  policies: Array<{ formId: string; mode: "IKUTI_JADWAL" | "PAKSA_BUKA" | "PAKSA_TUTUP"; openBeforeMin: number | null; closeAfterMin: number | null }>;
};

export function publicSession(s: Pick<SessionRow, "id" | "localDate" | "endLocalDate" | "startTime" | "endTime" | "title">, withTitle: boolean): PublicSession {
  const date = dateOnly(s.localDate)!;
  const endDate = dateOnly(s.endLocalDate)!;
  return {
    id: s.id,
    date,
    endDate,
    dateLabel: hariTanggalIndonesia(date),
    endDateLabel: endDate !== date ? hariTanggalIndonesia(endDate) : null,
    start: s.startTime,
    end: s.endTime,
    title: withTitle ? s.title : null,
  };
}

export function gateFor(ctx: FormContext, s: SessionRow, now: Date): GateResult {
  const p = s.policies.find((x) => x.formId === ctx.formId);
  return evaluateGate(
    {
      activityStatus: ctx.activityStatus,
      sessionStatus: s.status,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      formOpenBefore: ctx.openBeforeMin,
      formCloseAfter: ctx.closeAfterMin,
      policy: p ? { mode: p.mode, openBeforeMin: p.openBeforeMin, closeAfterMin: p.closeAfterMin } : null,
    },
    now,
  );
}

/** Semua sesi aktif kegiatan + status efektif untuk daftar hadir ini (jam DB). */
export async function sessionsWithGate(client: Client, ctx: FormContext, now: Date) {
  // M6.1: form utama → sesi utama; form pendukung → SATU jendelanya sendiri (dan hanya bila konfigurasi siap).
  if (ctx.aux && !ctx.ready) return [];
  const rows = await client.session.findMany({
    where: { activityId: ctx.activityId, status: "ACTIVE", auxFormId: ctx.aux ? ctx.formId : null },
    select: {
      id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, startsAt: true, endsAt: true, title: true, status: true,
      policies: { where: { formId: ctx.formId }, select: { formId: true, mode: true, openBeforeMin: true, closeAfterMin: true } },
    },
    orderBy: [{ startsAt: "asc" }, { endsAt: "asc" }, { title: "asc" }, { id: "asc" }],
  });
  return rows.map((s) => ({ s, gate: gateFor(ctx, s, now) }));
}

export function headerTitle(ctx: Pick<FormContext, "kind" | "formType"> & { categoryCode?: string; hasNarasumber?: boolean }): string {
  if (ctx.formType === "SEMINAR_KIT") return "PENERIMAAN SEMINAR KIT";
  if (ctx.formType === "CHECKIN") return "CHECK-IN BUNGALOW/WISMA";
  if (ctx.formType === "NARASUMBER") return "DAFTAR HADIR NARASUMBER";
  if (ctx.kind === "PELATIHAN") return ctx.formType === "PENGAJAR" ? "DAFTAR HADIR PENGAJAR" : "DAFTAR HADIR PESERTA";
  if (ctx.formType === "UMUM" && (ctx.hasNarasumber || (ctx.hasNarasumber === undefined && ctx.categoryCode === "FGD"))) return "DAFTAR HADIR PESERTA";
  return "DAFTAR HADIR";
}

export { formTitle };
