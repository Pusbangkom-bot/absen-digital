/**
 * Submit kehadiran atomik (M4 §8–10). Titik linearisasi (docs/milestones/M4/05):
 *   1) `SELECT … FROM activity … FOR SHARE` — semua mutasi admin (tutup/buka, keluarkan roster, ubah
 *      penugasan/sesi) memegang `FOR UPDATE` pada baris yang sama (lockActivity), sehingga submit dan
 *      mutasi admin terserialisasi; submit satu sama lain tidak saling memblok.
 *   2) `clock_timestamp()` dibaca SETELAH kunci diperoleh → status efektif & waktu catat = jam DB saat itu
 *      (bukan awal transaksi, bukan jam perangkat). Tidak ada backdate saat sesi lama dibuka kembali.
 *   3) INSERT tanda tangan + catatan dalam transaksi yang sama; indeks unik parsial (form, sesi, entri) AKTIF
 *      dan unik `idempotency_key` adalah pengaman akhir terhadap balapan. Gagal → rollback seluruhnya.
 */
import { randomUUID } from "node:crypto";
import { assertNoActiveFinalization, auxFormReady, currentKit, snapshotFromManual } from "@/modules/activities";
import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { nameSortKey } from "@/shared/domain/administrative-sort";
import { AppError } from "@/shared/errors";
import { tanggalJamWib } from "@/shared/time";
import { otherDupKey } from "../domain/identity";
import { integrityHash, integrityHashV2, payloadFingerprint, type IntegrityFields, type KitEvidence } from "./integrity";
import { prepareSignature } from "./signature-service";
import { gateFor, publicSession, type FormContext, type PublicSession, type Tx } from "./context";
import { requireForm } from "./public-service";

export type OtherInput = { name: string; nip: string | null; positionTitle: string; institution: string };

export type SubmitInput = {
  token: unknown;
  sessionId: string;
  entryId?: string | null;
  other?: OtherInput | null;
  idempotencyKey: string;
  signature: string;
  /** M6.1 Seminar Kit: versi konfigurasi yang DITAMPILKAN + ID barang yang dicentang (≥ 1). */
  kit?: { versionId: string; items: string[] } | null;
};

export type Receipt = {
  replayed: boolean;
  name: string;
  session: PublicSession;
  recordedAt: string;
  recordedAtLabel: string;
  /** M6.1: ringkasan penerimaan (tanpa TTD) — jumlah barang dicentang / ditampilkan pada versi yang ditandatangani. */
  kit?: { checked: number; total: number };
};

function normOther(o: OtherInput) {
  const t = (v: string | null | undefined) => String(v ?? "").replace(/\s+/g, " ").trim();
  return { name: t(o.name), nip: t(o.nip), positionTitle: t(o.positionTitle), institution: t(o.institution) };
}

function receiptOf(r: { snapName: string; recordedAt: Date; sessionId: string; sessionDate: Date; sessionEndDate: Date; sessionStart: string; sessionEnd: string; sessionTitle: string | null; kitItems?: Array<{ checked: boolean }> }, withTitle: boolean, replayed: boolean): Receipt {
  return {
    ...(r.kitItems && r.kitItems.length ? { kit: { checked: r.kitItems.filter((k) => k.checked).length, total: r.kitItems.length } } : {}),
    replayed,
    name: r.snapName,
    session: publicSession({ id: r.sessionId, localDate: r.sessionDate, endLocalDate: r.sessionEndDate, startTime: r.sessionStart, endTime: r.sessionEnd, title: r.sessionTitle }, withTitle),
    recordedAt: r.recordedAt.toISOString(),
    recordedAtLabel: tanggalJamWib(r.recordedAt),
  };
}

const RECEIPT_SELECT = { formId: true, status: true, payloadSha256: true, snapName: true, recordedAt: true, sessionId: true, sessionDate: true, sessionEndDate: true, sessionStart: true, sessionEnd: true, sessionTitle: true, kitItems: { select: { checked: true } } } as const;

async function replayOrNull(client: Tx | ReturnType<typeof db>, ctx: FormContext, key: string, fingerprint: string): Promise<Receipt | null> {
  const r = await client.attendanceRecord.findUnique({ where: { idempotencyKey: key }, select: RECEIPT_SELECT });
  if (!r) return null;
  if (r.formId !== ctx.formId || r.payloadSha256 !== fingerprint) throw new AppError("IDEMPOTENCY_KEY_REUSED");
  // M6.1: retry atas catatan yang telah DIBATALKAN panitia tidak pernah dilaporkan aktif & tidak menghidupkan ulang.
  if (r.status !== "ACTIVE") throw new AppError("ATTENDANCE_VOIDED");
  return receiptOf(r, ctx.kind === "PELATIHAN" && !ctx.aux, true);
}

function uniqueIndex(err: unknown): string | null {
  const e = err as { code?: string; cause?: { code?: string }; meta?: unknown; message?: string };
  const unique = e?.code === "P2002" || e?.code === "23505" || e?.cause?.code === "23505";
  if (!unique) return null;
  let text = String(e.message ?? "");
  try {
    text += JSON.stringify(e.meta ?? {}) + JSON.stringify(e.cause ?? {});
  } catch {
    /* abaikan */
  }
  for (const idx of ["attendance_record_active_unique", "idempotency_key", "roster_entry_nip_active"]) if (text.includes(idx)) return idx;
  return "unknown";
}

/**
 * Catat kehadiran. Urutan validasi mengikuti docs/04 §6.2 (token → payload → idempotensi → kegiatan → sesi →
 * identitas/penugasan → status efektif → TTD sudah divalidasi sebelum transaksi → insert).
 */
/**
 * `opts.grantId` (M7 §7) — pengisian ulang individual: hanya target grant (orang × form × sesi/penugasan), gate
 * umum TIDAK dibuka; grant dikonsumsi atomik di transaksi yang sama (satu pemakaian, jam DB, belum dicabut/kedaluwarsa).
 */
export async function submitAttendance(input: SubmitInput, meta: { requestId?: string | null } = {}, opts: { grantId?: string } = {}): Promise<Receipt> {
  const ctx = await requireForm(db(), input.token);
  const hasEntry = !!input.entryId;
  const hasOther = !!input.other;
  if (hasEntry === hasOther) throw new AppError("VALIDATION_FAILED", { message: "Silakan pilih nama terlebih dahulu.", fields: { name: "Silakan pilih nama." } });
  if (hasOther && !ctx.allowOther) throw new AppError("OTHER_DISABLED");
  const other = hasOther ? normOther(input.other!) : null;
  if (ctx.formType === "SEMINAR_KIT") {
    const k = input.kit;
    if (!k || typeof k.versionId !== "string" || !Array.isArray(k.items)) throw new AppError("VALIDATION_FAILED", { message: "Centang barang yang Anda terima.", fields: { kit: "Centang barang yang Anda terima." } });
    if (k.items.length === 0) throw new AppError("VALIDATION_FAILED", { message: "Centang minimal satu barang yang benar-benar Anda terima.", fields: { kit: "Centang minimal satu barang." } });
    if (new Set(k.items).size !== k.items.length) throw new AppError("VALIDATION_FAILED", { message: "Daftar barang tidak valid. Muat ulang halaman.", fields: { kit: "Daftar barang tidak valid." } });
  } else if (input.kit) throw new AppError("VALIDATION_FAILED");
  const sig = prepareSignature(input.signature);
  const kitPart = ctx.formType === "SEMINAR_KIT" ? `|kit:${input.kit!.versionId}:${[...input.kit!.items].sort().join(",")}` : "";
  const identity = (hasEntry ? `entry:${input.entryId}` : `other:${JSON.stringify([other!.name, other!.nip, other!.positionTitle, other!.institution])}`) + kitPart;
  const fingerprint = payloadFingerprint(ctx.formId, input.sessionId, identity, sig.inputSha256);

  // Retry identik setelah commit → receipt awal (termasuk bila sesi sudah ditutup setelahnya).
  const early = await replayOrNull(db(), ctx, input.idempotencyKey, fingerprint);
  if (early) return early;

  try {
    return await db().$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ status: string; allow_other: boolean; deleted: boolean }>>`
          SELECT "status"::text AS "status", "allow_other", ("deleted_at" IS NOT NULL OR "documents_cleared_at" IS NOT NULL) AS "deleted" FROM "activity" WHERE "id" = ${ctx.activityId}::uuid FOR SHARE`;
        const a = locked[0];
        // Dihapus logis / dokumen uji coba dibersihkan setelah token dibaca (balapan) → ditolak tanpa catatan/TTD.
        if (!a || a.status === "DRAF" || a.deleted) throw new AppError("FORM_NOT_FOUND");
        // Jam DB SETELAH kunci (titik linearisasi).
        const nowRow = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
        const now = nowRow[0]!.now;
        const replay = await replayOrNull(tx, ctx, input.idempotencyKey, fingerprint);
        if (replay) return replay;
        if (a.status === "FINAL") throw new AppError("ACTIVITY_NOT_ACCEPTING");
        // M7: selama finalisasi tidak ada catatan baru (trigger DB juga menolak).
        await assertNoActiveFinalization(tx, ctx.activityId).catch(() => {
          throw new AppError("ACTIVITY_NOT_ACCEPTING");
        });
        const live: FormContext = { ...ctx, activityStatus: "DIPUBLIKASIKAN", allowOther: ctx.formType === "UMUM" && ctx.kind === "NONPELATIHAN" && a.allow_other };
        if (hasOther && !live.allowOther) throw new AppError("OTHER_DISABLED");

        // M6.1: form pendukung hanya pada jendelanya & hanya bila konfigurasi siap (diperiksa di bawah kunci).
        if (ctx.aux && !(await auxFormReady(tx, ctx.formId, ctx.formType))) throw new AppError("SESSION_NOT_OPEN", { message: "Formulir belum dibuka. Hubungi panitia bila diperlukan." });
        const s = await tx.session.findFirst({
          where: { id: input.sessionId, activityId: ctx.activityId, auxFormId: ctx.aux ? ctx.formId : null },
          select: {
            id: true, localDate: true, endLocalDate: true, startTime: true, endTime: true, startsAt: true, endsAt: true, title: true, status: true,
            policies: { where: { formId: ctx.formId }, select: { formId: true, mode: true, openBeforeMin: true, closeAfterMin: true } },
          },
        });
        if (!s || s.status !== "ACTIVE") throw new AppError("SESSION_MISMATCH");

        // Identitas.
        let entry: { id: string; snapName: string; snapNip: string | null; snapPositionTitle: string; snapUnitName: string };
        let assignmentId: string | null = null;
        let createdOther = false;
        if (hasEntry) {
          const e = await tx.rosterEntry.findFirst({
            where: { id: input.entryId!, formId: ctx.rosterFormId, activityId: ctx.activityId, status: "ACTIVE", ...(ctx.aux ? { origin: { not: "LAINNYA" as const } } : {}) },
            select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true },
          });
          if (!e) throw new AppError("PARTICIPANT_MISMATCH");
          if (ctx.formType === "PENGAJAR") {
            const asg = await tx.sessionTeacher.findFirst({ where: { sessionId: s.id, rosterEntryId: e.id, status: "ACTIVE" }, select: { id: true } });
            if (!asg) throw new AppError("NOT_ASSIGNED");
            assignmentId = asg.id;
          }
          entry = e;
        } else {
          entry = { id: "", snapName: "", snapNip: null, snapPositionTitle: "", snapUnitName: "" };
        }

        const gate = gateFor(live, s, now);
        if (opts.grantId) {
          // Grant hanya untuk sasaran persis; validasi akhir (belum dipakai/dicabut/kedaluwarsa) saat konsumsi di bawah.
          const g = await tx.correctionGrant.findUnique({ where: { id: opts.grantId }, select: { formId: true, sessionId: true, rosterEntryId: true } });
          if (!g || g.formId !== ctx.formId || g.sessionId !== s.id || g.rosterEntryId !== entry.id) throw new AppError("GRANT_UNAVAILABLE");
        } else if (gate.state !== "TERBUKA") throw new AppError("SESSION_NOT_OPEN", { message: gate.state === "BELUM_DIBUKA" ? "Absensi belum dibuka. Silakan kembali sesuai jadwal." : "Absensi telah ditutup. Kehadiran belum tercatat." });

        if (!hasEntry) {
          // Lainnya (DEC-114, M4 §10): validasi = aturan identitas M2; data hanya pada kegiatan.
          let snap;
          try {
            snap = await snapshotFromManual(tx, { kind: "EXTERNAL", name: other!.name, nip: other!.nip, positionTitle: other!.positionTitle, institution: other!.institution, rank: null });
          } catch (err) {
            if (err instanceof AppError && err.fields) {
              const f = err.fields;
              throw new AppError("VALIDATION_FAILED", { message: "Periksa kembali isian yang ditandai.", fields: { ...(f.name ? { otherName: f.name } : {}), ...(f.nip ? { otherNip: f.nip } : {}), ...(f.positionTitle ? { otherPosition: f.positionTitle } : {}), ...(f.institution ? { otherInstitution: f.institution } : {}) } });
            }
            throw err;
          }
          let masterMatch = false;
          let possibleDup = false;
          if (snap.snapNip) {
            const same = await tx.rosterEntry.findFirst({ where: { formId: ctx.formId, status: "ACTIVE", snapNip: snap.snapNip }, select: { id: true } });
            if (same) {
              const signed = await tx.attendanceRecord.findFirst({ where: { formId: ctx.formId, sessionId: s.id, rosterEntryId: same.id, status: "ACTIVE" }, select: { id: true } });
              throw new AppError(signed ? "ALREADY_SIGNED" : "USE_EXISTING_IDENTITY");
            }
            masterMatch = !!(await tx.person.findFirst({ where: { nip: snap.snapNip }, select: { id: true } }));
          } else {
            const key = otherDupKey(snap.snapName, snap.snapUnitName);
            const twins = await tx.rosterEntry.findMany({ where: { formId: ctx.formId, status: "ACTIVE", nameSortKey: nameSortKey(snap.snapName) }, select: { snapName: true, snapUnitName: true } });
            possibleDup = twins.some((t) => otherDupKey(t.snapName, t.snapUnitName) === key);
          }
          const created = await tx.rosterEntry.create({
            data: {
              activityId: ctx.activityId, formId: ctx.formId, formType: "UMUM", origin: "LAINNYA", personKind: "EXTERNAL", workUnitId: null,
              snapName: snap.snapName, snapNip: snap.snapNip, snapPositionTitle: snap.snapPositionTitle, snapUnitName: snap.snapUnitName,
              snapPositionLevel: snap.snapPositionLevel, snapLevelSource: snap.snapLevelSource, snapRankScheme: null, snapRankGrade: null, snapBirthDate: snap.snapBirthDate,
              sortKey: snap.sortKey, nameSortKey: snap.nameSortKey, sortKeyVersion: snap.sortKeyVersion, addedAfterPublish: true,
              otherMasterMatch: masterMatch, otherPossibleDup: possibleDup,
            },
            select: { id: true, snapName: true, snapNip: true, snapPositionTitle: true, snapUnitName: true },
          });
          entry = created;
          createdOther = true;
        }

        // M6.1 Seminar Kit: versi yang ditampilkan harus = versi berlaku saat commit (konfigurasi admin memegang FOR UPDATE).
        let kit: KitEvidence | null = null;
        if (ctx.formType === "SEMINAR_KIT") {
          const cur = await currentKit(tx, ctx.formId);
          if (!cur || cur.versionId !== input.kit!.versionId) throw new AppError("KIT_VERSION_STALE");
          const valid = new Set(cur.items.map((i) => i.id));
          if (input.kit!.items.some((id) => !valid.has(id))) throw new AppError("KIT_VERSION_STALE");
          const checked = new Set(input.kit!.items);
          kit = { versionId: cur.versionId, items: cur.items.map((i) => ({ itemId: i.id, label: i.label, position: i.position, checked: checked.has(i.id) })) };
        }

        const recordId = randomUUID();
        const sessionDate = s.localDate.toISOString().slice(0, 10);
        const sessionEndDate = s.endLocalDate.toISOString().slice(0, 10);
        const signature = await tx.attendanceSignature.create({
          data: { png: new Uint8Array(sig.png), width: sig.width, height: sig.height, byteSize: sig.png.length, sha256: sig.sha256, inkPixels: sig.ink },
          select: { id: true },
        });
        const fields: IntegrityFields = {
          id: recordId, activityId: ctx.activityId, formId: ctx.formId, formType: ctx.formType, sessionId: s.id, rosterEntryId: entry.id, assignmentId,
          recordedAt: now, snapName: entry.snapName, snapNip: entry.snapNip, snapPositionTitle: entry.snapPositionTitle, snapUnitName: entry.snapUnitName,
          sessionDate, sessionEndDate, sessionStart: s.startTime, sessionEnd: s.endTime, sessionTitle: s.title, viaOther: createdOther, signatureSha256: sig.sha256,
        };
        const rec = await tx.attendanceRecord.create({
          data: {
            id: recordId, activityId: ctx.activityId, formId: ctx.formId, formType: ctx.formType, sessionId: s.id, rosterEntryId: entry.id, assignmentId,
            signatureId: signature.id, recordedAt: now, idempotencyKey: input.idempotencyKey, payloadSha256: fingerprint, viaOther: createdOther,
            gateManual: gate.manual, reopenedPast: gate.reopenedPast,
            snapName: entry.snapName, snapNip: entry.snapNip, snapPositionTitle: entry.snapPositionTitle, snapUnitName: entry.snapUnitName,
            sessionDate: s.localDate, sessionEndDate: s.endLocalDate, sessionStart: s.startTime, sessionEnd: s.endTime, sessionTitle: s.title,
            integritySha256: kit ? integrityHashV2(fields, kit) : integrityHash(fields),
            integrityVersion: kit ? 2 : 1,
            kitVersionId: kit?.versionId ?? null,
            correctionGrantId: opts.grantId ?? null,
          },
          select: { id: true },
        });
        if (opts.grantId) {
          const used = await tx.$executeRaw`
            UPDATE "correction_grant" SET "used_at" = ${now}, "used_record_id" = ${rec.id}::uuid
            WHERE "id" = ${opts.grantId}::uuid AND "used_at" IS NULL AND "revoked_at" IS NULL AND "valid_until" > ${now}`;
          if (used !== 1) throw new AppError("GRANT_UNAVAILABLE");
        }
        if (kit) {
          await tx.attendanceKitItem.createMany({ data: kit.items.map((i) => ({ recordId: rec.id, versionId: kit!.versionId, itemId: i.itemId, position: i.position, label: i.label, checked: i.checked })) });
        }
        const saved = await tx.attendanceRecord.findUniqueOrThrow({ where: { id: rec.id }, select: RECEIPT_SELECT });
        await recordAudit(
          {
            actorKind: "PUBLIC",
            action: opts.grantId ? "attendance.submit.correction" : createdOther ? "attendance.submit.lainnya" : "attendance.submit",
            entityType: "attendance_record",
            entityId: recordId,
            activityId: ctx.activityId,
            changes: { formType: ctx.formType, sessionId: s.id, gateManual: gate.manual, reopenedPast: gate.reopenedPast, ...(kit ? { kitVersionId: kit.versionId, checked: kit.items.filter((i) => i.checked).length, shown: kit.items.length } : {}) },
            requestId: meta.requestId ?? null,
          },
          tx,
        );
        return receiptOf(saved, ctx.kind === "PELATIHAN" && !ctx.aux, false);
      },
      { timeout: 20_000, maxWait: 15_000 },
    );
  } catch (err) {
    const idx = uniqueIndex(err);
    if (idx === "idempotency_key") {
      const replay = await replayOrNull(db(), ctx, input.idempotencyKey, fingerprint);
      if (replay) return replay;
    }
    if (idx === "attendance_record_active_unique") throw new AppError("ALREADY_SIGNED");
    if (opts.grantId && idx === "unknown") throw new AppError("GRANT_UNAVAILABLE");
    if (idx === "roster_entry_nip_active") throw new AppError("USE_EXISTING_IDENTITY");
    throw err;
  }
}

