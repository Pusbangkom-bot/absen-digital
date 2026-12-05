/**
 * Integrasi M6 — riwayat buka/tutup sesi (append-only) dan Compact Attendance Progress. DATA SINTETIS.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addManual, cancelSession, gateHistory, getActivity, listRoster, setFormTolerance, setGatePolicy, updateSession } from "@/modules/activities";
import { submitAttendance } from "@/modules/attendance";
import { activityMonitoring } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

let seed = 500;
const sign = (b: Built, form: string, entry: string | null, session: string, other?: { name: string; nip: string | null; positionTitle: string; institution: string }) =>
  submitAttendance({ token: b.tokens[form], sessionId: b.sessions[session]!, entryId: entry ? b.entries[entry]! : null, other: other ?? null, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });

/** Tanggal WIB relatif hari ini (sesi masa depan/lampau nyata terhadap jam DB). */
function day(offset: number): string {
  return new Date(Date.now() + 7 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
}

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

async function future(): Promise<Built> {
  return buildTraining({
    start: day(3),
    end: day(4),
    participants: [{ key: "p1", name: "Peserta Riwayat Satu" }, { key: "p2", name: "Peserta Riwayat Dua" }],
    teachers: [{ key: "g1", name: "Pengajar Riwayat" }],
    sessions: [
      { key: "s1", date: day(3), start: "08:00", end: "10:00", title: "Mapel Satu", teachers: ["g1"] },
      { key: "s2", date: day(3), start: "10:30", end: "12:00", title: "Mapel Dua", teachers: ["g1"] },
      { key: "s3", date: day(4), start: "08:00", end: "10:00", title: "Mapel Tiga" },
    ],
  });
}

describe("riwayat buka/tutup sesi", () => {
  it("buka manual sebelum jadwal → tutup manual → ikuti jadwal: peristiwa berurutan dengan sumber, status sebelum/sesudah, alasan; monitoring mengenali 'pernah dibuka'", async () => {
    const b = await future();
    const f = b.formIds.PESERTA!;
    const s1 = b.sessions.s1!;
    await setGatePolicy(b.id, s1, f, { mode: "PAKSA_BUKA", reason: "Uji coba lebih awal" }, actor);
    await setGatePolicy(b.id, s1, f, { mode: "PAKSA_TUTUP", reason: "Uji selesai" }, actor);
    await setGatePolicy(b.id, s1, f, { mode: "IKUTI_JADWAL" }, actor);
    const h = await gateHistory(b.id, s1);
    const ev = h.forms.find((x) => x.formType === "PESERTA")!.events;
    expect(ev.map((e) => [e.source, e.action, e.prevState, e.nextState])).toEqual([
      ["RETURN_TO_SCHEDULE", "follow_schedule", "DITUTUP", "BELUM_DIBUKA"],
      ["MANUAL", "close", "TERBUKA", "DITUTUP"],
      ["MANUAL", "open", "BELUM_DIBUKA", "TERBUKA"],
    ]);
    expect(ev[2]!.reason).toBe("Uji coba lebih awal");
    expect(h.priorUnknown).toBe(false);
    // Monitoring: sesi masa depan yang pernah dibuka manual → "Ditutup" & layak hitung (bukan "Belum dibuka").
    const m = await activityMonitoring(b.id, { formType: "PESERTA" });
    expect(m.sessions.find((s) => s.id === s1)).toMatchObject({ availability: "DITUTUP", countable: true });
    expect(m.sessions.find((s) => s.id === b.sessions.s2)).toMatchObject({ availability: "BELUM_DIBUKA", countable: false });
    expect(JSON.stringify(h)).not.toMatch(/Peserta Riwayat/);
  });

  it("buka kembali sesi lampau = REOPEN dengan alasan wajib; perubahan jadwal & pembatalan = AUTO; toleransi = MANUAL; tanpa peristiwa bila tidak ada perubahan", async () => {
    const b = await buildTraining({
      start: day(-2),
      end: day(-1),
      participants: [{ key: "p1", name: "Peserta Lampau" }],
      teachers: [],
      sessions: [
        { key: "s1", date: day(-2), start: "08:00", end: "09:00", title: "Lampau Satu" },
        { key: "s2", date: day(-1), start: "08:00", end: "09:00", title: "Lampau Dua" },
      ],
    });
    const f = b.formIds.PESERTA!;
    await setGatePolicy(b.id, b.sessions.s1!, f, { mode: "PAKSA_BUKA", reason: "Peserta terlambat mengisi" }, actor);
    await setGatePolicy(b.id, b.sessions.s1!, f, { mode: "PAKSA_BUKA", reason: "Ulang tanpa perubahan" }, actor);
    let ev = (await gateHistory(b.id, b.sessions.s1!)).forms[0]!.events;
    expect(ev.map((e) => [e.source, e.action, e.nextState])).toEqual([["REOPEN", "open", "TERBUKA"]]);
    // Perubahan jam (sesi tanpa catatan) → AUTO schedule_change.
    const s2 = await db().session.findUniqueOrThrow({ where: { id: b.sessions.s2! } });
    await updateSession(b.id, s2.id, s2.version, { input: { date: day(-1), start: "09:00", end: "10:00", title: "Lampau Dua" }, reason: "Jam diperbaiki", confirmWarnings: true }, actor);
    ev = (await gateHistory(b.id, s2.id)).forms[0]!.events;
    expect(ev.map((e) => [e.source, e.action])).toEqual([["AUTO", "schedule_change"]]);
    // Toleransi daftar hadir → MANUAL tolerance per sesi aktif.
    const a = await getActivity(b.id);
    await setFormTolerance(b.id, a.version, f, 15, 0, actor);
    ev = (await gateHistory(b.id, s2.id)).forms[0]!.events;
    expect(ev[0]).toMatchObject({ source: "MANUAL", action: "tolerance" });
    // Pembatalan → AUTO cancel (status DIBATALKAN).
    const s2b = await db().session.findUniqueOrThrow({ where: { id: s2.id } });
    await cancelSession(b.id, s2.id, s2b.version, "Dibatalkan uji", actor);
    ev = (await gateHistory(b.id, s2.id)).forms[0]!.events;
    expect(ev[0]).toMatchObject({ source: "AUTO", action: "cancel", nextState: "DIBATALKAN" });
  });

  it("append-only: UPDATE/DELETE ditolak trigger; draf tidak mencatat; konkurensi buka bersamaan tidak menggandakan peristiwa", async () => {
    const b = await future();
    const f = b.formIds.PESERTA!;
    await Promise.allSettled([
      setGatePolicy(b.id, b.sessions.s2!, f, { mode: "PAKSA_BUKA", reason: "Paralel A" }, actor),
      setGatePolicy(b.id, b.sessions.s2!, f, { mode: "PAKSA_BUKA", reason: "Paralel B" }, actor),
      setGatePolicy(b.id, b.sessions.s2!, f, { mode: "PAKSA_BUKA", reason: "Paralel C" }, actor),
    ]);
    const evs = await db().sessionGateEvent.findMany({ where: { sessionId: b.sessions.s2! } });
    expect(evs).toHaveLength(1);
    await expect(db().sessionGateEvent.update({ where: { id: evs[0]!.id }, data: { reason: "ubah" } })).rejects.toThrow();
    await expect(db().sessionGateEvent.delete({ where: { id: evs[0]!.id } })).rejects.toThrow();
    const draft = await buildTraining({ start: day(5), end: day(5), participants: [], teachers: [], sessions: [{ key: "s1", date: day(5), start: "08:00", end: "09:00", title: "Draf" }], publish: false });
    await setGatePolicy(draft.id, draft.sessions.s1!, draft.formIds.PESERTA!, { openBeforeMin: 30 }, actor);
    expect(await db().sessionGateEvent.count({ where: { activityId: draft.id } })).toBe(0);
  });

  it("sesi yang ada sebelum pencatatan: 'riwayat sebelum pencatatan belum tersedia' (tanpa backfill)", async () => {
    const b = await future();
    await db().$executeRaw`UPDATE "session" SET "gate_history_since" = now() + interval '1 hour' WHERE "id" = ${b.sessions.s3!}::uuid`;
    const h = await gateHistory(b.id, b.sessions.s3!);
    expect(h.priorUnknown).toBe(true);
    expect(h.forms.every((x) => x.events.length === 0)).toBe(true);
  });
});

describe("Compact Attendance Progress", () => {
  it("peserta n/N sesi (N termasuk masa depan, tanpa sesi batal); pengajar n/N sesi mengajar; peserta tambahan; N=0 → COUNT 0/0 untuk UI '—'", async () => {
    const b = await future();
    for (const s of Object.values(b.sessions)) await setGatePolicy(b.id, s, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await setGatePolicy(b.id, b.sessions.s1!, b.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await sign(b, "PESERTA", "p1", "s1");
    await sign(b, "PESERTA", "p1", "s2");
    await sign(b, "PENGAJAR", "g1", "s1");
    const s3 = await db().session.findUniqueOrThrow({ where: { id: b.sessions.s3! } });
    await cancelSession(b.id, s3.id, s3.version, "Batal uji", actor);
    const late = await addManual(b.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Progres", nip: null, positionTitle: "P", institution: "I", rank: null }, actor);
    const r = await listRoster(b.id, { formType: "PESERTA" });
    const byName = new Map(r.items.map((i) => [i.name, i.progress]));
    expect(byName.get("Peserta Riwayat Satu")).toEqual({ kind: "COUNT", n: 2, N: 2, unit: "sesi" });
    expect(byName.get("Peserta Riwayat Dua")).toEqual({ kind: "COUNT", n: 0, N: 2, unit: "sesi" });
    expect(byName.get("Peserta Tambahan Progres")).toEqual({ kind: "COUNT", n: 0, N: 2, unit: "sesi" });
    expect(late.id).toBeTruthy();
    const t = await listRoster(b.id, { formType: "PENGAJAR" });
    expect(t.items[0]!.progress).toEqual({ kind: "COUNT", n: 1, N: 2, unit: "sesi mengajar" });
    expect(JSON.stringify(r.items.map((i) => i.progress))).not.toMatch(/nip/i);
  });

  it("nonpelatihan HARIAN n/N hari; SEKALI status (Belum dibuka → Belum mengisi saat dibuka → Sudah mengisi); Lainnya jumlah isian saja", async () => {
    const h = await buildNonTraining({ start: day(-1), end: day(2), mode: "HARIAN", participants: [{ key: "u1", name: "Peserta Harian" }], allowOther: true, forceOpen: true });
    await sign(h, "UMUM", "u1", "d1");
    await sign(h, "UMUM", null, "d2", { name: "Tamu Harian", nip: null, positionTitle: "T", institution: "I" });
    const rh = await listRoster(h.id, { formType: "UMUM" });
    expect(rh.items.find((i) => i.name === "Peserta Harian")!.progress).toEqual({ kind: "COUNT", n: 1, N: 4, unit: "hari" });
    expect(rh.items.find((i) => i.name === "Tamu Harian")!.progress).toEqual({ kind: "OTHER", n: 1, unit: "hari" });

    const s = await buildNonTraining({ start: day(5), end: day(6), mode: "SEKALI", participants: [{ key: "u1", name: "Peserta Sekali" }, { key: "u2", name: "Peserta Sekali Dua" }] });
    let rs = await listRoster(s.id, { formType: "UMUM" });
    expect(rs.items.map((i) => i.progress)).toEqual([{ kind: "STATUS", status: "BELUM_DIBUKA" }, { kind: "STATUS", status: "BELUM_DIBUKA" }]);
    await setGatePolicy(s.id, s.sessions.d1!, s.formIds.UMUM!, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    await sign(s, "UMUM", "u1", "d1");
    rs = await listRoster(s.id, { formType: "UMUM" });
    expect(new Map(rs.items.map((i) => [i.name, i.progress]))).toEqual(
      new Map([
        ["Peserta Sekali", { kind: "STATUS", status: "SUDAH" }],
        ["Peserta Sekali Dua", { kind: "STATUS", status: "BELUM" }],
      ]),
    );
    // Ditutup manual setelah pernah dibuka → tetap "Belum mengisi" (bukan "Belum dibuka").
    await setGatePolicy(s.id, s.sessions.d1!, s.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
    rs = await listRoster(s.id, { formType: "UMUM" });
    expect(rs.items.find((i) => i.name === "Peserta Sekali Dua")!.progress).toEqual({ kind: "STATUS", status: "BELUM" });
  });
});
