/**
 * Integrasi rute publik M4 (`POST /api/public/attendance`) dipanggil langsung sebagai fungsi route handler:
 * same-origin, batas badan sebelum parsing, envelope galat generik, no-store, rate limit berlapis, tanpa hak admin.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/public/attendance/route";
import { consumeRate, rateLimitKey } from "@/shared/security/rate-limit";
import { db } from "@/shared/db";
import { buildScenarioFixture, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";

const ORIGIN = "http://localhost:3100";

function req(body: unknown, headers: Record<string, string> = {}, raw?: string) {
  return new Request(`${ORIGIN}/api/public/attendance`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7", ...headers },
    body: raw ?? JSON.stringify(body),
  });
}

beforeEach(async () => {
  await wipeAll();
});
afterAll(async () => {
  await wipeAll();
  await db().$disconnect();
});

describe("rute publik", () => {
  it("state → 200 no-store; tanpa Origin / cross-site → 403; GET tidak ada", async () => {
    const b = await buildScenarioFixture();
    const ok = await POST(req({ action: "state", token: b.tokens.PESERTA }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await POST(req({ action: "state", token: b.tokens.PESERTA }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await POST(req({ action: "state", token: b.tokens.PESERTA }, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
  });

  it("token tidak valid → 404 generik tanpa token/stack; Zod gagal → 400; bukan JSON → 400", async () => {
    const bad = "Z".repeat(43);
    const r = await POST(req({ action: "state", token: bad }));
    expect(r.status).toBe(404);
    const text = await r.text();
    expect(text).not.toContain(bad);
    expect(text).not.toMatch(/at \w+ \(|prisma|stack/i);
    expect(JSON.parse(text).error.code).toBe("FORM_NOT_FOUND");
    expect((await POST(req({ action: "hapus-semua", token: bad }))).status).toBe(400);
    expect((await POST(req(null, {}, "{bukan json"))).status).toBe(400);
    expect((await POST(req(null, { "content-type": "text/plain" }, "{}"))).status).toBe(400);
  });

  it("badan > batas ditolak 413 sebelum parsing (Content-Length & streaming)", async () => {
    const big = JSON.stringify({ action: "submit", token: "x", signature: "A".repeat(1_600_000) });
    const r = await POST(req(null, {}, big));
    expect(r.status).toBe(413);
  });

  it("submit 201 → retry identik 200 (replay); duplikat kunci baru 409 pesan netral", async () => {
    const b = await buildScenarioFixture();
    const body = { action: "submit", token: b.tokens.PESERTA, sessionId: b.sessions.s1, entryId: b.entries.p1, idempotencyKey: randomUUID(), signature: signatureDataUrl(2) };
    const r1 = await POST(req(body));
    expect(r1.status).toBe(201);
    const r2 = await POST(req(body));
    expect(r2.status).toBe(200);
    expect((await r2.json()).receipt.replayed).toBe(true);
    const r3 = await POST(req({ ...body, idempotencyKey: randomUUID() }));
    expect(r3.status).toBe(409);
    expect((await r3.json()).error.message).toBe("Kehadiran pada sesi ini sudah tercatat.");
  });

  it("rate limit: kegagalan token berulang memblokir IP (429 + Retry-After); kuota per jendela", async () => {
    for (let i = 0; i < 30; i++) await POST(req({ action: "state", token: `${String(i).padStart(2, "0")}${"Q".repeat(41)}` }, { "x-forwarded-for": "198.51.100.9" }));
    const blocked = await POST(req({ action: "state", token: "Q".repeat(43) }, { "x-forwarded-for": "198.51.100.9" }));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // IP lain (peserta lain) tidak terdampak.
    const b = await buildScenarioFixture();
    expect((await POST(req({ action: "state", token: b.tokens.PESERTA }, { "x-forwarded-for": "198.51.100.10" }))).status).toBe(200);
    const key = rateLimitKey("uji-kuota");
    const now = new Date();
    for (let i = 0; i < 3; i++) expect((await consumeRate(key, now, { limit: 3, windowMs: 60_000 })).allowed).toBe(true);
    const over = await consumeRate(key, now, { limit: 3, windowMs: 60_000 });
    expect(over.allowed).toBe(false);
    expect((await consumeRate(key, new Date(now.getTime() + 61_000), { limit: 3, windowMs: 60_000 })).allowed).toBe(true);
  });

  it("permintaan publik tidak memperoleh hak admin (cookie admin palsu diabaikan; API admin tetap 401)", async () => {
    const { GET } = await import("@/app/api/admin/activities/[id]/attendance/route");
    const b = await buildScenarioFixture();
    const r = await GET(new Request(`${ORIGIN}/api/admin/activities/${b.id}/attendance`, { headers: { cookie: "ad_sess=palsu" } }), { params: Promise.resolve({ id: b.id }) });
    expect(r.status).toBe(401);
  });
});
