/**
 * Layanan PUBLIK pengisian daftar hadir (M4 §5–6). Tanpa sesi admin; akses dibatasi token form + roster form
 * + sesi yang sedang TERBUKA. Respons memakai allowlist field: daftar nama hanya {id opaque, nama, petunjuk unit};
 * NIP lengkap hanya dikirim untuk SATU entri yang dipilih (DEC-098, risiko residual RSK-35 diterima PO).
 */
import { currentKit, dbNow } from "@/modules/activities";
import { nameSortKey } from "@/shared/domain/administrative-sort";
import { db, Prisma } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { hariTanggalIndonesia, jamWib } from "@/shared/time";
import { decodeCursor, encodeCursor, NAME_PAGE_SIZE, SEARCH_MAX } from "../domain/identity";
import { headerTitle, loadFormByToken, publicSession, sessionsWithGate, type Client, type FormContext, type PublicSession } from "./context";

export type PublicStatus = "TERBUKA" | "BELUM_DIBUKA" | "DITUTUP" | "FINAL" | "TIDAK_ADA_SESI";

export type PublicState = {
  form: {
    ref: string;
    type: FormContext["formType"];
    kind: FormContext["kind"];
    /** M7: kegiatan uji coba. */
    trial?: boolean;
    title: string;
    activityName: string;
    organizerName: string | null;
    allowOther: boolean;
    /** M6.1: lokasi Check-in (konteks, bukan isian peserta) — hanya pada form CHECKIN. */
    location?: string | null;
  };
  status: PublicStatus;
  /** M6.1: daftar barang Seminar Kit versi berlaku (hanya saat TERBUKA). */
  kit?: { versionId: string; items: Array<{ id: string; label: string }> } | null;
  sessions: PublicSession[];
  nextOpen: { dateLabel: string; time: string } | null;
  serverTime: string;
};

export async function requireForm(client: Client, token: unknown): Promise<FormContext> {
  const ctx = await loadFormByToken(client, token);
  if (!ctx) throw new AppError("FORM_NOT_FOUND");
  return ctx;
}

/** Sesi TERBUKA yang relevan. Pengajar: hanya sesi yang memiliki penugasan aktif (opsional: milik entri tertentu). */
async function openSessions(client: Client, ctx: FormContext, now: Date, teacherEntryId?: string) {
  const all = await sessionsWithGate(client, ctx, now);
  let open = all.filter((x) => x.gate.state === "TERBUKA");
  if (ctx.formType === "PENGAJAR" && open.length) {
    const assigned = await client.sessionTeacher.findMany({
      where: { activityId: ctx.activityId, status: "ACTIVE", sessionId: { in: open.map((x) => x.s.id) }, ...(teacherEntryId ? { rosterEntryId: teacherEntryId } : {}), rosterEntry: { status: "ACTIVE" } },
      select: { sessionId: true },
    });
    const ids = new Set(assigned.map((a) => a.sessionId));
    open = open.filter((x) => ids.has(x.s.id));
  }
  return { all, open };
}

export async function publicState(token: unknown): Promise<PublicState> {
  const ctx = await requireForm(db(), token);
  const now = await dbNow();
  const base = {
    form: { ref: ctx.formId, type: ctx.formType, kind: ctx.kind, title: headerTitle(ctx), activityName: ctx.activityName, organizerName: ctx.organizerName, allowOther: ctx.allowOther, trial: ctx.trial, ...(ctx.formType === "CHECKIN" ? { location: ctx.location } : {}) },
    serverTime: now.toISOString(),
    ...(ctx.formType === "SEMINAR_KIT" ? { kit: null } : {}),
  };
  if (ctx.activityStatus === "FINAL") return { ...base, status: "FINAL", sessions: [], nextOpen: null };
  const { all, open } = await openSessions(db(), ctx, now);
  const withTitle = ctx.kind === "PELATIHAN" && !ctx.aux;
  if (open.length) {
    const kit = ctx.formType === "SEMINAR_KIT" ? await currentKit(db(), ctx.formId) : null;
    return { ...base, status: "TERBUKA", sessions: open.map((x) => publicSession(x.s, withTitle)), nextOpen: null, ...(ctx.formType === "SEMINAR_KIT" ? { kit: kit ? { versionId: kit.versionId, items: kit.items.map((i) => ({ id: i.id, label: i.label })) } : null } : {}) };
  }
  if (ctx.formType === "PENGAJAR" && all.some((x) => x.gate.state === "TERBUKA")) return { ...base, status: "TIDAK_ADA_SESI", sessions: [], nextOpen: null };
  const upcoming = all.filter((x) => x.gate.state === "BELUM_DIBUKA").sort((a, b) => a.gate.openAt.getTime() - b.gate.openAt.getTime())[0];
  if (upcoming) {
    const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(upcoming.gate.openAt);
    return { ...base, status: "BELUM_DIBUKA", sessions: [], nextOpen: { dateLabel: hariTanggalIndonesia(d), time: jamWib(upcoming.gate.openAt) } };
  }
  return { ...base, status: "DITUTUP", sessions: [], nextOpen: null };
}

export type PublicName = { id: string; name: string; hint: string | null };

/**
 * Daftar nama (keyset, 20 per halaman, urut nama A–Z). Hanya bila ada sesi TERBUKA untuk form ini;
 * pengajar hanya yang memiliki penugasan pada sesi terbuka. Tidak ada NIP. Petunjuk (unit/jabatan)
 * hanya untuk membedakan nama identik.
 */
export async function publicNames(token: unknown, q: string | null | undefined, cursor: string | null | undefined): Promise<{ items: PublicName[]; nextCursor: string | null }> {
  const ctx = await requireForm(db(), token);
  if (ctx.activityStatus !== "DIPUBLIKASIKAN") return { items: [], nextCursor: null };
  const now = await dbNow();
  const { open } = await openSessions(db(), ctx, now);
  if (!open.length) return { items: [], nextCursor: null };
  const query = String(q ?? "").slice(0, SEARCH_MAX).trim();
  const key = query ? nameSortKey(query) : "";
  const cur = decodeCursor(cursor);
  // M6.1: form pendukung memakai roster PESERTA bersama (tanpa Lainnya).
  const parts: Prisma.Sql[] = [Prisma.sql`r."form_id" = ${ctx.rosterFormId}::uuid`, Prisma.sql`r."status" = 'ACTIVE'`];
  if (ctx.aux) parts.push(Prisma.sql`r."origin" <> 'LAINNYA'`);
  if (key) parts.push(Prisma.sql`strpos(r."name_sort_key", ${key}) > 0`);
  if (cur) parts.push(Prisma.sql`(r."name_sort_key" COLLATE "C", r."id") > (${cur.k} COLLATE "C", ${cur.id}::uuid)`);
  if (ctx.formType === "PENGAJAR") {
    const ids = open.map((x) => x.s.id);
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM "session_teacher" st WHERE st."roster_entry_id" = r."id" AND st."status" = 'ACTIVE' AND st."session_id" = ANY(${ids}::uuid[]))`);
  }
  const rows = await db().$queryRaw<Array<{ id: string; snap_name: string; name_sort_key: string; snap_unit_name: string; snap_position_title: string }>>`
    SELECT r."id", r."snap_name", r."name_sort_key", r."snap_unit_name", r."snap_position_title"
    FROM "roster_entry" r WHERE ${Prisma.join(parts, " AND ")}
    ORDER BY r."name_sort_key" COLLATE "C", r."id" LIMIT ${NAME_PAGE_SIZE + 1}`;
  const page = rows.slice(0, NAME_PAGE_SIZE);
  // Nama identik dalam form → petunjuk unit (atau jabatan · unit bila unit juga sama).
  const keys = [...new Set(page.map((r) => r.name_sort_key))];
  const twins = keys.length
    ? await db().$queryRaw<Array<{ name_sort_key: string; snap_unit_name: string }>>`
        SELECT "name_sort_key", "snap_unit_name" FROM "roster_entry"
        WHERE "form_id" = ${ctx.rosterFormId}::uuid AND "status" = 'ACTIVE' AND "name_sort_key" = ANY(${keys}::text[])`
    : [];
  const byKey = new Map<string, string[]>();
  for (const t of twins) byKey.set(t.name_sort_key, [...(byKey.get(t.name_sort_key) ?? []), t.snap_unit_name]);
  const items = page.map((r) => {
    const units = byKey.get(r.name_sort_key) ?? [];
    if (units.length < 2) return { id: r.id, name: r.snap_name, hint: null };
    const sameUnit = units.filter((u) => u === r.snap_unit_name).length > 1;
    return { id: r.id, name: r.snap_name, hint: sameUnit ? `${r.snap_position_title} · ${r.snap_unit_name}` : r.snap_unit_name };
  });
  const last = page[page.length - 1];
  return { items, nextCursor: rows.length > NAME_PAGE_SIZE && last ? encodeCursor({ k: last.name_sort_key, id: last.id }) : null };
}

export type PublicIdentity = {
  entry: { id: string; name: string; nip: string | null; positionTitle: string; unitName: string; unitLabel: "Unit Kerja" | "Instansi" };
  sessions: PublicSession[];
};

/** Identitas SATU entri terpilih (read-only) + sesi terbuka yang dapat diisi entri tersebut. */
export async function publicIdentity(token: unknown, entryId: string): Promise<PublicIdentity> {
  const ctx = await requireForm(db(), token);
  if (ctx.activityStatus !== "DIPUBLIKASIKAN") throw new AppError("ACTIVITY_NOT_ACCEPTING");
  const e = await db().rosterEntry.findFirst({
    where: { id: entryId, formId: ctx.rosterFormId, status: "ACTIVE", ...(ctx.aux ? { origin: { not: "LAINNYA" as const } } : {}) },
    select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true, personKind: true },
  });
  if (!e) throw new AppError("PARTICIPANT_MISMATCH");
  const now = await dbNow();
  const { open } = await openSessions(db(), ctx, now, ctx.formType === "PENGAJAR" ? e.id : undefined);
  if (!open.length) throw new AppError(ctx.formType === "PENGAJAR" ? "NOT_ASSIGNED" : "SESSION_NOT_OPEN", ctx.formType === "PENGAJAR" ? {} : { message: "Absensi sedang ditutup. Hubungi penyelenggara bila diperlukan." });
  return {
    entry: { id: e.id, name: e.snapName, nip: e.snapNip, positionTitle: e.snapPositionTitle, unitName: e.snapUnitName, unitLabel: e.personKind === "INTERNAL" ? "Unit Kerja" : "Instansi" },
    sessions: open.map((x) => publicSession(x.s, ctx.kind === "PELATIHAN" && !ctx.aux)),
  };
}
