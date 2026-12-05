/**
 * Integrasi M6 — Official Document Engine: snapshot data dokumen, aturan baris/urutan/TTD, konsistensi R/H/A dengan
 * monitoring M5, anomali yang memblokir render, integritas tanda tangan, route unduh (auth/CSRF/header), dan
 * Pusat Dokumen. DATA SINTETIS (DB uji).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addManual, cancelSession, createSession, deleteActivity, getActivity, setGatePolicy } from "@/modules/activities";
import { submitAttendance } from "@/modules/attendance";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { buildOperationalDocument, documentCatalog, documentCenter, loadDocumentSnapshot, documentFileName } from "@/modules/documents";
import { activityMonitoring } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { GET as catalogGET, POST as downloadPOST } from "@/app/api/admin/activities/[id]/documents/route";
import { GET as centerGET } from "@/app/api/admin/documents/route";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll, type Built } from "../support/attendance-fixtures";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return "OK";
}
let seed = 100;
const sign = (b: Built, form: string, entry: string | null, session: string, other?: { name: string; nip: string | null; positionTitle: string; institution: string }) =>
  submitAttendance({ token: b.tokens[form], sessionId: b.sessions[session]!, entryId: entry ? b.entries[entry]! : null, other: other ?? null, idempotencyKey: randomUUID(), signature: signatureDataUrl(seed++) });

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Pelatihan 2 hari: mapel sama beda slot, pengajar rangkap, sesi tanpa pengajar, sesi akan dibatalkan. */
async function training(forceOpen = true): Promise<Built> {
  return buildTraining({
    name: "Pelatihan Microsoft Office Lanjutan (Sintetis M6)",
    participants: [
      { key: "p1", name: "Peserta Sintetis Satu", nip: "000123", position: "Analis Sintetis", institution: "Instansi Fiktif A" },
      { key: "p2", name: "Peserta Sintetis Dua", nip: "12345678901234567890123456789012", institution: "Instansi Fiktif B" },
      { key: "p3", name: "Peserta Sintetis Tiga", institution: "Instansi Fiktif C" },
    ],
    teachers: [
      { key: "g1", name: "Pengajar Sintetis A", position: "Widyaiswara Sintetis" },
      { key: "g2", name: "Pengajar Sintetis B", position: "Praktisi Sintetis" },
    ],
    sessions: [
      { key: "s1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Excel Lanjutan", teachers: ["g2", "g1"] },
      { key: "s3", date: "2026-12-07", start: "13:00", end: "15:15", title: "Sesi Tanpa Pengajar" },
      { key: "s4", date: "2026-12-08", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s5", date: "2026-12-08", start: "13:00", end: "14:00", title: "Sesi Akan Dibatalkan", teachers: ["g2"] },
    ],
    forceOpen,
  });
}

beforeAll(async () => {
  await wipeAll();
});
beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().$disconnect();
});

describe("PDF peserta pelatihan", () => {
  it("satu bagian per sesi aktif (urut tanggal/jam), mapel sama beda slot terpisah, sesi batal dikecualikan, peserta tambahan tercantum, TTD = catatan tepat", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    await sign(b, "PESERTA", "p1", "s4");
    await sign(b, "PESERTA", "p3", "s1");
    const a = await getActivity(b.id);
    await cancelSession(b.id, b.sessions.s5!, (await db().session.findUniqueOrThrow({ where: { id: b.sessions.s5! } })).version, "Batal uji sintetis", actor);
    // Peserta tambahan setelah publikasi → tercantum di SEMUA sesi termasuk lampau (TTD kosong).
    const late = await addManual(b.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Sintetis", nip: null, positionTitle: "Praktisi", institution: "Instansi Fiktif D", rank: null }, actor);
    expect(a.status).toBe("DIPUBLIKASIKAN");

    const loaded = await loadDocumentSnapshot(b.id, "PESERTA");
    const built = buildOperationalDocument(loaded.snapshot, "portrait");
    expect(built.model.sections.map((s) => s.key)).toEqual([b.sessions.s1, b.sessions.s2, b.sessions.s3, b.sessions.s4]);
    for (const s of built.model.sections) {
      expect(s.rows).toHaveLength(4);
      expect(s.rows.map((r) => r.no)).toEqual([1, 2, 3, 4]);
      expect(s.identity.map((x) => x.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal", "Waktu", "Mata Pelatihan"]);
      expect(s.identity[0]!.value).toBe("Peserta Pelatihan Microsoft Office Lanjutan (Sintetis M6)");
      expect(s.rows.some((r) => r.cells.nama === "Peserta Tambahan Sintetis")).toBe(true);
    }
    const s1 = built.model.sections[0]!;
    expect(s1.identity[2]!.value).toBe("Senin, 7 Desember 2026");
    expect(s1.identity[3]!.value).toBe("08:00 - 10:15");
    expect(built.model.sections[3]!.identity[4]!.value).toBe("Microsoft Word Lanjutan");
    // TTD: hanya catatan aktif yang cocok (sesi × entri); byte PNG = byte tersimpan catatan itu.
    expect(built.signatures).toBe(3);
    const recs = await db().attendanceRecord.findMany({ where: { activityId: b.id, formType: "PESERTA" }, include: { signature: { select: { sha256: true } } } });
    for (const s of built.model.sections) {
      for (const r of s.rows) {
        const entryId = loaded.snapshot.entries.find((e) => e.identity.name === r.cells.nama)!.id;
        const rec = recs.find((x) => x.sessionId === s.key && x.rosterEntryId === entryId);
        if (rec) {
          expect(r.signatureRef).toBeDefined();
          expect(sha(loaded.resources.get(r.signatureRef!)!)).toBe(rec.signature.sha256);
        } else expect(r.signatureRef).toBeUndefined();
      }
    }
    // NIP string utuh (nol di depan, 32 digit) — tanpa pemotongan.
    const nips = s1.rows.map((r) => r.cells.nip);
    expect(nips).toContain("000123");
    expect(nips).toContain("12345678901234567890123456789012");
    expect(late.id).toBeTruthy();
  });

  it("konsistensi M5: baris = R, TTD roster = H, per sesi (uji silang AC-12 dengan monitoring & query independen)", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    await sign(b, "PESERTA", "p2", "s1");
    await sign(b, "PESERTA", "p2", "s2");
    const built = buildOperationalDocument((await loadDocumentSnapshot(b.id, "PESERTA")).snapshot, "portrait");
    const mon = await activityMonitoring(b.id, { formType: "PESERTA" });
    for (const t of built.tally) {
      const m = mon.sessions.find((s) => s.id === t.sessionId)!.metrics;
      expect([t.R, t.H, t.A]).toEqual([m.R, m.H, m.A]);
      expect(t.rows).toBe(m.R + m.A);
      expect(t.signatures).toBe(m.H + m.A);
      const indep = await db().attendanceRecord.count({ where: { sessionId: t.sessionId, formType: "PESERTA", status: "ACTIVE" } });
      expect(t.signatures).toBe(indep);
    }
  });

  it("identitas baris bertanda tangan dari snapshot catatan; baris kosong dari snapshot roster (perubahan master tidak menulis ulang riwayat)", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    // Simulasi refresh roster (DEC-116) mengubah snapshot roster SETELAH penandatanganan (langsung di DB uji).
    await db().rosterEntry.update({ where: { id: b.entries.p1! }, data: { snapName: "Peserta Sintetis Satu (Nama Baru)", snapPositionTitle: "Jabatan Baru Sintetis" } });
    const built = buildOperationalDocument((await loadDocumentSnapshot(b.id, "PESERTA")).snapshot, "portrait");
    const s1 = built.model.sections.find((s) => s.key === b.sessions.s1)!;
    const s2 = built.model.sections.find((s) => s.key === b.sessions.s2)!;
    expect(s1.rows.find((r) => r.signatureRef)!.cells).toMatchObject({ nama: "Peserta Sintetis Satu", jabatan: "Analis Sintetis" });
    expect(s2.rows.some((r) => r.cells.nama === "Peserta Sintetis Satu (Nama Baru)" && !r.signatureRef)).toBe(true);
  });
});

describe("PDF pengajar pelatihan", () => {
  it("bagian per hari; satu baris per penugasan (pengajar rangkap tidak digabung), urut jadwal → posisi; sesi tanpa pengajar tanpa baris palsu", async () => {
    const b = await training();
    await sign(b, "PENGAJAR", "g1", "s1");
    await sign(b, "PENGAJAR", "g1", "s2");
    const loaded = await loadDocumentSnapshot(b.id, "PENGAJAR");
    const built = buildOperationalDocument(loaded.snapshot, "landscape");
    expect(built.model.sections.map((s) => s.key)).toEqual(["2026-12-07", "2026-12-08"]);
    const d1 = built.model.sections[0]!;
    expect(d1.identity.map((x) => x.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal"]);
    expect(d1.identity[0]!.value).toBe("Pengajar Pelatihan Microsoft Office Lanjutan (Sintetis M6)");
    expect(d1.rows.map((r) => [r.cells.nama, r.cells.mapel, r.cells.waktu, !!r.signatureRef])).toEqual([
      ["Pengajar Sintetis A", "Microsoft Word Lanjutan", "08:00 - 10:15", true],
      ["Pengajar Sintetis B", "Microsoft Excel Lanjutan", "10:30 - 12:00", false],
      ["Pengajar Sintetis A", "Microsoft Excel Lanjutan", "10:30 - 12:00", true],
    ]);
    // TTD sesi 1 dan sesi 2 milik catatan berbeda (tidak dipakai ulang lintas sesi).
    const refs = d1.rows.filter((r) => r.signatureRef).map((r) => sha(loaded.resources.get(r.signatureRef!)!));
    expect(new Set(refs).size).toBe(2);
    expect(built.model.sections[1]!.rows.map((r) => r.cells.mapel)).toEqual(["Microsoft Word Lanjutan", "Sesi Akan Dibatalkan"]);
    const mon = await activityMonitoring(b.id, { formType: "PENGAJAR" });
    for (const t of built.tally) {
      const m = mon.sessions.find((s) => s.id === t.sessionId)!.metrics;
      expect([t.R, t.H]).toEqual([m.R, m.H]);
    }
    const cat = await documentCatalog(b.id);
    expect(cat.items.find((i) => i.kind === "PENGAJAR")).toMatchObject({ sections: 2, sessions: 5, unassignedSessions: 1, available: true });
    expect(cat.items.find((i) => i.kind === "PESERTA")).toMatchObject({ sections: 5, available: true });
  });

  it("tanpa penugasan sama sekali → DOCUMENT_UNAVAILABLE jujur (tidak ada PDF kosong)", async () => {
    const b = await buildTraining({ participants: [{ key: "p1", name: "Peserta Sintetis" }], teachers: [{ key: "g1", name: "Pengajar Sintetis" }], sessions: [{ key: "s1", date: "2026-12-07", start: "08:00", end: "09:00", title: "Mapel" }] });
    const cat = await documentCatalog(b.id);
    expect(cat.items.find((i) => i.kind === "PENGAJAR")).toMatchObject({ available: false, sections: 0 });
    expect(await code(import("@/modules/documents").then((m) => m.generateActivityDocument(b.id, "PENGAJAR", "portrait", actor)))).toBe("DOCUMENT_UNAVAILABLE");
  });
});

describe("PDF nonpelatihan", () => {
  it("SEKALI multi-hari: satu bagian dengan rentang tanggal; Lainnya setelah roster urut nama A–Z tanpa label", async () => {
    const b = await buildNonTraining({ start: "2026-12-07", end: "2026-12-09", mode: "SEKALI", participants: [{ key: "u1", name: "Zaki Terdaftar Sintetis" }, { key: "u2", name: "Abel Terdaftar Sintetis" }], allowOther: true, forceOpen: true });
    await sign(b, "UMUM", "u1", "d1");
    await sign(b, "UMUM", null, "d1", { name: "Yuni Tamu Sintetis", nip: null, positionTitle: "Tamu", institution: "Instansi Tamu" });
    await sign(b, "UMUM", null, "d1", { name: "Bayu Tamu Sintetis", nip: null, positionTitle: "Tamu", institution: "Instansi Tamu" });
    const built = buildOperationalDocument((await loadDocumentSnapshot(b.id, "UMUM")).snapshot, "portrait");
    expect(built.model.sections).toHaveLength(1);
    const s = built.model.sections[0]!;
    expect(s.identity.map((x) => x.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal", "Waktu"]);
    expect(s.identity[0]!.value).toBe("Rapat Koordinasi Sintetis");
    expect(s.identity[2]!.value).toBe("7 – 9 Desember 2026");
    const names = s.rows.map((r) => r.cells.nama);
    expect(names.slice(2)).toEqual(["Bayu Tamu Sintetis", "Yuni Tamu Sintetis"]);
    expect(JSON.stringify(s)).not.toMatch(/Lainnya/);
    const mon = await activityMonitoring(b.id, { formType: "UMUM" });
    const m = mon.sessions[0]!.metrics;
    expect([built.tally[0]!.R, built.tally[0]!.H, built.tally[0]!.A]).toEqual([m.R, m.H, m.A]);
    expect(built.tally[0]!.rows).toBe(m.R + m.A);
    expect(built.signatures).toBe(m.H + m.A);
  });

  it("HARIAN: bagian per hari; Lainnya hanya pada hari yang benar-benar diisi", async () => {
    const b = await buildNonTraining({ start: "2026-12-07", end: "2026-12-08", mode: "HARIAN", participants: [{ key: "u1", name: "Peserta Harian Sintetis" }], allowOther: true, forceOpen: true });
    await sign(b, "UMUM", null, "d2", { name: "Tamu Hari Kedua Sintetis", nip: null, positionTitle: "Tamu", institution: "Instansi Tamu" });
    const built = buildOperationalDocument((await loadDocumentSnapshot(b.id, "UMUM")).snapshot, "landscape");
    expect(built.model.sections).toHaveLength(2);
    expect(built.model.sections[0]!.rows.map((r) => r.cells.nama)).toEqual(["Peserta Harian Sintetis"]);
    expect(built.model.sections[1]!.rows.map((r) => r.cells.nama)).toEqual(["Peserta Harian Sintetis", "Tamu Hari Kedua Sintetis"]);
    expect(built.model.sections[0]!.identity[2]!.value).toBe("Senin, 7 Desember 2026");
  });
});

describe("ketersediaan, anomali, dan integritas", () => {
  it("draf → DOCUMENT_UNAVAILABLE; terhapus logis → NOT_FOUND; jenis salah → VALIDATION_FAILED", async () => {
    const draft = await buildTraining({ participants: [{ key: "p1", name: "P" }], teachers: [], sessions: [{ key: "s1", date: "2026-12-07", start: "08:00", end: "09:00", title: "M" }], publish: false });
    expect(await code(loadDocumentSnapshot(draft.id, "PESERTA"))).toBe("DOCUMENT_UNAVAILABLE");
    const pub = await buildNonTraining({ start: "2026-12-07", end: "2026-12-07", mode: "SEKALI", participants: [{ key: "u1", name: "U" }] });
    expect(await code(loadDocumentSnapshot(pub.id, "PESERTA"))).toBe("VALIDATION_FAILED");
    await deleteActivity(pub.id, (await getActivity(pub.id)).version, "Uji hapus logis sintetis", "HAPUS", actor);
    expect(await code(loadDocumentSnapshot(pub.id, "UMUM"))).toBe("NOT_FOUND");
    expect(await code(documentCatalog(pub.id))).toBe("NOT_FOUND");
    const center = await documentCenter({});
    expect(center.items.map((i) => i.id)).not.toContain(pub.id);
    expect(center.items.map((i) => i.id)).not.toContain(draft.id);
  });

  it("catatan aktif pada sesi dibatalkan / konflik jadwal snapshot → DOCUMENT_INCONSISTENT (bukti tidak disembunyikan)", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    // Anomali disuntik langsung di DB uji (layanan menolak membatalkan/menggeser sesi bercatatan).
    await db().session.update({ where: { id: b.sessions.s1! }, data: { status: "CANCELLED", cancelReason: "anomali uji" } });
    expect(await code(import("@/modules/documents").then((m) => m.generateActivityDocument(b.id, "PESERTA", "portrait", actor)))).toBe("DOCUMENT_INCONSISTENT");
    await db().session.update({ where: { id: b.sessions.s1! }, data: { status: "ACTIVE", cancelReason: null, startTime: "08:05" } });
    expect(await code(import("@/modules/documents").then((m) => m.generateActivityDocument(b.id, "PESERTA", "portrait", actor)))).toBe("DOCUMENT_INCONSISTENT");
    const audits = await db().auditLog.findMany({ where: { activityId: b.id, action: "document.download_failed" } });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(/Peserta Sintetis|000123/);
  });

  it("PNG/catatan rusak → DOCUMENT_INCONSISTENT (tidak pernah jadi sel kosong)", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    const rec = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: b.id } });
    await db().$executeRawUnsafe('ALTER TABLE "attendance_signature" DISABLE TRIGGER "attendance_signature_append_only"');
    try {
      await db().$executeRaw`UPDATE "attendance_signature" SET "png" = overlay("png" placing '\\x01'::bytea from 60 for 1) WHERE "id" = ${rec.signatureId}::uuid`;
    } finally {
      await db().$executeRawUnsafe('ALTER TABLE "attendance_signature" ENABLE TRIGGER "attendance_signature_append_only"');
    }
    expect(await code(loadDocumentSnapshot(b.id, "PESERTA"))).toBe("DOCUMENT_INCONSISTENT");
  });

  it("snapshot konsisten saat tanda tangan masuk bersamaan; unduhan berikutnya mencerminkan perubahan", async () => {
    const b = await training();
    const snaps = await Promise.all([
      loadDocumentSnapshot(b.id, "PESERTA"),
      sign(b, "PESERTA", "p1", "s1"),
      loadDocumentSnapshot(b.id, "PESERTA"),
      sign(b, "PESERTA", "p2", "s1"),
      loadDocumentSnapshot(b.id, "PESERTA"),
    ]);
    for (const s of [snaps[0], snaps[2], snaps[4]] as Array<Awaited<ReturnType<typeof loadDocumentSnapshot>>>) {
      const built = buildOperationalDocument(s.snapshot, "portrait");
      // Setiap catatan dalam snapshot memiliki tepat satu sumber PNG dan satu baris bertanda tangan.
      expect(built.signatures).toBe(s.snapshot.records.length);
      expect(s.resources.size).toBe(s.snapshot.records.length);
    }
    const after = buildOperationalDocument((await loadDocumentSnapshot(b.id, "PESERTA")).snapshot, "portrait");
    expect(after.signatures).toBe(2);
  });
});

describe("route unduh & pusat dokumen", () => {
  const USER = "admin_uji_m6";
  const PASS = `uji-${randomUUID()}-Sintetis`;
  let token = "";
  let csrf = "";
  const base = process.env.APP_BASE_URL ?? "http://localhost:3100";

  beforeEach(async () => {
    await db().adminSession.deleteMany({});
    await db().adminAccount.deleteMany({});
    await setAdminCredentials(USER, PASS);
    const r = await login({ username: USER, password: PASS }, { ip: "10.9.9.9", userAgent: "vitest", requestId: "m6" });
    token = r.token;
    csrf = csrfTokenFor(token);
  });

  const req = (url: string, init: RequestInit & { auth?: boolean; withCsrf?: boolean } = {}) => {
    const headers = new Headers(init.headers);
    if (init.auth !== false) headers.set("cookie", `${sessionCookieName()}=${encodeURIComponent(token)}`);
    if (init.withCsrf !== false) headers.set("x-csrf-token", csrf);
    headers.set("origin", new URL(base).origin);
    headers.set("content-type", "application/json");
    return new Request(new URL(url, base), { ...init, headers });
  };
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

  it("401 tanpa sesi, 403 tanpa CSRF, 400 parameter di luar allowlist, 404 kegiatan tidak dikenal; sukses = PDF attachment no-store", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    const body = JSON.stringify({ kind: "PESERTA", orientation: "landscape" });
    expect((await downloadPOST(req(`/api/admin/activities/${b.id}/documents`, { method: "POST", body, auth: false }), ctx(b.id))).status).toBe(401);
    expect((await downloadPOST(req(`/api/admin/activities/${b.id}/documents`, { method: "POST", body, withCsrf: false }), ctx(b.id))).status).toBe(403);
    expect((await downloadPOST(req(`/api/admin/activities/${b.id}/documents`, { method: "POST", body: JSON.stringify({ kind: "PESERTA", html: "<b>x</b>" }) }), ctx(b.id))).status).toBe(400);
    expect((await downloadPOST(req(`/api/admin/activities/${randomUUID()}/documents`, { method: "POST", body }), ctx(randomUUID()))).status).toBe(404);
    const res = await downloadPOST(req(`/api/admin/activities/${b.id}/documents`, { method: "POST", body }), ctx(b.id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    const cd = res.headers.get("content-disposition")!;
    expect(cd).toMatch(/^attachment; filename="Daftar-Hadir-Peserta_Pelatihan-Microsoft-Office-Lanjutan-Sintetis-M6_2026-12-07_A4-Landscape\.pdf"/);
    expect(cd).not.toMatch(/Peserta Sintetis|000123/);
    const pdf = Buffer.from(await res.arrayBuffer());
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // MediaBox A4 landscape (842 × 595 pt).
    expect(pdf.toString("latin1")).toMatch(/\/MediaBox \[0 0 841\.9\d* 594\.9\d*\]/);
    const audit = await db().auditLog.findFirstOrThrow({ where: { activityId: b.id, action: "document.download" } });
    expect(audit.changes).toMatchObject({ kind: "PESERTA", orientation: "landscape", sections: 5, signatures: 1 });
    expect(JSON.stringify(audit, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(/Peserta Sintetis|000123|png/i);
    // Katalog (GET) tanpa PII.
    const cat = await catalogGET(req(`/api/admin/activities/${b.id}/documents`), ctx(b.id));
    expect(cat.status).toBe(200);
    expect(await cat.text()).not.toMatch(/Peserta Sintetis|000123/);
  }, 120_000);

  it("pusat dokumen: filter & paginasi, hanya terpublikasi/final yang hidup", async () => {
    const t = await training();
    const n = await buildNonTraining({ name: "FGD Koordinasi Sintetis", start: "2026-12-10", end: "2026-12-11", mode: "HARIAN", participants: [{ key: "u1", name: "U" }] });
    let r = await centerGET(req("/api/admin/documents?q=FGD"));
    let j = (await r.json()) as { items: Array<{ id: string; days: number; sessions: number; mode: string }>; total: number };
    expect(j.items.map((i) => i.id)).toEqual([n.id]);
    expect(j.items[0]).toMatchObject({ days: 2, sessions: 2, mode: "HARIAN" });
    r = await centerGET(req("/api/admin/documents?kategori=PELATIHAN"));
    j = (await r.json()) as typeof j;
    expect(j.items.map((i) => i.id)).toEqual([t.id]);
    expect((await centerGET(req("/api/admin/documents?status=XYZ"))).status).toBe(400);
    expect((await centerGET(req("/api/admin/documents", { auth: false }))).status).toBe(401);
  });

  it("nama berkas aman header: tanpa karakter khusus/identitas; fallback ID pendek", () => {
    expect(documentFileName("UMUM", 'Rapat "A"\r\nX-Evil: 1 / Ü', "2026-12-07", "portrait", randomUUID())).toBe("Daftar-Hadir-Kegiatan_Rapat-A-X-Evil-1-U_2026-12-07_A4-Portrait.pdf");
    expect(documentFileName("PENGAJAR", "###", null, "landscape", "0192f0aa-0000-7000-8000-000000000000")).toBe("Daftar-Hadir-Pengajar_Kegiatan-0192f0aa_A4-Landscape.pdf");
  });
});

describe("tambahan sesi setelah publikasi", () => {
  it("sesi baru setelah publikasi ikut tercetak (belum dibuka = TTD kosong)", async () => {
    const b = await training(false);
    await createSession(b.id, { input: { date: "2026-12-08", start: "15:00", end: "16:00", title: "Sesi Baru Sintetis" }, confirmWarnings: true, teacherEntryIds: [b.entries.g1!], reason: "Tambahan sesi uji" }, actor);
    await setGatePolicy(b.id, b.sessions.s1!, b.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji" }, actor);
    const built = buildOperationalDocument((await loadDocumentSnapshot(b.id, "PESERTA")).snapshot, "portrait");
    expect(built.model.sections).toHaveLength(6);
    expect(built.signatures).toBe(0);
  });
});

describe("renderer: timeout, pembatalan, pelepasan sumber daya", () => {
  it("timeout & abort menghasilkan galat eksplisit; slot renderer dilepas (tanpa berkas sementara)", async () => {
    const r = await import("@/modules/documents/infrastructure/chromium-renderer");
    const html = `<!doctype html><html><body>${"<p>baris</p>".repeat(20_000)}</body></html>`;
    await expect(r.renderPdf(html, { orientation: "portrait", timeoutMs: 1 })).rejects.toBeInstanceOf(r.RenderAbortedError);
    expect(r.rendererStats()).toEqual({ active: 0, queued: 0 });
    const ac = new AbortController();
    const p = r.renderPdf(html, { orientation: "portrait", signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toBeInstanceOf(r.RenderAbortedError);
    expect(r.rendererStats()).toEqual({ active: 0, queued: 0 });
    // Render normal tetap berfungsi setelahnya.
    const ok = await r.renderPdf("<!doctype html><html><body><p>ok</p></body></html>", { orientation: "landscape" });
    expect(ok.pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(r.rendererStats()).toEqual({ active: 0, queued: 0 });
  }, 60_000);
});

describe("RSK-68: render bertahap per bagian + merge", () => {
  it("potongan >1 digabung berurutan (halaman = jumlah bagian; DAFTAR HADIR per bagian); dibatalkan → galat, tanpa dokumen parsial; slot dilepas", async () => {
    const b = await training();
    await sign(b, "PESERTA", "p1", "s1");
    await sign(b, "PESERTA", "p2", "s4");
    const docs = await import("@/modules/documents");
    const one = await docs.generateActivityDocument(b.id, "PESERTA", "portrait", actor);
    const many = await docs.generateActivityDocument(b.id, "PESERTA", "portrait", actor, undefined, { chunkRows: 3 });
    expect(one.meta.chunks).toBe(1);
    expect(many.meta.chunks).toBe(5);
    expect(many.meta.pages).toBe(one.meta.pages);
    const { PDFDocument } = await import("pdf-lib");
    const merged = await PDFDocument.load(many.pdf);
    expect(merged.getPageCount()).toBe(5);
    for (const p of merged.getPages()) expect([Math.round(p.getWidth()), Math.round(p.getHeight())]).toEqual([595, 842]);
    const ac = new AbortController();
    const pr = docs.generateActivityDocument(b.id, "PESERTA", "landscape", actor, ac.signal, { chunkRows: 3 });
    ac.abort();
    expect(await code(pr)).toBe("PDF_RENDER_FAILED");
    const r = await import("@/modules/documents/infrastructure/chromium-renderer");
    await new Promise((res) => setTimeout(res, 500));
    expect(r.rendererStats()).toEqual({ active: 0, queued: 0 });
    const audits = await db().auditLog.findMany({ where: { activityId: b.id }, select: { action: true } });
    expect(audits.filter((a) => a.action === "document.download")).toHaveLength(2);
    expect(audits.filter((a) => a.action === "document.download_failed")).toHaveLength(1);
  }, 120_000);
});
