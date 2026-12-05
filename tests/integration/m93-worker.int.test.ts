/**
 * M9.3C — worker PDF lokal (HTTP nyata, port acak; Chromium & Arial lokal) + rute Netlify mode worker. DATA SINTETIS.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWorkerServer } from "../../pdf-worker/server";
import { csrfTokenFor, login, setAdminCredentials } from "@/modules/auth";
import { sessionCookieName } from "@/modules/auth/interface/server";
import { db } from "@/shared/db";
import { issueTicket } from "@/shared/security/download-ticket";
import { POST as downloadPOST } from "@/app/api/admin/activities/[id]/documents/route";
import { actor, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";
import { submitAttendance } from "@/modules/attendance";

const APP = "https://absen-digital-staging.netlify.app";
const SECRET = "t".repeat(48);
const TOKEN = "w".repeat(48);
const USER = "admin_uji_worker";
const PASS = `uji-${randomUUID()}-Sintetis`;
const KEYS = ["PDF_ENGINE", "WORKER_BASE_URL", "WORKER_SERVICE_TOKEN", "DOWNLOAD_TICKET_SECRET"] as const;
let saved: Record<string, string | undefined> = {};
let base = "";
let server: ReturnType<typeof createWorkerServer>;
let sid = "";
let token = "";
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  server = createWorkerServer({ appOrigin: APP, serviceToken: TOKEN, ticketSecret: SECRET, fontOk: () => true });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await wipeAll();
});
beforeEach(async () => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  await wipeAll();
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await setAdminCredentials(USER, PASS);
  const r = await login({ username: USER, password: PASS }, { ip: "10.9.9.94", userAgent: "vitest", requestId: "m93w" });
  token = r.token;
  sid = (await db().adminSession.findFirstOrThrow({ select: { id: true } })).id;
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function training() {
  const b = await buildTraining({ name: "Pelatihan Worker Sintetis M93", start: wib(-1), end: wib(-1), participants: [{ key: "p1", name: "Peserta Worker Satu" }], teachers: [{ key: "g1", name: "Pengajar Worker" }], sessions: [{ key: "s1", date: wib(-1), start: "08:00", end: "10:00", title: "Mapel Worker", teachers: ["g1"] }], forceOpen: true });
  await submitAttendance({ token: b.tokens.PESERTA!, sessionId: b.sessions.s1!, entryId: b.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(9301) });
  return b;
}
const post = (path: string, body: unknown, headers: Record<string, string> = { origin: APP }) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("worker PDF — unduh bertiket", () => {
  it("sukses sekali; pakai ulang ditolak; origin lain ditolak; sesi dicabut ditolak", async () => {
    const b = await training();
    const t = issueTicket({ sid, act: b.id, mode: "dynamic", kind: "PESERTA", o: "portrait" }, SECRET);
    expect((await post("/v1/unduh", { ticket: t }, { origin: "https://jahat.example" })).status).toBe(403);
    const ok = await post("/v1/unduh", { ticket: t });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(ok.headers.get("access-control-allow-origin")).toBe(APP);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    const pdf = Buffer.from(await ok.arrayBuffer());
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const replay = await post("/v1/unduh", { ticket: t });
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe("DOWNLOAD_TICKET_INVALID");
    await db().adminSession.update({ where: { id: sid }, data: { revokedAt: new Date(), revokeReason: "uji" } });
    const t2 = issueTicket({ sid, act: b.id, mode: "dynamic", kind: "PESERTA", o: "portrait" }, SECRET);
    expect((await post("/v1/unduh", { ticket: t2 })).status).toBe(401);
    expect(await db().auditLog.count({ where: { action: "document.download", activityId: b.id } })).toBe(1);
  }, 120_000);
  it("tiket rusak/rahasia lain → 403; preflight CORS hanya origin aplikasi; GET → 405", async () => {
    const b = await training();
    expect((await post("/v1/unduh", { ticket: "x.y" })).status).toBe(403);
    expect((await post("/v1/unduh", { ticket: issueTicket({ sid, act: b.id, mode: "archive", aid: b.id }, "z".repeat(48)) })).status).toBe(403);
    const pre = await fetch(`${base}/v1/unduh`, { method: "OPTIONS", headers: { origin: APP } });
    expect(pre.status).toBe(204);
    expect((await fetch(`${base}/v1/unduh`, { method: "OPTIONS", headers: { origin: "https://jahat.example" } })).status).toBe(403);
    expect((await fetch(`${base}/v1/unduh`)).status).toBe(405);
  });
  it("sapuan finalisasi tanpa/ salah token → 401; dengan token → 200", async () => {
    expect((await fetch(`${base}/v1/finalisasi/sapu`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${base}/v1/finalisasi/sapu`, { method: "POST", headers: { authorization: `Bearer ${"x".repeat(48)}` } })).status).toBe(401);
    const r = await fetch(`${base}/v1/finalisasi/sapu`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { processed: number }).processed).toBe(0);
  });
});

describe("rute Netlify mode worker", () => {
  it("unduh dinamis mengembalikan tiket (tanpa PDF di fungsi), no-store", async () => {
    process.env.PDF_ENGINE = "unavailable";
    const b = await training();
    process.env.PDF_ENGINE = "local";
    // Mode worker hanya valid pada target cloud; pdfEngine lokal menolak 'worker' → uji via fungsi jembatan langsung.
    const { workerTicketResponse } = await import("@/modules/documents/interface/pdf-worker");
    process.env.WORKER_BASE_URL = "https://pdf-worker.example.run.app";
    process.env.DOWNLOAD_TICKET_SECRET = SECRET;
    const res = workerTicketResponse({ sid, act: b.id, mode: "dynamic", kind: "PESERTA", o: "portrait" });
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    const j = (await res.json()) as { pdfWorker: { url: string; ticket: string } };
    expect(j.pdfWorker.url).toBe("https://pdf-worker.example.run.app/v1/unduh");
    expect(j.pdfWorker.ticket.split(".")).toHaveLength(2);
    const csrf = csrfTokenFor(token);
    const r = await downloadPOST(new Request(new URL(`/api/admin/activities/${b.id}/documents`, "http://localhost:3100"), { method: "POST", headers: { cookie: `${sessionCookieName()}=${encodeURIComponent(token)}`, "x-csrf-token": csrf, origin: "http://localhost:3100", "content-type": "application/json" }, body: JSON.stringify({ kind: "PESERTA", orientation: "portrait" }) }), { params: Promise.resolve({ id: b.id }) });
    expect(r.headers.get("content-type")).toBe("application/pdf");
    void actor;
  }, 120_000);
});
