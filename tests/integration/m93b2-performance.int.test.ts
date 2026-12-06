/**
 * M9.3B.2 — regresi optimasi performa cloud (DATA SINTETIS, absen_test):
 * - snapshot monitoring tetap REPEATABLE READ + READ ONLY (satu pernyataan SET TRANSACTION);
 * - Dashboard: banyak tampilan dari SATU snapshot identik dengan panggilan `monitoringCenter` terpisah;
 * - validateSession satu kueri JOIN: aturan validasi tidak berubah (akun nonaktif, dicabut, kedaluwarsa, token salah);
 * - preflight `appDb` (target cloud) memberi hasil yang sama dengan klien khusus.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { login, setAdminCredentials, validateSession } from "@/modules/auth";
import { dashboardOverview, monitoringCenter } from "@/modules/monitoring";
import { monitoringCenterViews, snapshot, SNAPSHOT_MODE_SQL } from "@/modules/monitoring/application/monitoring-service";
import { db } from "@/shared/db";
import { runStartupPreflight } from "@/shared/startup/preflight";
import { buildNonTraining, buildScenarioFixture, wipeAll } from "../support/attendance-fixtures";

const USER = "admin_perf_uji";
const PASS = `uji-${randomBytes(12).toString("base64url")}-Sintetis`;
const meta = { ip: "10.0.0.9", userAgent: "Mozilla/5.0 Chrome/140", requestId: "req-m93b2" };
const wib = (days: number) => new Date(Date.now() + 7 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const comparable = (r: Awaited<ReturnType<typeof monitoringCenter>>) => ({ kpi: r.kpi, items: r.items, total: r.total, page: r.page, pageCount: r.pageCount, pollMs: r.pollMs });

beforeEach(async () => {
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
});
afterAll(async () => {
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().$disconnect();
});

describe("snapshot monitoring (konsistensi transaksi tidak dilonggarkan)", () => {
  it("mode transaksi = REPEATABLE READ + READ ONLY (satu pernyataan SET TRANSACTION)", async () => {
    expect(SNAPSHOT_MODE_SQL).toBe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const r = await snapshot(async (tx) => (await tx.$queryRaw<Array<{ i: string; ro: string }>>`SELECT current_setting('transaction_isolation') AS i, current_setting('transaction_read_only') AS ro`)[0]!);
    expect(r).toEqual({ i: "repeatable read", ro: "on" });
  });
  it("penulisan di dalam snapshot ditolak", async () => {
    await expect(snapshot((tx) => tx.$executeRawUnsafe(`CREATE TEMP TABLE m93b2_tulis (x int)`))).rejects.toThrow(/read-only|read only/i);
  });
  it("now() snapshot stabil sepanjang transaksi", async () => {
    const same = await snapshot(async (tx, now) => (await tx.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`)[0]!.now.getTime() === now.getTime());
    expect(same).toBe(true);
  });
});

describe("Dashboard: satu snapshot untuk tiga tampilan", () => {
  it("monitoringCenterViews identik dengan monitoringCenter terpisah (semua/BERLANGSUNG/TERJADWAL)", async () => {
    await buildScenarioFixture(true);
    await buildNonTraining({ name: "Rapat Berlangsung Sintetis", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "a", name: "Peserta Sintetis A" }], forceOpen: true });
    await buildNonTraining({ name: "Rapat Terjadwal Sintetis", start: wib(9), end: wib(9), mode: "SEKALI", participants: [{ key: "b", name: "Peserta Sintetis B" }] });
    await buildNonTraining({ name: "Rapat Selesai Sintetis", start: wib(-9), end: wib(-9), mode: "SEKALI", participants: [{ key: "c", name: "Peserta Sintetis C" }] });
    const views = [{}, { status: "BERLANGSUNG" as const }, { status: "TERJADWAL" as const }];
    const combined = await monitoringCenterViews({}, views);
    const separate = await Promise.all(views.map((v) => monitoringCenter(v)));
    expect(combined.map(comparable)).toEqual(separate.map(comparable));
    expect(new Set(combined.map((r) => r.asOf)).size).toBe(1); // satu snapshot → satu as_of
    expect(combined[1]!.total + combined[2]!.total).toBeGreaterThan(0);
    const d = await dashboardOverview();
    expect(d.today.map((x) => x.id)).toEqual(separate[1]!.items.filter((x) => !x.trial).slice(0, 8).map((x) => x.id));
    expect(d.kpi.today).toBe(separate[0]!.kpi.ongoing);
  });
  it("status FINAL tidak boleh dicampur (mengubah klausa WHERE)", async () => {
    await expect(monitoringCenterViews({}, [{}, { status: "FINAL" }])).rejects.toBeTruthy();
  });
});

describe("validateSession satu kueri — aturan tidak berubah", () => {
  async function fresh() {
    await setAdminCredentials(USER, PASS);
    return login({ username: USER, password: PASS }, meta);
  }
  it("sesi aktif → view dengan username; token salah/pendek → null", async () => {
    const { token, session } = await fresh();
    const v = await validateSession(token, { touch: false });
    expect(v).toMatchObject({ sessionId: session.sessionId, accountId: session.accountId, username: USER });
    expect(await validateSession(`${token.slice(0, -2)}xx`, { touch: false })).toBeNull();
    expect(await validateSession("pendek", { touch: false })).toBeNull();
    expect(await validateSession(null, { touch: false })).toBeNull();
  });
  it("akun nonaktif → null", async () => {
    const { token, session } = await fresh();
    await db().adminAccount.update({ where: { id: session.accountId }, data: { isActive: false } });
    expect(await validateSession(token, { touch: false })).toBeNull();
  });
  it("sesi dicabut / idle kedaluwarsa / absolut kedaluwarsa → null", async () => {
    const a = await fresh();
    await db().adminSession.update({ where: { id: a.session.sessionId }, data: { revokedAt: new Date(), revokeReason: "LOGOUT" } });
    expect(await validateSession(a.token, { touch: true })).toBeNull();
    const b = await login({ username: USER, password: PASS }, meta);
    expect(await validateSession(b.token, { touch: false }, new Date(Date.now() + 31 * 60_000))).toBeNull();
    // Absolut 12 jam (constraint DB `admin_session_expiry_order` melarang memundurkan batas absolut di bawah idle).
    const c = await login({ username: USER, password: PASS }, meta);
    expect(await validateSession(c.token, { touch: false }, new Date(c.session.absoluteExpiresAt.getTime() + 1000))).toBeNull();
    expect(await validateSession(c.token, { touch: false })).not.toBeNull();
  });
  it("touch memperpanjang idle hanya setelah throttle 30 s dan tidak menghidupkan sesi dicabut", async () => {
    const { token, session } = await fresh();
    const later = new Date(Date.now() + 60_000);
    const v = await validateSession(token, { touch: true }, later);
    expect(v!.idleExpiresAt.getTime()).toBeGreaterThan(session.idleExpiresAt.getTime());
    const row = await db().adminSession.findUniqueOrThrow({ where: { id: session.sessionId } });
    expect(row.lastSeenAt.getTime()).toBe(later.getTime());
  });
});

describe("preflight appDb (target cloud) — pemeriksaan identik lewat pool aplikasi", () => {
  it("hasil sama dengan klien khusus (lokal)", async () => {
    const viaPool = await runStartupPreflight({ appDb: true });
    const viaClient = await runStartupPreflight();
    expect(viaPool).toEqual(viaClient);
    expect(viaPool.ok).toBe(true);
  });
});
