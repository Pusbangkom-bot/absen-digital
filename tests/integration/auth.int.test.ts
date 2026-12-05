import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  csrfTokenFor,
  extendSession,
  listActiveSessions,
  login,
  logout,
  revokeAllSessions,
  setAdminCredentials,
  validateSession,
  verifyCsrfToken,
} from "@/modules/auth";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { rateLimitKey, registerFailure } from "@/shared/security/rate-limit";

/** Kredensial SINTETIS acak khusus lingkungan uji (tidak pernah dicetak). */
const USER = "admin_uji";
const PASS = `uji-${randomBytes(12).toString("base64url")}-Sintetis`;
const meta = (ip = "10.0.0.1") => ({ ip, userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140", requestId: "req-int" });
const min = (n: number) => n * 60_000;

async function resetAuthTables() {
  await db().adminSession.deleteMany({});
  await db().adminAccount.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
}

beforeEach(async () => {
  await resetAuthTables();
  await setAdminCredentials(USER, PASS);
});

afterAll(async () => {
  await resetAuthTables();
  await db().$disconnect();
});

describe("penetapan kredensial (DEC-071)", () => {
  it("menyimpan hash Argon2id, bukan plaintext", async () => {
    const acc = await db().adminAccount.findFirstOrThrow({ where: { isActive: true } });
    expect(acc.username).toBe(USER);
    expect(acc.passwordHash.startsWith("$argon2id$v=19$m=65536,t=3,p=1$")).toBe(true);
    expect(acc.passwordHash).not.toContain(PASS);
  });

  it("menolak password lemah", async () => {
    await expect(setAdminCredentials(USER, "pendek")).rejects.toBeInstanceOf(AppError);
  });
});

describe("login & sesi", () => {
  it("login benar membuat sesi dengan token acak 256-bit; DB hanya menyimpan hash", async () => {
    const r = await login({ username: "  ADMIN_UJI ", password: PASS }, meta());
    expect(r.token.length).toBeGreaterThanOrEqual(43);
    const row = await db().adminSession.findUniqueOrThrow({ where: { id: r.session.sessionId } });
    expect(Buffer.from(row.tokenHash).toString("base64url")).not.toBe(r.token);
    expect(row.ipPrefix).toBe("10.0.0.0/24");
    expect(row.userAgentSummary).toBe("Chrome / Windows");
    expect(r.session.absoluteExpiresAt.getTime() - r.session.createdAt.getTime()).toBe(12 * 3600_000);
  });

  it("password salah / username salah → INVALID_CREDENTIALS dengan pesan generik yang sama", async () => {
    const a = await login({ username: USER, password: "salah-salah-salah" }, meta()).catch((e: AppError) => e);
    const b = await login({ username: "tidak_ada", password: PASS }, meta()).catch((e: AppError) => e);
    expect(a).toBeInstanceOf(AppError);
    expect(b).toBeInstanceOf(AppError);
    expect((a as AppError).code).toBe("INVALID_CREDENTIALS");
    expect((a as AppError).message).toBe((b as AppError).message);
  });

  it("rate limit: 5 gagal → percobaan ke-6 diblok 429 (bahkan dengan password benar)", async () => {
    for (let i = 0; i < 5; i++) {
      await expect(login({ username: USER, password: `salah-${i}-xxxxxx` }, meta("10.9.9.9"))).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    }
    await expect(login({ username: USER, password: PASS }, meta("10.9.9.9"))).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
    // IP lain tidak terdampak blokir per IP+username.
    await expect(login({ username: USER, password: PASS }, meta("10.8.8.8"))).resolves.toBeDefined();
  });

  it("token dimodifikasi satu karakter / nilai palsu → tidak valid", async () => {
    const { token } = await login({ username: USER, password: PASS }, meta());
    const tampered = (token[0] === "A" ? "B" : "A") + token.slice(1);
    expect(await validateSession(tampered, { touch: false })).toBeNull();
    expect(await validateSession("admin", { touch: false })).toBeNull();
    expect(await validateSession("", { touch: false })).toBeNull();
    expect(await validateSession(token, { touch: false })).not.toBeNull();
  });

  it("beberapa perangkat aktif bersamaan; logout hanya mencabut perangkat terkait", async () => {
    const a = await login({ username: USER, password: PASS }, meta());
    const b = await login({ username: USER, password: PASS }, meta());
    expect((await listActiveSessions(a.session.accountId)).length).toBe(2);
    await logout(a.token, meta());
    expect(await validateSession(a.token, { touch: false })).toBeNull();
    expect(await validateSession(b.token, { touch: false })).not.toBeNull();
  });

  it("keluarkan semua perangkat mencabut seluruh sesi", async () => {
    const a = await login({ username: USER, password: PASS }, meta());
    const b = await login({ username: USER, password: PASS }, meta());
    const n = await revokeAllSessions(a.session.accountId, a.session.sessionId, "LOGOUT_ALL", meta());
    expect(n).toBe(2);
    expect(await validateSession(a.token, { touch: false })).toBeNull();
    expect(await validateSession(b.token, { touch: false })).toBeNull();
  });

  it("penggantian password mencabut seluruh sesi lama; password lama tidak berlaku", async () => {
    const a = await login({ username: USER, password: PASS }, meta());
    const NEW = `${PASS}-baru`;
    const res = await setAdminCredentials(USER, NEW);
    expect(res.revokedSessions).toBe(1);
    expect(await validateSession(a.token, { touch: false })).toBeNull();
    await expect(login({ username: USER, password: PASS }, meta())).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(login({ username: USER, password: NEW }, meta())).resolves.toBeDefined();
  });

  it("idle timeout 30 menit; aktivitas pengguna memperpanjang, request latar belakang tidak", async () => {
    const t0 = new Date("2026-12-01T01:00:00Z");
    const { token } = await login({ username: USER, password: PASS }, meta(), t0);
    // Polling latar belakang di menit ke-20 tidak memperpanjang.
    const bg = await validateSession(token, { touch: false }, new Date(t0.getTime() + min(20)));
    expect(bg!.idleExpiresAt.getTime()).toBe(t0.getTime() + min(30));
    expect(await validateSession(token, { touch: false }, new Date(t0.getTime() + min(30)))).toBeNull();
  });

  it("aktivitas pengguna memperpanjang idle; tetap berakhir di batas absolut 12 jam", async () => {
    const t0 = new Date("2026-12-01T01:00:00Z");
    const { token } = await login({ username: USER, password: PASS }, meta(), t0);
    let t = t0.getTime();
    for (let i = 0; i < 26; i++) {
      t += min(28);
      const s = await validateSession(token, { touch: true }, new Date(t));
      if (t < t0.getTime() + 12 * 3600_000) expect(s).not.toBeNull();
    }
    expect(await validateSession(token, { touch: true }, new Date(t0.getTime() + 12 * 3600_000))).toBeNull();
  });

  it("perpanjangan eksplisit ('Tetap masuk')", async () => {
    const t0 = new Date("2026-12-01T01:00:00Z");
    const { token } = await login({ username: USER, password: PASS }, meta(), t0);
    const s = await extendSession(token, new Date(t0.getTime() + min(29)));
    expect(s!.idleExpiresAt.getTime()).toBe(t0.getTime() + min(59));
  });

  it("token CSRF terikat sesi", async () => {
    const a = await login({ username: USER, password: PASS }, meta());
    const b = await login({ username: USER, password: PASS }, meta());
    expect(verifyCsrfToken(a.token, csrfTokenFor(a.token))).toBe(true);
    expect(verifyCsrfToken(a.token, csrfTokenFor(b.token))).toBe(false);
    expect(verifyCsrfToken(a.token, null)).toBe(false);
  });

  it("audit log mencatat sesi (ref non-rahasia) tanpa password/token", async () => {
    const { token, session } = await login({ username: USER, password: PASS }, { ...meta(), requestId: "req-audit" });
    const rows = await db().auditLog.findMany({ where: { requestId: "req-audit" } });
    expect(rows.map((r) => r.action)).toContain("auth.login.success");
    expect(rows[0]!.actorSessionId).toBe(session.sessionId);
    const dump = JSON.stringify(await db().auditLog.findMany({}), (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    expect(dump).not.toContain(PASS);
    expect(dump).not.toContain(token);
  });
});

describe("rate limiter atomik", () => {
  it("20 kegagalan paralel tercatat tepat 20 (tanpa lost update)", async () => {
    const key = rateLimitKey("uji-paralel", String(Date.now()));
    const now = new Date();
    await Promise.all(Array.from({ length: 20 }, () => registerFailure(key, now, { maxFailures: 50, windowMs: 60_000, blockMs: 60_000 })));
    const row = await db().rateLimitBucket.findUniqueOrThrow({ where: { key } });
    expect(row.count).toBe(20);
    expect(row.blockedUntil).toBeNull();
  });
});
