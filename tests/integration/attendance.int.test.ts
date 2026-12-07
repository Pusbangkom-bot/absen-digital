/**
 * Integrasi M4 Attendance Engine (PostgreSQL uji absen_test). Seluruh data SINTETIS.
 * AC-05..AC-11, AC-27, idempotensi, linearisasi submit vs admin, Lainnya, perlindungan riwayat.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  addManual,
  cancelSession,
  duplicateActivity,
  getActivity,
  listSessions,
  refreshFromMaster,
  removeEntry,
  setGatePolicy,
  setSessionTeachers,
  updateSession,
} from "@/modules/activities";
import { attendanceOverview, listReceipts, publicIdentity, publicNames, publicState, submitAttendance, verifyIntegrity } from "@/modules/attendance";
import { createPerson, deletePerson, updatePerson } from "@/modules/master-data";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { actor, buildNonTraining, buildScenarioFixture, buildTraining, signatureDataUrl, wibDaysFromNow, wipeAll, type Built } from "../support/attendance-fixtures";
import { forceFinalForTest } from "../support/final-fixture";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}

function submit(b: Built, form: string, entryKey: string | null, sessionKey: string, extra: { key?: string; seed?: number; other?: { name: string; nip: string | null; positionTitle: string; institution: string } } = {}) {
  return submitAttendance({
    token: b.tokens[form],
    sessionId: b.sessions[sessionKey]!,
    entryId: entryKey ? b.entries[entryKey]! : null,
    other: extra.other ?? null,
    idempotencyKey: extra.key ?? randomUUID(),
    signature: signatureDataUrl(extra.seed ?? Math.floor(Math.random() * 1000)),
  });
}

async function counts() {
  const [records, signatures] = await Promise.all([db().attendanceRecord.count(), db().attendanceSignature.count()]);
  return { records, signatures };
}

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("AC-08 — urutan fixture attendance-scenarios.json", () => {
  it("11 langkah: accept / reject_duplicate / reject_unassigned persis; p1 & p2 nama sama diterima; TTD tiap catatan berbeda", async () => {
    const b = await buildScenarioFixture();
    const seq: Array<[string, string, string, string]> = [
      ["PESERTA", "p1", "s1", "accept"],
      ["PESERTA", "p1", "s2", "accept"],
      ["PESERTA", "p1", "s3", "accept"],
      ["PESERTA", "p1", "s1", "reject_duplicate"],
      ["PESERTA", "p1", "s4", "accept"],
      ["PESERTA", "p2", "s1", "accept"],
      ["PENGAJAR", "g1", "s1", "accept"],
      ["PENGAJAR", "g1", "s2", "accept"],
      ["PENGAJAR", "g1", "s3", "reject_unassigned"],
      ["PENGAJAR", "g2", "s2", "accept"],
      ["PENGAJAR", "g1", "s2", "reject_duplicate"],
    ];
    const expected: Record<string, string> = { accept: "OK", reject_duplicate: "ALREADY_SIGNED", reject_unassigned: "NOT_ASSIGNED" };
    let i = 0;
    for (const [form, who, s, outcome] of seq) expect(await code(submit(b, form, who, s, { seed: ++i })), `${form} ${who} ${s}`).toBe(expected[outcome]);
    const rows = await db().attendanceRecord.findMany({ include: { signature: { select: { sha256: true } } } });
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((r) => r.signature.sha256)).size).toBe(8);
    expect(await counts()).toEqual({ records: 8, signatures: 8 });
    // Peserta p1 juga bisa ada di form lain tanpa dianggap ganda (form berbeda) — dicek oleh kunci (form, sesi, entri).
    expect(rows.filter((r) => r.formType === "PENGAJAR").every((r) => r.assignmentId !== null)).toBe(true);
    expect(rows.filter((r) => r.formType === "PESERTA").every((r) => r.assignmentId === null)).toBe(true);
  });
});

describe("AC-07 — penolakan via API langsung", () => {
  it("BELUM_DIBUKA, DITUTUP, DRAF, FINAL, sesi kegiatan lain, entri form lain, sesi dibatalkan", async () => {
    const b = await buildScenarioFixture(false);
    // Sesi di masa depan (+7/+8 hari WIB) → BELUM_DIBUKA tanpa override.
    expect(await code(submit(b, "PESERTA", "p1", "s1"))).toBe("SESSION_NOT_OPEN");
    // PAKSA_TUTUP → DITUTUP.
    await setGatePolicy(b.id, b.sessions.s1!, b.formIds.PESERTA!, { mode: "PAKSA_TUTUP" }, actor);
    expect(await code(submit(b, "PESERTA", "p1", "s1"))).toBe("SESSION_NOT_OPEN");
    // Entri pengajar pada token peserta.
    await setGatePolicy(b.id, b.sessions.s1!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "uji" }, actor);
    expect(await code(submit(b, "PESERTA", "g1", "s1"))).toBe("PARTICIPANT_MISMATCH");
    // Sesi kegiatan lain.
    const other = await buildScenarioFixture(true);
    expect(await code(submitAttendance({ token: b.tokens.PESERTA, sessionId: other.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(3) }))).toBe("SESSION_MISMATCH");
    // Token tidak dikenal / bentuk salah.
    expect(await code(submitAttendance({ token: "x".repeat(43), sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(1) }))).toBe("FORM_NOT_FOUND");
    expect(await code(publicState("bukan-token"))).toBe("FORM_NOT_FOUND");
    // Kegiatan DRAF: token tidak aktif (sama dengan tidak dikenal).
    const draft = await buildTraining({ participants: [{ key: "x", name: "Peserta Draf Sintetis" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel D" }], publish: false });
    expect(await code(publicState(draft.tokens.PESERTA))).toBe("FORM_NOT_FOUND");
    // Sesi dibatalkan.
    await cancelSession(b.id, b.sessions.s3!, (await db().session.findUniqueOrThrow({ where: { id: b.sessions.s3! } })).version, "Batal uji", actor);
    expect(await code(submit(b, "PESERTA", "p1", "s3"))).toBe("SESSION_MISMATCH");
    // FINAL (kontrak M7; diset langsung di DB uji) → tidak menerima.
    await forceFinalForTest(other.id);
    expect(await code(submit(other, "PESERTA", "p1", "s1"))).toBe("ACTIVITY_NOT_ACCEPTING");
    expect((await publicState(other.tokens.PESERTA)).status).toBe("FINAL");
    expect(await counts()).toEqual({ records: 0, signatures: 0 });
  });

  it("sesi lampau DITUTUP; dibuka kembali (alasan) → terima, waktu catat = jam server (tanpa backdate), reopenedPast", async () => {
    const b = await buildTraining({ start: "2026-11-30", end: "2026-12-08", participants: [{ key: "p", name: "Peserta Lampau Sintetis" }], teachers: [], sessions: [{ key: "past", date: "2026-11-30", start: "08:00", end: "09:00", title: "Mapel Lampau" }] });
    expect(await code(submit(b, "PESERTA", "p", "past"))).toBe("SESSION_NOT_OPEN");
    expect(await code(setGatePolicy(b.id, b.sessions.past!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA" }, actor))).toBe("VALIDATION_FAILED");
    await setGatePolicy(b.id, b.sessions.past!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Peserta terlambat mengisi (uji)" }, actor);
    const before = (await db().$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now;
    const r = await submit(b, "PESERTA", "p", "past");
    expect(r.replayed).toBe(false);
    expect(new Date(r.recordedAt).getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    const rec = await db().attendanceRecord.findFirstOrThrow();
    expect(rec.reopenedPast).toBe(true);
    expect(rec.gateManual).toBe(true);
    expect(rec.sessionDate.toISOString().slice(0, 10)).toBe("2026-11-30");
    // Sudah mengisi → tetap ditolak walau dibuka kembali; TTD lama tidak berubah.
    const h = (await verifyIntegrity(b.id));
    expect(await code(submit(b, "PESERTA", "p", "past"))).toBe("ALREADY_SIGNED");
    expect(await verifyIntegrity(b.id)).toEqual(h);
  });

  it("AC-10: override PAKSA_TUTUP peserta tidak memengaruhi pengajar; sesi A tidak memengaruhi sesi B", async () => {
    const b = await buildScenarioFixture(true);
    await setGatePolicy(b.id, b.sessions.s2!, b.formIds.PESERTA!, { mode: "PAKSA_TUTUP" }, actor);
    expect(await code(submit(b, "PESERTA", "p1", "s2"))).toBe("SESSION_NOT_OPEN");
    expect(await code(submit(b, "PENGAJAR", "g1", "s2"))).toBe("OK");
    expect(await code(submit(b, "PESERTA", "p1", "s1"))).toBe("OK");
  });
});

describe("AC-09 — idempotensi & konkurensi", () => {
  it("(a) 20 paralel kunci berbeda, tuple sama → tepat 1 AKTIF, sisanya ALREADY_SIGNED; tanpa TTD yatim", async () => {
    const b = await buildScenarioFixture();
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => code(submit(b, "PESERTA", "p1", "s1", { seed: i }))));
    expect(res.filter((r) => r === "OK")).toHaveLength(1);
    expect(res.filter((r) => r === "ALREADY_SIGNED")).toHaveLength(19);
    expect(await counts()).toEqual({ records: 1, signatures: 1 });
  });

  it("(b) 20 paralel kunci & payload SAMA → 1 baris; semua sukses (1 baru + replay)", async () => {
    const b = await buildScenarioFixture();
    const key = randomUUID();
    const sig = signatureDataUrl(5);
    const res = await Promise.all(Array.from({ length: 20 }, () => submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: key, signature: sig })));
    expect(res.filter((r) => !r.replayed)).toHaveLength(1);
    expect(res.every((r) => r.name === "Peserta Simulasi A")).toBe(true);
    expect(await counts()).toEqual({ records: 1, signatures: 1 });
  });

  it("retry setelah commit (bahkan setelah sesi ditutup) → receipt awal; kunci sama payload beda → IDEMPOTENCY_KEY_REUSED; receipt tanpa NIP/TTD", async () => {
    const b = await buildTraining({ participants: [{ key: "p", name: "Peserta Retry Sintetis", nip: "198001012099041001" }], teachers: [], sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel R" }], forceOpen: true });
    const key = randomUUID();
    const sig = signatureDataUrl(9);
    const first = await submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s!, entryId: b.entries.p!, idempotencyKey: key, signature: sig });
    await setGatePolicy(b.id, b.sessions.s!, b.formIds.PESERTA!, { mode: "PAKSA_TUTUP" }, actor);
    const again = await submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s!, entryId: b.entries.p!, idempotencyKey: key, signature: sig });
    expect(again.replayed).toBe(true);
    expect(again.recordedAt).toBe(first.recordedAt);
    expect(Object.keys(again).sort()).toEqual(["name", "recordedAt", "recordedAtLabel", "replayed", "session"]);
    expect(JSON.stringify(again)).not.toMatch(/198001012099041001|data:image|base64/);
    expect(await code(submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s!, entryId: b.entries.p!, idempotencyKey: key, signature: signatureDataUrl(10) }))).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await counts()).toEqual({ records: 1, signatures: 1 });
  });

  it("(f) TTD kosong, SVG, HTML, PNG rusak, terlalu besar → ditolak tanpa menyimpan apa pun", async () => {
    const b = await buildScenarioFixture();
    const base = { token: b.tokens.PESERTA, sessionId: b.sessions.s1!, entryId: b.entries.p1! };
    expect(await code(submitAttendance({ ...base, idempotencyKey: randomUUID(), signature: "" }))).toBe("SIGNATURE_INVALID");
    expect(await code(submitAttendance({ ...base, idempotencyKey: randomUUID(), signature: "data:image/svg+xml;base64,PHN2Zy8+" }))).toBe("SIGNATURE_INVALID");
    expect(await code(submitAttendance({ ...base, idempotencyKey: randomUUID(), signature: "<html>x</html>" }))).toBe("SIGNATURE_INVALID");
    expect(await code(submitAttendance({ ...base, idempotencyKey: randomUUID(), signature: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB" }))).toBe("SIGNATURE_INVALID");
    expect(await code(submitAttendance({ ...base, idempotencyKey: randomUUID(), signature: "data:image/png;base64," + "A".repeat(1_500_000) }))).toBe("PAYLOAD_TOO_LARGE");
    expect(await counts()).toEqual({ records: 0, signatures: 0 });
  });

  it("submit vs tutup sesi berebut → konsisten (tercatat sebelum tutup, atau ditolak); submit vs keluarkan roster → tidak keduanya", async () => {
    for (let round = 0; round < 5; round++) {
      await wipeAll();
      const b = await buildScenarioFixture();
      const [s, g] = await Promise.allSettled([submit(b, "PESERTA", "p1", "s1"), setGatePolicy(b.id, b.sessions.s1!, b.formIds.PESERTA!, { mode: "PAKSA_TUTUP" }, actor)]);
      expect(g.status).toBe("fulfilled");
      const rec = await db().attendanceRecord.findFirst();
      if (s.status === "fulfilled") {
        const pol = await db().sessionFormPolicy.findFirstOrThrow({ where: { sessionId: b.sessions.s1!, formId: b.formIds.PESERTA! } });
        expect(rec!.recordedAt.getTime()).toBeLessThanOrEqual(pol.changedAt.getTime() + 1);
      } else {
        expect((s.reason as AppError).code).toBe("SESSION_NOT_OPEN");
        expect(rec).toBeNull();
      }
      const entry = await db().rosterEntry.findUniqueOrThrow({ where: { id: b.entries.p2! } });
      const [s2, r2] = await Promise.allSettled([submit(b, "PESERTA", "p2", "s2"), removeEntry(b.id, b.entries.p2!, entry.version, "Uji balapan", actor)]);
      const statusAfter = (await db().rosterEntry.findUniqueOrThrow({ where: { id: b.entries.p2! } })).status;
      if (s2.status === "fulfilled") {
        expect(r2.status).toBe("rejected");
        expect((r2 as PromiseRejectedResult).reason.code).toBe("IN_USE");
        expect(statusAfter).toBe("ACTIVE");
      } else {
        expect((s2.reason as AppError).code).toBe("PARTICIPANT_MISMATCH");
        expect(statusAfter).toBe("REMOVED");
      }
      const c = await counts();
      expect(c.records).toBe(c.signatures);
    }
  });
});

describe("AC-05 — kontrak publik (allowlist, tanpa NIP massal, isolasi form)", () => {
  const nips = ["123456", "12345678", "12345678901234", "1234567890123456", "198001012099041001", "12345678901234567890123456789012"];

  it("daftar nama hanya {id, nama, petunjuk}; NIP utuh hanya untuk entri terpilih; token A tidak membuka roster form B", async () => {
    const b = await buildTraining({
      participants: [...nips.map((n, i) => ({ key: `n${i}`, name: `Peserta NIP ${n.length} Digit`, nip: n })), { key: "z", name: "Peserta Tanpa NIP" }, { key: "t1", name: "Nama Kembar Sintetis", institution: "Instansi A" }, { key: "t2", name: "Nama Kembar Sintetis", institution: "Instansi B" }],
      teachers: [{ key: "g", name: "Pengajar Rahasia Sintetis", nip: "199001012099031001" }],
      sessions: [{ key: "s", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel P", teachers: ["g"] }],
      forceOpen: true,
    });
    const state = await publicState(b.tokens.PESERTA);
    expect(Object.keys(state).sort()).toEqual(["form", "nextOpen", "serverTime", "sessions", "status"]);
    expect(Object.keys(state.form).sort()).toEqual(["activityName", "allowOther", "kind", "organizerName", "ref", "title", "trial", "type"] /* M7: label UJI COBA (boolean, bukan PII) */);
    const names = await publicNames(b.tokens.PESERTA, null, null);
    const json = JSON.stringify({ state, names });
    for (const n of [...nips, "199001012099031001"]) expect(json).not.toContain(n);
    // Tanpa deret angka ≥ 6 digit (NIP) setelah UUID & stempel waktu ISO disingkirkan.
    expect(json.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "")).not.toMatch(/\d{6,}/);
    expect(names.items.every((x) => Object.keys(x).sort().join() === "hint,id,name")).toBe(true);
    expect(names.items.map((x) => x.name)).not.toContain("Pengajar Rahasia Sintetis");
    const twins = names.items.filter((x) => x.name === "Nama Kembar Sintetis");
    expect(twins.map((t) => t.hint).sort()).toEqual(["Instansi A", "Instansi B"]);
    expect(names.items.find((x) => x.name === "Peserta Tanpa NIP")!.hint).toBeNull();
    for (const [i, n] of nips.entries()) expect((await publicIdentity(b.tokens.PESERTA, b.entries[`n${i}`]!)).entry.nip).toBe(n);
    expect((await publicIdentity(b.tokens.PESERTA, b.entries.z!)).entry.nip).toBeNull();
    expect(await code(publicIdentity(b.tokens.PESERTA, b.entries.g!))).toBe("PARTICIPANT_MISMATCH");
    expect(await code(publicIdentity(b.tokens.PENGAJAR, b.entries.n0!))).toBe("PARTICIPANT_MISMATCH");
  });

  it("tanpa sesi terbuka → tidak ada daftar nama; pengajar hanya yang ditugaskan pada sesi terbuka; paging keyset 20", async () => {
    const people = Array.from({ length: 25 }, (_, i) => ({ key: `p${i}`, name: `Peserta Paging ${String(i).padStart(2, "0")}` }));
    const futureDay = wibDaysFromNow(7);
    const b = await buildTraining({
      start: futureDay,
      end: futureDay,
      participants: people,
      teachers: [{ key: "ga", name: "Pengajar Sesi A" }, { key: "gb", name: "Pengajar Sesi B" }],
      sessions: [{ key: "a", date: futureDay, start: "08:00", end: "09:00", title: "Mapel A", teachers: ["ga"] }, { key: "b", date: futureDay, start: "10:00", end: "11:00", title: "Mapel B", teachers: ["gb"] }],
    });
    expect((await publicState(b.tokens.PESERTA)).status).toBe("BELUM_DIBUKA");
    expect((await publicState(b.tokens.PESERTA)).nextOpen).not.toBeNull();
    expect((await publicNames(b.tokens.PESERTA, null, null)).items).toHaveLength(0);
    await setGatePolicy(b.id, b.sessions.a!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "uji" }, actor);
    await setGatePolicy(b.id, b.sessions.a!, b.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "uji" }, actor);
    const p1 = await publicNames(b.tokens.PESERTA, null, null);
    expect(p1.items).toHaveLength(20);
    const p2 = await publicNames(b.tokens.PESERTA, null, p1.nextCursor);
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((x) => x.id)).size).toBe(25);
    expect((await publicNames(b.tokens.PESERTA, "paging 07", null)).items.map((x) => x.name)).toEqual(["Peserta Paging 07"]);
    const teachers = await publicNames(b.tokens.PENGAJAR, null, null);
    expect(teachers.items.map((x) => x.name)).toEqual(["Pengajar Sesi A"]);
    const idA = await publicIdentity(b.tokens.PENGAJAR, b.entries.ga!);
    expect(idA.sessions.map((s) => s.id)).toEqual([b.sessions.a]);
    expect(await code(publicIdentity(b.tokens.PENGAJAR, b.entries.gb!))).toBe("NOT_ASSIGNED");
    // Pengajar multi-sesi: buka sesi B untuk pengajar → gb muncul; ga tetap hanya sesi A.
    await setGatePolicy(b.id, b.sessions.b!, b.formIds.PENGAJAR!, { mode: "PAKSA_BUKA", reason: "uji" }, actor);
    expect((await publicNames(b.tokens.PENGAJAR, null, null)).items.map((x) => x.name).sort()).toEqual(["Pengajar Sesi A", "Pengajar Sesi B"]);
    expect((await publicIdentity(b.tokens.PENGAJAR, b.entries.ga!)).sessions).toHaveLength(1);
  });

  it("sesi: mapel sama beda jam & mapel beda hari sama = sesi berbeda; nonpelatihan harian = sesi per hari", async () => {
    const b = await buildTraining({
      participants: [{ key: "p", name: "Peserta Sesi Sintetis" }],
      teachers: [],
      sessions: [
        { key: "a1", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel Sama" },
        { key: "a2", date: "2026-12-07", start: "10:00", end: "11:00", title: "Mapel Sama" },
        { key: "b1", date: "2026-12-07", start: "13:00", end: "14:00", title: "Mapel Lain" },
        { key: "a3", date: "2026-12-08", start: "08:00", end: "09:00", title: "Mapel Sama" },
      ],
      forceOpen: true,
    });
    for (const s of ["a1", "a2", "b1", "a3"]) expect(await code(submit(b, "PESERTA", "p", s))).toBe("OK");
    expect(await db().attendanceRecord.count()).toBe(4);
    const n = await buildNonTraining({ start: "2026-12-07", end: "2026-12-09", mode: "HARIAN", participants: [{ key: "u", name: "Peserta Harian Sintetis" }], forceOpen: true });
    expect(Object.keys(n.sessions)).toHaveLength(3);
    for (const d of ["d1", "d2", "d3"]) expect(await code(submit(n, "UMUM", "u", d))).toBe("OK");
    expect(await code(submit(n, "UMUM", "u", "d2"))).toBe("ALREADY_SIGNED");
    const once = await buildNonTraining({ start: "2026-12-07", end: "2026-12-09", mode: "SEKALI", participants: [{ key: "u", name: "Peserta Sekali Sintetis" }], forceOpen: true });
    expect(Object.keys(once.sessions)).toHaveLength(1);
    const st = await publicState(once.tokens.UMUM);
    expect(st.sessions[0]!.endDateLabel).toMatch(/9 Desember 2026/);
    expect(st.sessions[0]!.title).toBeNull();
  });
});

describe("AC-11 — Lainnya (nonpelatihan saja)", () => {
  const other = (name: string, nip: string | null, institution = "Instansi Tamu Sintetis") => ({ name, nip, positionTitle: "Tamu Sintetis", institution });

  it("pelatihan & toggle nonaktif ditolak; NIP '-'/'0' → null; langsung tercatat; tidak membuat person; nama sama tanpa NIP → 2 entri + flag", async () => {
    const t = await buildScenarioFixture();
    expect(await code(submit(t, "PESERTA", null, "s1", { other: other("Tamu Pelatihan", null) }))).toBe("OTHER_DISABLED");
    const off = await buildNonTraining({ start: "2026-12-07", end: "2026-12-07", mode: "SEKALI", participants: [{ key: "u", name: "Peserta Rapat" }], forceOpen: true });
    expect(await code(submit(off, "UMUM", null, "d1", { other: other("Tamu Nonaktif", null) }))).toBe("OTHER_DISABLED");
    const n = await buildNonTraining({ start: "2026-12-07", end: "2026-12-08", mode: "HARIAN", participants: [{ key: "u", name: "Peserta Rapat", nip: "198501012099011001" }], allowOther: true, forceOpen: true });
    expect((await publicState(n.tokens.UMUM)).form.allowOther).toBe(true);
    const persons = await db().person.count();
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Tamu Strip", "-") }))).toBe("OK");
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Tamu Nol", "0") }))).toBe("OK");
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Tamu Kembar", null) }))).toBe("OK");
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Tamu  Kembar", "") }))).toBe("OK");
    const entries = await db().rosterEntry.findMany({ where: { activityId: n.id, origin: "LAINNYA" }, orderBy: { createdAt: "asc" } });
    expect(entries).toHaveLength(4);
    expect(entries.every((e) => e.snapNip === null && e.formType === "UMUM" && e.personId === null)).toBe(true);
    expect(entries.filter((e) => e.otherPossibleDup)).toHaveLength(1);
    expect(await db().person.count()).toBe(persons);
    const recs = await db().attendanceRecord.findMany({ where: { activityId: n.id } });
    expect(recs.every((r) => r.viaOther)).toBe(true);
    // Validasi gagal → field spesifik, tidak tersimpan.
    const before = await counts();
    const v = await submit(n, "UMUM", null, "d1", { other: { name: "Tanpa Instansi", nip: null, positionTitle: "Tamu", institution: "" } }).catch((e: AppError) => e);
    expect((v as AppError).code).toBe("VALIDATION_FAILED");
    expect((v as AppError).fields?.otherInstitution).toBeTruthy();
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("NIP Pendek", "12") }))).toBe("VALIDATION_FAILED");
    expect(await counts()).toEqual(before);
  });

  it("NIP cocok roster → USE_EXISTING_IDENTITY (atau ALREADY_SIGNED bila sudah mengisi); cocok master non-roster → tercatat + flag; sesi berikut memakai identitas Lainnya yang sama", async () => {
    const master = await createPerson("EXTERNAL", { name: "Orang Master Sintetis", nip: "777777777777", positionTitle: "Analis", workUnitId: null, institution: "Lembaga Sintetis", rank: null, confirmPossibleDuplicate: true }, actor);
    const n = await buildNonTraining({ start: "2026-12-07", end: "2026-12-08", mode: "HARIAN", participants: [{ key: "u", name: "Peserta Terdaftar", nip: "198501012099011001" }], allowOther: true, forceOpen: true });
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Mengaku Lain", "198501012099011001") }))).toBe("USE_EXISTING_IDENTITY");
    expect(await code(submit(n, "UMUM", "u", "d1"))).toBe("OK");
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Mengaku Lain", "198501012099011001") }))).toBe("ALREADY_SIGNED");
    expect(await code(submit(n, "UMUM", null, "d1", { other: other("Tamu Ber-NIP Master", "777777777777") }))).toBe("OK");
    const e = await db().rosterEntry.findFirstOrThrow({ where: { activityId: n.id, snapNip: "777777777777" } });
    expect(e.otherMasterMatch).toBe(true);
    expect(e.origin).toBe("LAINNYA");
    expect((await db().person.findUniqueOrThrow({ where: { id: master.id } })).fullName).toBe("Orang Master Sintetis");
    // Hari berikutnya: NIP sama via Lainnya → arahkan pilih nama (tidak membuat roster kedua).
    expect(await code(submit(n, "UMUM", null, "d2", { other: other("Tamu Ber-NIP Master", "777777777777") }))).toBe("USE_EXISTING_IDENTITY");
    const names = await publicNames(n.tokens.UMUM, "Tamu Ber", null);
    expect(names.items.map((x) => x.id)).toEqual([e.id]);
    expect(await code(submitAttendance({ token: n.tokens.UMUM, sessionId: n.sessions.d2!, entryId: e.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(4) }))).toBe("OK");
    expect(await db().rosterEntry.count({ where: { activityId: n.id, snapNip: "777777777777" } })).toBe(1);
    // Respons Lainnya tidak membuka data master.
    const r = await submit(n, "UMUM", null, "d2", { other: other("Tamu Baru", null) });
    expect(JSON.stringify(r)).not.toContain("Orang Master Sintetis");
  });
});

describe("AC-27 / perlindungan riwayat", () => {
  it("hash catatan lama tidak berubah setelah tambah roster/sesi, perubahan master, refresh snapshot, duplikasi; aksi destruktif diblok", async () => {
    const internal = await createPerson("EXTERNAL", { name: "Peserta Master Sintetis", nip: "555555555555", positionTitle: "Analis Lama", workUnitId: null, institution: "Lembaga Sintetis", rank: null, confirmPossibleDuplicate: true }, actor);
    const b = await buildScenarioFixture();
    const { addFromMaster } = await import("@/modules/activities");
    await addFromMaster(b.id, "PESERTA", [internal.id], actor);
    const masterEntry = await db().rosterEntry.findFirstOrThrow({ where: { activityId: b.id, personId: internal.id } });
    await submitAttendance({ token: b.tokens.PESERTA, sessionId: b.sessions.s1!, entryId: masterEntry.id, idempotencyKey: randomUUID(), signature: signatureDataUrl(11) });
    await submit(b, "PESERTA", "p1", "s1", { seed: 12 });
    await submit(b, "PENGAJAR", "g1", "s1", { seed: 13 });
    const snap = async () => (await db().attendanceRecord.findMany({ orderBy: { id: "asc" }, include: { signature: true } })).map((r) => ({ id: r.id, h: r.integritySha256, png: Buffer.from(r.signature.png).toString("base64"), name: r.snapName, title: r.sessionTitle }));
    const before = await snap();
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);

    // Tambah peserta & pengajar setelah publikasi; tambah sesi; ubah master; refresh snapshot roster.
    await addManual(b.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Sintetis", nip: null, positionTitle: "Praktisi", institution: "Instansi Fiktif", rank: null }, actor);
    await addManual(b.id, "PENGAJAR", { kind: "EXTERNAL", name: "Pengajar Tambahan Sintetis", nip: null, positionTitle: "Pengajar", institution: "Instansi Fiktif", rank: null }, actor);
    const { createSession } = await import("@/modules/activities");
    await createSession(b.id, { input: { date: b.dates!.end, start: "13:00", end: "14:00", title: "Mapel Baru" }, reason: "Tambahan jadwal (uji)", confirmWarnings: true }, actor);
    const p = await db().person.findUniqueOrThrow({ where: { id: internal.id } });
    await updatePerson(internal.id, p.version, { name: "Peserta Master Sintetis Berubah", nip: "555555555555", positionTitle: "Analis Baru", workUnitId: null, institution: "Lembaga Sintetis", rank: null, confirmPossibleDuplicate: true }, actor);
    await refreshFromMaster(b.id, masterEntry.id, masterEntry.version, "Sinkron jabatan (uji)", actor);
    expect((await db().rosterEntry.findUniqueOrThrow({ where: { id: masterEntry.id } })).snapPositionTitle).toBe("Analis Baru");
    await duplicateActivity(b.id, { createKey: randomUUID(), name: "Duplikat Uji", shiftDays: 7 }, actor);
    // Judul sesi boleh diperbaiki (beralasan) — catatan tetap menyimpan snapshot judul lama.
    const s1 = await db().session.findUniqueOrThrow({ where: { id: b.sessions.s1! } });
    await updateSession(b.id, s1.id, s1.version, { input: { date: b.dates!.start, start: "08:00", end: "10:15", title: "Mapel A (perbaikan ejaan)" }, reason: "Perbaikan judul", confirmWarnings: true }, actor);
    expect(await snap()).toEqual(before);
    expect((await verifyIntegrity(b.id)).mismatched).toEqual([]);

    // Aksi destruktif pada objek yang sudah dirujuk diblok.
    const s1b = await db().session.findUniqueOrThrow({ where: { id: b.sessions.s1! } });
    expect(await code(updateSession(b.id, s1b.id, s1b.version, { input: { date: b.dates!.start, start: "08:30", end: "10:15", title: "Mapel A (perbaikan ejaan)" }, reason: "Geser jam", confirmWarnings: true }, actor))).toBe("IN_USE");
    expect(await code(cancelSession(b.id, s1b.id, s1b.version, "Batal", actor))).toBe("IN_USE");
    const p1 = await db().rosterEntry.findUniqueOrThrow({ where: { id: b.entries.p1! } });
    expect(await code(removeEntry(b.id, p1.id, p1.version, "Keluarkan", actor))).toBe("IN_USE");
    expect(await code(setSessionTeachers(b.id, b.sessions.s1!, [], "Lepas", actor))).toBe("IN_USE");
    expect(await code(deletePerson(internal.id, (await db().person.findUniqueOrThrow({ where: { id: internal.id } })).version, actor))).toBe("IN_USE");
    // Trigger append-only.
    await expect(db().$executeRawUnsafe(`UPDATE "attendance_record" SET "snap_name" = 'X'`)).rejects.toThrow();
    await expect(db().$executeRawUnsafe(`DELETE FROM "attendance_signature"`)).rejects.toThrow();
    expect(await snap()).toEqual(before);
    // Peserta tambahan tampil di seluruh sesi dan dapat mengisi sendiri (bukan otomatis hadir).
    const extra = await db().rosterEntry.findFirstOrThrow({ where: { activityId: b.id, snapName: "Peserta Tambahan Sintetis" } });
    expect(await db().attendanceRecord.count({ where: { rosterEntryId: extra.id } })).toBe(0);
    expect((await publicIdentity(b.tokens.PESERTA, extra.id)).sessions.length).toBe(4);
  });

  it("FK komposit: catatan pengajar wajib penugasan sesi yang sama (DB menolak sisipan langsung yang salah)", async () => {
    const b = await buildScenarioFixture();
    await submit(b, "PENGAJAR", "g1", "s1", { seed: 21 });
    const rec = await db().attendanceRecord.findFirstOrThrow();
    const wrongAssignment = await db().sessionTeacher.findFirstOrThrow({ where: { sessionId: b.sessions.s3! } });
    await expect(
      db().$executeRawUnsafe(
        `INSERT INTO "attendance_record" (id, activity_id, form_id, form_type, session_id, roster_entry_id, assignment_id, signature_id, recorded_at, idempotency_key, payload_sha256, snap_name, snap_position_title, snap_unit_name, session_date, session_end_date, session_start, session_end, integrity_sha256)
         SELECT gen_random_uuid(), activity_id, form_id, form_type, session_id, roster_entry_id, $1::uuid, signature_id, recorded_at, gen_random_uuid(), payload_sha256, snap_name, snap_position_title, snap_unit_name, session_date, session_end_date, session_start, session_end, integrity_sha256 FROM "attendance_record" WHERE id = $2::uuid`,
        wrongAssignment.id,
        rec.id,
      ),
    ).rejects.toThrow();
  });
});

describe("integrasi admin read-only", () => {
  it("jumlah nyata per sesi & bukti penerimaan tanpa NIP/TTD", async () => {
    const b = await buildScenarioFixture();
    await submit(b, "PESERTA", "p1", "s1", { seed: 31 });
    await submit(b, "PESERTA", "p2", "s1", { seed: 32 });
    await submit(b, "PENGAJAR", "g1", "s1", { seed: 33 });
    const o = await attendanceOverview(b.id);
    expect(o.total).toBe(3);
    const s1 = o.sessions.find((s) => s.id === b.sessions.s1)!;
    expect(s1.counts).toEqual({ PESERTA: 2, PENGAJAR: 1 });
    expect(o.sessions.find((s) => s.id === b.sessions.s2)!.counts).toEqual({});
    const list = await listReceipts(b.id, b.sessions.s1!, "PESERTA");
    expect(list.total).toBe(2);
    expect(JSON.stringify(list)).not.toMatch(/png|signature|nip/i);
    expect(await code(listReceipts(b.id, randomUUID(), "PESERTA"))).toBe("NOT_FOUND");
    const sess = await listSessions(b.id);
    expect(sess.sessions.length).toBe(4);
    expect((await getActivity(b.id)).status).toBe("DIPUBLIKASIKAN");
  });
});
