/**
 * Integrasi M8 Closeout §4 — Hapus Terpilih / Hapus Semua Riwayat Aktivitas (penghapusan LOGIS dari tampilan). DATA SINTETIS.
 *  - audit_log asli identik byte (checksum) sebelum/sesudah; tidak ada UPDATE/DELETE; trigger append-only tetap.
 *  - Jurnal pembersihan & penanda tersembunyi append-only (trigger); peristiwa terlindungi ditolak trigger DB.
 *  - Cakupan: terpilih (lintas halaman), hasil filter (cutoff), semua (cutoff); aktivitas baru setelah pratinjau tetap tampil.
 *  - Idempotensi requestKey, konkurensi antar-admin, pilihan basi/ID tidak ada/campuran, daftar kosong.
 *  - API: sesi + CSRF wajib, skema ketat, no-store; respons tanpa rahasia. Volume besar sintetis.
 *  - Dashboard/Monitoring/kegiatan/dokumen tidak terdampak.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAudit } from "@/modules/audit";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { activityLog, cleanupActivityLog, previewActivityLogCleanup } from "@/modules/governance";
import { dashboardOverview } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { GET as logGET, POST as logPOST } from "@/app/api/admin/riwayat/route";

const SID = "33333333-3333-4333-8333-333333333333";
const actor = { sessionId: SID, requestId: null };
const base = process.env.APP_BASE_URL ?? "http://localhost:3100";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    const e = err as { message?: string; cause?: { message?: string } };
    return `DB:${e.message ?? ""}${e.cause?.message ?? ""}`;
  }
  return "OK";
}

async function auditChecksum(): Promise<{ n: number; sha: string }> {
  const rows = await db().$queryRaw<Array<{ n: bigint; sha: string | null }>>`
    SELECT count(*)::bigint AS n,
      encode(sha256(convert_to(coalesce(string_agg(
        concat_ws('|', id, occurred_at, actor_session_id, actor_kind, action, entity_type, entity_id, activity_id, reason, changes::text, request_id), E'\\n' ORDER BY id), ''), 'UTF8')), 'hex') AS sha
    FROM audit_log`;
  return { n: Number(rows[0]!.n), sha: rows[0]!.sha ?? "" };
}

async function emit(action: string, n = 1, extra: { reason?: string } = {}) {
  for (let i = 0; i < n; i++) await recordAudit({ actorKind: "ADMIN", actorSessionId: SID, action, entityType: "activity", ...extra });
}

const stable = (o: unknown) => JSON.stringify(o, (k, v) => (k === "asOf" || k === "now" || k === "generatedAt" ? undefined : v));

beforeAll(async () => {
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
});
afterAll(async () => {
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().$disconnect();
});

describe("M8 Closeout — Riwayat Aktivitas: penghapusan dari tampilan", () => {
  it("Hapus Terpilih: hanya entri terpilih (lintas halaman) yang hilang dari daftar; audit_log asli identik; jurnal + audit tindakan tercatat", async () => {
    await emit("activity.publish", 30);
    const before = await auditChecksum();
    const p1 = await activityLog({ page: 1 });
    const p2 = await activityLog({ page: 2 });
    const pick = [p1.rows[0]!.id, p1.rows[3]!.id, p2.rows[1]!.id];
    const prev = await previewActivityLogCleanup({ scope: "SELECTED", ids: pick });
    expect(prev).toMatchObject({ scope: "SELECTED", count: 3, protectedCount: 0, requested: 3 });
    const total0 = p1.total;
    const r = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Entri percobaan", target: { scope: "SELECTED", ids: pick }, cutoffId: null, expected: 3 }, actor);
    expect(r).toMatchObject({ hidden: 3, replayed: false });
    const after = await activityLog({});
    expect(after.total).toBe(total0 - 3);
    const visible = new Set((await db().auditLog.findMany({ where: { hidden: { is: null } }, select: { id: true } })).map((x) => String(x.id)));
    for (const id of pick) expect(visible.has(id)).toBe(false);
    // Audit asli tidak berubah: baris lama identik; hanya SATU baris baru (catatan tindakan pembersihan, terlindungi).
    const now = await auditChecksum();
    expect(now.n).toBe(before.n + 1);
    const oldRows = await db().$queryRaw<Array<{ sha: string }>>`
      SELECT encode(sha256(convert_to(string_agg(concat_ws('|', id, occurred_at, actor_session_id, actor_kind, action, entity_type, entity_id, activity_id, reason, changes::text, request_id), E'\\n' ORDER BY id), 'UTF8')), 'hex') AS sha
      FROM audit_log WHERE id <= ${BigInt(p1.rows[0]!.id)}`;
    expect(oldRows[0]!.sha).toBe(before.sha);
    const j = await db().activityLogCleanup.findUnique({ where: { id: r.cleanupId } });
    expect(j).toMatchObject({ scope: "SELECTED", reason: "Entri percobaan", hiddenCount: 3, actorSessionId: SID });
    const act = await db().auditLog.findFirst({ where: { action: "activity_log.cleanup", entityId: r.cleanupId } });
    expect(act?.changes).toEqual({ scope: "SELECTED", hidden: 3 });
    // Catatan pembersihan tidak tampil di daftar operasional, tetapi ada di penelusuran lengkap bersama entri tersembunyi.
    expect((await activityLog({})).rows.some((x) => x.label.startsWith("Riwayat dibersihkan"))).toBe(false);
    const trace = await activityLog({ trace: true });
    expect(trace.total).toBe(now.n - (await db().auditLog.count({ where: { actorKind: "PUBLIC" } })));
    expect(trace.rows.find((x) => x.id === pick[0])?.hiddenAt).toBeTruthy();
  });

  it("idempoten per requestKey; ID tidak ada/sudah tersembunyi dilewati; pilihan kosong/tidak valid ditolak", async () => {
    await emit("activity.gate.set", 4);
    const ids = (await activityLog({})).rows.slice(0, 2).map((x) => x.id);
    const key = randomUUID();
    const a = await cleanupActivityLog({ requestKey: key, reason: "Rapikan", target: { scope: "SELECTED", ids }, cutoffId: null, expected: 2 }, actor);
    const b = await cleanupActivityLog({ requestKey: key, reason: "Rapikan", target: { scope: "SELECTED", ids }, cutoffId: null, expected: 2 }, actor);
    expect(b).toEqual({ ...a, replayed: true });
    expect(await db().activityLogCleanup.count({ where: { requestKey: key } })).toBe(1);
    // Basi (sudah disembunyikan) + tidak ada + campuran → hanya yang masih memenuhi syarat.
    const fresh = (await activityLog({})).rows[0]!.id;
    const mixed = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Campuran", target: { scope: "SELECTED", ids: [...ids, "999999999999", fresh] }, cutoffId: null, expected: 4 }, actor);
    expect(mixed.hidden).toBe(1);
    expect(await code(cleanupActivityLog({ requestKey: randomUUID(), reason: "Kosong", target: { scope: "SELECTED", ids: [] }, cutoffId: null, expected: 0 }, actor))).toBe("VALIDATION_FAILED");
    expect(await code(cleanupActivityLog({ requestKey: randomUUID(), reason: "Buruk", target: { scope: "SELECTED", ids: ["1; DROP TABLE"] }, cutoffId: null, expected: 1 }, actor))).toBe("VALIDATION_FAILED");
    expect(await code(cleanupActivityLog({ requestKey: randomUUID(), reason: "  ", target: { scope: "SELECTED", ids: [fresh] }, cutoffId: null, expected: 1 }, actor))).toBe("VALIDATION_FAILED");
  });

  it("peristiwa terlindungi tidak dapat disembunyikan (aplikasi & trigger DB); jurnal & penanda append-only", async () => {
    await emit("archive.integrity_failed");
    await emit("retention.hold.place", 1, { reason: "Penahanan sintetis" });
    const prot = await db().auditLog.findMany({ where: { action: { in: ["archive.integrity_failed", "retention.hold.place"] } }, select: { id: true } });
    const p = await previewActivityLogCleanup({ scope: "SELECTED", ids: prot.map((x) => String(x.id)) });
    expect(p).toMatchObject({ count: 0, protectedCount: prot.length }); // termasuk peristiwa terlindungi dari berkas uji lain
    expect(prot.length).toBeGreaterThanOrEqual(2);
    const r = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Coba lindungi", target: { scope: "SELECTED", ids: prot.map((x) => String(x.id)) }, cutoffId: null, expected: 0 }, actor);
    expect(r.hidden).toBe(0);
    const rows = (await activityLog({})).rows;
    expect(rows.filter((x) => x.protected).length).toBeGreaterThanOrEqual(2);
    // Langsung ke DB: trigger menolak menyembunyikan peristiwa terlindungi & catatan pembersihan.
    const cl = await db().activityLogCleanup.findFirstOrThrow({ select: { id: true } });
    const cleanAct = await db().auditLog.findFirstOrThrow({ where: { action: "activity_log.cleanup" }, select: { id: true } });
    for (const id of [prot[0]!.id, cleanAct.id]) expect(await code(db().activityLogHidden.create({ data: { auditLogId: id, cleanupId: cl.id } }))).toMatch(/terlindungi/);
    // Append-only: UPDATE/DELETE/TRUNCATE ditolak.
    expect(await code(db().$executeRawUnsafe(`UPDATE "activity_log_cleanup" SET "reason" = 'ubah' WHERE "id" = '${cl.id}'`))).toMatch(/append-only/);
    expect(await code(db().$executeRawUnsafe(`DELETE FROM "activity_log_hidden"`))).toMatch(/append-only/);
    expect(await code(db().$executeRawUnsafe(`TRUNCATE "activity_log_cleanup" CASCADE`))).toMatch(/append-only/);
    expect(await code(db().$executeRawUnsafe(`DELETE FROM "audit_log" WHERE "id" = ${prot[0]!.id}`))).toMatch(/append-only/);
  });

  it("Hapus Hasil Filter memakai cutoff: aktivitas baru setelah pratinjau tetap tampil; Hapus Semua lintas halaman, melampaui filter", async () => {
    await emit("auth.login", 12);
    await emit("activity.publish", 3);
    const prev = await previewActivityLogCleanup({ scope: "FILTER", filter: { group: "AKSES" } });
    expect(prev.count).toBeGreaterThanOrEqual(12);
    await emit("auth.logout", 2); // tercatat SETELAH pratinjau
    const r = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Bersihkan akses", target: { scope: "FILTER", filter: { group: "AKSES" } }, cutoffId: prev.cutoffId, expected: prev.count }, actor);
    expect(r.hidden).toBe(prev.count);
    const akses = await activityLog({ group: "AKSES" });
    expect(akses.rows.map((x) => x.label)).toEqual(["Keluar", "Keluar"]);
    expect((await activityLog({ group: "KEGIATAN" })).total).toBeGreaterThanOrEqual(3); // di luar filter tidak tersentuh

    const allPrev = await previewActivityLogCleanup({ scope: "ALL" });
    expect(allPrev.count).toBe((await activityLog({})).eligibleAll);
    expect(allPrev.count).toBeGreaterThan(25); // lintas halaman
    await emit("activity.publish", 1); // baru setelah pratinjau
    const all1 = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Hapus semua", target: { scope: "ALL" }, cutoffId: allPrev.cutoffId, expected: allPrev.count }, actor);
    expect(all1.hidden).toBe(allPrev.count);
    const left = await activityLog({});
    expect(left.rows.filter((x) => !x.protected).map((x) => x.label)).toEqual(["Kegiatan dipublikasikan"]);
    expect(left.lastCleanupAt).toBeTruthy();
    // Hapus semua pada daftar yang (hampir) kosong.
    await cleanupActivityLog({ requestKey: randomUUID(), reason: "Sisa", target: { scope: "ALL" }, cutoffId: (await previewActivityLogCleanup({ scope: "ALL" })).cutoffId ?? "1", expected: 1 }, actor);
    const empty = await previewActivityLogCleanup({ scope: "ALL" });
    expect(empty.count).toBe(0);
    const z = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Kosong", target: { scope: "ALL" }, cutoffId: "1", expected: 0 }, actor);
    expect(z.hidden).toBe(0);
    // Aktivitas berikutnya muncul normal.
    await emit("activity.reopen");
    expect((await activityLog({})).rows.some((x) => x.label === "Kegiatan dibuka kembali")).toBe(true);
  });

  it("konkurensi: dua admin membersihkan bersamaan → tanpa duplikasi penanda; pratinjau basi dengan entri lebih banyak ≤ cutoff → 409", async () => {
    await emit("activity.publish", 20);
    const p = await previewActivityLogCleanup({ scope: "ALL" });
    const [a, b] = await Promise.all([
      cleanupActivityLog({ requestKey: randomUUID(), reason: "Admin A", target: { scope: "ALL" }, cutoffId: p.cutoffId, expected: p.count }, actor),
      cleanupActivityLog({ requestKey: randomUUID(), reason: "Admin B", target: { scope: "ALL" }, cutoffId: p.cutoffId, expected: p.count }, { sessionId: "44444444-4444-4444-8444-444444444444", requestId: null }),
    ]);
    expect(a.hidden + b.hidden).toBe(p.count);
    expect(Math.min(a.hidden, b.hidden)).toBe(0);
    // Pratinjau dengan "expected" lebih kecil dari kenyataan (mis. catatan terlambat commit ≤ cutoff) ditolak.
    await emit("activity.publish", 5);
    const q = await previewActivityLogCleanup({ scope: "ALL" });
    expect(await code(cleanupActivityLog({ requestKey: randomUUID(), reason: "Basi", target: { scope: "ALL" }, cutoffId: q.cutoffId, expected: q.count - 1 }, actor))).toBe("VERSION_CONFLICT");
  });

  it("API: tanpa sesi 401, tanpa CSRF 403, skema ketat 400, sukses no-store; respons tanpa rahasia; GET lengkap=1", async () => {
    const USER = "admin_uji_m8c";
    const PASS = `uji-${randomUUID()}-Sintetis`;
    await setAdminCredentials(USER, PASS);
    const s = await login({ username: USER, password: PASS }, { ip: "10.9.9.28", userAgent: "vitest", requestId: "m8c" });
    const call = (body: unknown, opts: { csrf?: boolean; cookie?: boolean } = {}) => {
      const headers = new Headers({ origin: new URL(base).origin, "content-type": "application/json" });
      if (opts.cookie !== false) headers.set("cookie", `${sessionCookieName()}=${encodeURIComponent(s.token)}`);
      if (opts.csrf !== false) headers.set("x-csrf-token", csrfTokenFor(s.token));
      return logPOST(new Request(new URL("/api/admin/riwayat", base), { method: "POST", headers, body: JSON.stringify(body) }));
    };
    await emit("activity.publish", 3);
    expect((await call({ action: "preview", target: { scope: "ALL" } }, { cookie: false })).status).toBe(401);
    expect((await call({ action: "preview", target: { scope: "ALL" } }, { csrf: false })).status).toBe(403);
    expect((await call({ action: "preview", target: { scope: "ALL" }, extra: 1 })).status).toBe(400);
    expect((await call({ action: "cleanup", requestKey: "x", reason: "abc", target: { scope: "ALL" }, cutoffId: "1", expected: 0 })).status).toBe(400);
    const pr = await call({ action: "preview", target: { scope: "ALL" } });
    expect(pr.status).toBe(200);
    const plan = (await pr.json()) as { count: number; cutoffId: string };
    const ok = await call({ action: "cleanup", requestKey: randomUUID(), reason: "Lewat API", target: { scope: "ALL" }, cutoffId: plan.cutoffId, expected: plan.count });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control") ?? "").toMatch(/no-store/);
    const txt = await ok.text();
    expect(txt).not.toMatch(/token|password|cookie|csrf/i);
    const g = await logGET(new Request(new URL("/api/admin/riwayat?lengkap=1", base), { headers: new Headers({ cookie: `${sessionCookieName()}=${encodeURIComponent(s.token)}` }) }));
    expect(g.status).toBe(200);
    const tr = (await g.json()) as { trace: boolean; rows: Array<{ hiddenAt: string | null }> };
    expect(tr.trace).toBe(true);
    expect(tr.rows.some((x) => x.hiddenAt)).toBe(true);
  });

  it("volume besar sintetis (20.000 entri): Hapus Semua dalam satu transaksi; daftar & penghitungan tetap cepat; Dashboard tidak berubah", async () => {
    const dash0 = stable(await dashboardOverview());
    await db().$executeRawUnsafe(`INSERT INTO "audit_log" ("actor_kind", "action", "actor_session_id", "entity_type") SELECT 'ADMIN', 'activity.publish', '${SID}', 'activity' FROM generate_series(1, 20000)`);
    const t0 = Date.now();
    const p = await previewActivityLogCleanup({ scope: "ALL" });
    expect(p.count).toBeGreaterThanOrEqual(20_000);
    const r = await cleanupActivityLog({ requestKey: randomUUID(), reason: "Volume besar", target: { scope: "ALL" }, cutoffId: p.cutoffId, expected: p.count }, actor);
    const ms = Date.now() - t0;
    expect(r.hidden).toBe(p.count);
    const t1 = Date.now();
    const page = await activityLog({ page: 1 });
    const listMs = Date.now() - t1;
    expect(page.rows.every((x) => x.protected)).toBe(true);
    expect(ms).toBeLessThan(60_000);
    expect(listMs).toBeLessThan(5_000);
    expect(stable(await dashboardOverview())).toBe(dash0);
    console.warn(`[m8c] volume ${p.count} entri: pembersihan ${ms} ms, daftar ${listMs} ms`);
    expect(createHash).toBeTypeOf("function");
  }, 120_000);
});
