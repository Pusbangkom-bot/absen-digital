/**
 * M9.3 — perilaku rute pada mode cloud/staging (DATA SINTETIS, DB uji):
 * - mesin PDF tidak tersedia → unduh dinamis, finalisasi, dan unduh arsip ditolak 503 SETELAH autentikasi,
 *   tanpa job finalisasi tercipta (tanpa job yatim / sukses palsu);
 * - batas unggah cloud 4,4 MB ditegakkan server dengan pesan Bahasa Indonesia;
 * - IP klien di cloud hanya dari header platform (x-forwarded-for palsu tidak dipakai untuk rate limit/audit).
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { requestMeta, sessionCookieName } from "@/modules/auth/interface/server";
import { db } from "@/shared/db";
import { GET as archiveGET } from "@/app/api/admin/activities/[id]/arsip/[archiveId]/route";
import { POST as downloadPOST } from "@/app/api/admin/activities/[id]/documents/route";
import { POST as finalizePOST } from "@/app/api/admin/activities/[id]/finalisasi/route";
import { POST as importPOST } from "@/app/api/admin/master/import/route";
import { buildTraining, wipeAll } from "../support/attendance-fixtures";

const USER = "admin_uji_m93";
const PASS = `uji-${randomUUID()}-Sintetis`;
const base = process.env.APP_BASE_URL ?? "http://localhost:3100";
const KEYS = ["PDF_ENGINE", "ABSEN_DEPLOY_TARGET", "ABSEN_CLIENT_IP_HEADER"] as const;
let saved: Record<string, string | undefined> = {};
let token = "";
let csrf = "";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
const req = (url: string, init: RequestInit & { auth?: boolean } = {}) => {
  const headers = new Headers(init.headers);
  if (init.auth !== false) headers.set("cookie", `${sessionCookieName()}=${encodeURIComponent(token)}`);
  headers.set("x-csrf-token", csrf);
  headers.set("origin", new URL(base).origin);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Request(new URL(url, base), { ...init, headers });
};
const status = async (r: Response) => ({ status: r.status, code: ((await r.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }).error });

beforeEach(async () => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await setAdminCredentials(USER, PASS);
  const r = await login({ username: USER, password: PASS }, { ip: "10.9.9.93", userAgent: "vitest", requestId: "m93" });
  token = r.token;
  csrf = csrfTokenFor(token);
});
afterAll(async () => {
  // Jangan meninggalkan akun admin aktif untuk berkas uji berikutnya (indeks unik satu admin aktif).
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await wipeAll();
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("M9.3 — mesin PDF tidak tersedia (staging tanpa worker)", () => {
  it("unduh dinamis, finalisasi, arsip → 503 PDF_ENGINE_UNAVAILABLE setelah auth; tanpa job; tanpa sesi tetap 401", async () => {
    process.env.PDF_ENGINE = "unavailable";
    const b = await buildTraining({ name: "Pelatihan Staging Sintetis M93", start: wib(-1), end: wib(-1), participants: [{ key: "p1", name: "Peserta Sintetis M93" }], teachers: [{ key: "g1", name: "Pengajar Sintetis M93" }], sessions: [{ key: "s1", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel Sintetis M93", teachers: ["g1"] }] });
    const ctx = { params: Promise.resolve({ id: b.id }) };
    const body = JSON.stringify({ kind: "PESERTA", orientation: "portrait" });

    expect((await downloadPOST(req(`/api/admin/activities/${b.id}/documents`, { method: "POST", body, auth: false }), ctx)).status).toBe(401);
    const d = await status(await downloadPOST(req(`/api/admin/activities/${b.id}/documents`, { method: "POST", body }), ctx));
    expect(d.status).toBe(503);
    expect(d.code?.code).toBe("PDF_ENGINE_UNAVAILABLE");
    expect(d.code?.message).toMatch(/belum tersedia/);

    const fin = JSON.stringify({ action: "finalize", version: 1, reason: "Uji staging", confirm: "FINAL", requestKey: randomUUID() });
    const f = await status(await finalizePOST(req(`/api/admin/activities/${b.id}/finalisasi`, { method: "POST", body: fin }), ctx));
    expect(f.status).toBe(503);
    expect(await db().finalizationJob.count({ where: { activityId: b.id } })).toBe(0);

    const a = await archiveGET(req(`/api/admin/activities/${b.id}/arsip/${randomUUID()}`, { method: "GET" }), { params: Promise.resolve({ id: b.id, archiveId: randomUUID() }) });
    expect(a.status).toBe(503);
  });
});

describe("M9.3 — batas unggah cloud & IP tepercaya", () => {
  it("unggah > 4,4 MB ditolak 413 dengan pesan Bahasa Indonesia (target cloud)", async () => {
    process.env.ABSEN_DEPLOY_TARGET = "cloud";
    process.env.ABSEN_CLIENT_IP_HEADER = "x-nf-client-connection-ip";
    const big = new Uint8Array(4_400_001);
    const r = await importPOST(req(`/api/admin/master/import?kind=INTERNAL`, { method: "POST", body: big, headers: { "content-type": "application/octet-stream", "x-file-name": "besar.xlsx" } }));
    const s = await status(r);
    expect(s.status).toBe(413);
    expect(s.code?.message).toBe("Ukuran berkas melebihi batas 4,4 MB.");
  });
  it("cloud: x-forwarded-for kiriman klien diabaikan; lokal: perilaku M8", () => {
    const h = new Headers({ "x-forwarded-for": "6.6.6.6", "x-nf-client-connection-ip": "203.0.113.9" });
    expect(requestMeta(new Request(base, { headers: h })).ip).toBe("6.6.6.6");
    process.env.ABSEN_DEPLOY_TARGET = "cloud";
    process.env.ABSEN_CLIENT_IP_HEADER = "x-nf-client-connection-ip";
    expect(requestMeta(new Request(base, { headers: h })).ip).toBe("203.0.113.9");
    expect(requestMeta(new Request(base, { headers: new Headers({ "x-forwarded-for": "6.6.6.6" }) })).ip).toBeNull();
  });
});
