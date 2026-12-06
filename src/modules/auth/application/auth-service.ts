import { recordAudit } from "@/modules/audit";
import { db } from "@/shared/db";
import { AppError } from "@/shared/errors";
import { hmacBase64Url, randomToken, safeEqual, sha256 } from "@/shared/security/crypto";
import { blockedSeconds, rateLimitKey, registerFailure, resetBucket } from "@/shared/security/rate-limit";
import { ipPrefix, userAgentSummary } from "@/shared/security/request-context";
import {
  CREDENTIAL_PROBLEM_MESSAGE,
  LOGIN_IP_RATE_LIMIT,
  LOGIN_RATE_LIMIT,
  LOGIN_USERNAME_RATE_LIMIT,
  evaluateSession,
  initialSessionExpiry,
  normalizeUsername,
  shouldPersistTouch,
  touchedIdleExpiry,
  validateNewPassword,
  validateUsername,
} from "../domain/policy";
import { dummyPasswordHash, hashPassword, verifyPassword } from "../infrastructure/password-hasher";

export type RequestMeta = { ip: string | null; userAgent: string | null; requestId: string | null };

export type AdminSessionView = {
  sessionId: string;
  accountId: string;
  username: string;
  createdAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
};

const CSRF_CONTEXT = "absen-digital/csrf/v1";

/** Token CSRF diturunkan dari token sesi (HMAC) — tidak perlu disimpan, berubah bila sesi berganti. */
export function csrfTokenFor(sessionToken: string): string {
  return hmacBase64Url(sessionToken, CSRF_CONTEXT);
}

export function verifyCsrfToken(sessionToken: string, provided: string | null | undefined): boolean {
  if (!provided) return false;
  return safeEqual(csrfTokenFor(sessionToken), provided);
}

/** Login administrator. Melempar AppError INVALID_CREDENTIALS / RATE_LIMITED. */
export async function login(
  input: { username: string; password: string },
  meta: RequestMeta,
  now: Date = new Date(),
): Promise<{ token: string; csrfToken: string; session: AdminSessionView }> {
  const username = normalizeUsername(input.username);
  const ipKey = meta.ip ?? "unknown";
  const userBucket = rateLimitKey("login:user", ipKey, username);
  const ipBucket = rateLimitKey("login:ip", ipKey);
  // Lapis global per username: tetap efektif bila alamat IP klien dipalsukan/berganti.
  const globalBucket = rateLimitKey("login:username", username);

  const blocked = Math.max(
    (await blockedSeconds(userBucket, now)) ?? 0,
    (await blockedSeconds(ipBucket, now)) ?? 0,
    (await blockedSeconds(globalBucket, now)) ?? 0,
  );
  if (blocked > 0) {
    await recordAudit({ actorKind: "PUBLIC", action: "auth.login.blocked", requestId: meta.requestId });
    throw new AppError("RATE_LIMITED", { retryAfterSeconds: blocked });
  }

  const account = await db().adminAccount.findFirst({ where: { username, isActive: true } });
  const ok = account
    ? await verifyPassword(account.passwordHash, input.password)
    : (await verifyPassword(await dummyPasswordHash(), input.password), false);

  if (!account || !ok) {
    await registerFailure(userBucket, now, LOGIN_RATE_LIMIT);
    await registerFailure(ipBucket, now, LOGIN_IP_RATE_LIMIT);
    await registerFailure(globalBucket, now, LOGIN_USERNAME_RATE_LIMIT);
    await recordAudit({ actorKind: "PUBLIC", action: "auth.login.failed", requestId: meta.requestId });
    throw new AppError("INVALID_CREDENTIALS");
  }

  await resetBucket(userBucket);
  const token = randomToken(32);
  const { idleExpiresAt, absoluteExpiresAt } = initialSessionExpiry(now);
  const created = await db().adminSession.create({
    data: {
      accountId: account.id,
      tokenHash: sha256(token),
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt,
      absoluteExpiresAt,
      userAgentSummary: userAgentSummary(meta.userAgent),
      ipPrefix: ipPrefix(meta.ip),
    },
  });
  await recordAudit({
    actorKind: "ADMIN",
    actorSessionId: created.id,
    action: "auth.login.success",
    entityType: "admin_session",
    entityId: created.id,
    requestId: meta.requestId,
  });
  return {
    token,
    csrfToken: csrfTokenFor(token),
    session: {
      sessionId: created.id,
      accountId: account.id,
      username: account.username,
      createdAt: created.createdAt,
      idleExpiresAt,
      absoluteExpiresAt,
    },
  };
}

/**
 * Validasi token sesi dari cookie. `touch: true` hanya untuk aktivitas pengguna
 * (navigasi halaman, aksi). Request latar belakang/polling memakai `touch: false`
 * sehingga tidak memperpanjang idle timeout (DEC-072).
 */
export async function validateSession(
  token: string | null | undefined,
  opts: { touch: boolean },
  now: Date = new Date(),
): Promise<AdminSessionView | null> {
  if (!token || token.length < 32 || token.length > 128) return null;
  // M9.3B.2: satu kueri JOIN (sebelumnya `include` Prisma = dua kueri berurutan: sesi lalu akun). Dipanggil pada SETIAP
  // permintaan admin (halaman, prefetch, API, polling) → hemat satu round-trip DB tanpa mengubah aturan validasi.
  const rows = await db().$queryRaw<Array<{ id: string; account_id: string; created_at: Date; last_seen_at: Date; idle_expires_at: Date; absolute_expires_at: Date; revoked_at: Date | null; username: string; is_active: boolean }>>`
    SELECT s."id", s."account_id", s."created_at", s."last_seen_at", s."idle_expires_at", s."absolute_expires_at", s."revoked_at", a."username", a."is_active"
    FROM "admin_session" s JOIN "admin_account" a ON a."id" = s."account_id"
    WHERE s."token_hash" = ${sha256(token)}`;
  const row = rows[0];
  if (!row || row.is_active !== true) return null;
  const s = { id: row.id, accountId: row.account_id, createdAt: row.created_at, lastSeenAt: row.last_seen_at, idleExpiresAt: row.idle_expires_at, absoluteExpiresAt: row.absolute_expires_at, revokedAt: row.revoked_at, account: { username: row.username } };
  if (evaluateSession(s, now) !== "ACTIVE") return null;

  let idleExpiresAt = s.idleExpiresAt;
  if (opts.touch && shouldPersistTouch(s.lastSeenAt, now)) {
    idleExpiresAt = touchedIdleExpiry(now, s.absoluteExpiresAt);
    // Kondisi `revokedAt: null` mencegah menghidupkan kembali sesi yang dicabut secara bersamaan.
    const res = await db().adminSession.updateMany({
      where: { id: s.id, revokedAt: null },
      data: { lastSeenAt: now, idleExpiresAt },
    });
    if (res.count === 0) return null;
  }
  return {
    sessionId: s.id,
    accountId: s.accountId,
    username: s.account.username,
    createdAt: s.createdAt,
    idleExpiresAt,
    absoluteExpiresAt: s.absoluteExpiresAt,
  };
}

/** Perpanjang idle atas permintaan eksplisit pengguna ("Tetap masuk"). */
export async function extendSession(token: string, now: Date = new Date()): Promise<AdminSessionView | null> {
  const s = await validateSession(token, { touch: false }, now);
  if (!s) return null;
  const idleExpiresAt = touchedIdleExpiry(now, s.absoluteExpiresAt);
  await db().adminSession.updateMany({ where: { id: s.sessionId, revokedAt: null }, data: { lastSeenAt: now, idleExpiresAt } });
  return { ...s, idleExpiresAt };
}

/** Logout: mencabut sesi perangkat ini saja. */
export async function logout(token: string, meta: RequestMeta, now: Date = new Date()): Promise<void> {
  const s = await db().adminSession.findUnique({ where: { tokenHash: sha256(token) }, select: { id: true, revokedAt: true } });
  if (!s || s.revokedAt) return;
  await db().adminSession.update({ where: { id: s.id }, data: { revokedAt: now, revokeReason: "LOGOUT" } });
  await recordAudit({ actorKind: "ADMIN", actorSessionId: s.id, action: "auth.logout", entityType: "admin_session", entityId: s.id, requestId: meta.requestId });
}

/** "Keluarkan semua perangkat": mencabut seluruh sesi aktif akun. */
export async function revokeAllSessions(
  accountId: string,
  actorSessionId: string | null,
  reason: "LOGOUT_ALL" | "PASSWORD_CHANGED",
  meta: Pick<RequestMeta, "requestId">,
  now: Date = new Date(),
): Promise<number> {
  const res = await db().adminSession.updateMany({
    where: { accountId, revokedAt: null },
    data: { revokedAt: now, revokeReason: reason },
  });
  await recordAudit({
    actorKind: actorSessionId ? "ADMIN" : "SYSTEM",
    actorSessionId,
    action: reason === "LOGOUT_ALL" ? "auth.logout_all" : "auth.sessions.revoked_by_password_change",
    entityType: "admin_account",
    entityId: accountId,
    changes: { revokedSessions: res.count },
    requestId: meta.requestId,
  });
  return res.count;
}

export type ActiveSessionSummary = {
  sessionId: string;
  createdAt: Date;
  lastSeenAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  userAgentSummary: string | null;
};

export async function listActiveSessions(accountId: string, now: Date = new Date()): Promise<ActiveSessionSummary[]> {
  const rows = await db().adminSession.findMany({
    where: { accountId, revokedAt: null, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, lastSeenAt: true, idleExpiresAt: true, absoluteExpiresAt: true, userAgentSummary: true },
  });
  return rows.map((r) => ({
    sessionId: r.id,
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
    idleExpiresAt: r.idleExpiresAt,
    absoluteExpiresAt: r.absoluteExpiresAt,
    userAgentSummary: r.userAgentSummary,
  }));
}

/**
 * Menetapkan / mengganti kredensial administrator (dipanggil skrip lokal interaktif, DEC-071).
 * Penggantian password mencabut seluruh sesi lama.
 */
export async function setAdminCredentials(
  rawUsername: string,
  password: string,
  now: Date = new Date(),
): Promise<{ created: boolean; revokedSessions: number }> {
  const usernameProblem = validateUsername(rawUsername);
  if (usernameProblem) throw new AppError("VALIDATION_FAILED", { message: CREDENTIAL_PROBLEM_MESSAGE[usernameProblem] });
  const username = normalizeUsername(rawUsername);
  const passwordProblem = validateNewPassword(password, username);
  if (passwordProblem) throw new AppError("VALIDATION_FAILED", { message: CREDENTIAL_PROBLEM_MESSAGE[passwordProblem] });

  const passwordHash = await hashPassword(password);
  return db().$transaction(async (tx) => {
    const existing = await tx.adminAccount.findFirst({ where: { isActive: true } });
    if (existing) {
      await tx.adminAccount.update({
        where: { id: existing.id },
        data: { username, passwordHash, passwordChangedAt: now },
      });
      const revoked = await tx.adminSession.updateMany({
        where: { accountId: existing.id, revokedAt: null },
        data: { revokedAt: now, revokeReason: "PASSWORD_CHANGED" },
      });
      await recordAudit(
        {
          actorKind: "SYSTEM",
          action: "auth.credentials.changed",
          entityType: "admin_account",
          entityId: existing.id,
          changes: { usernameChanged: existing.username !== username, revokedSessions: revoked.count },
        },
        tx,
      );
      return { created: false, revokedSessions: revoked.count };
    }
    const acc = await tx.adminAccount.create({ data: { username, passwordHash, passwordChangedAt: now } });
    await recordAudit({ actorKind: "SYSTEM", action: "auth.credentials.created", entityType: "admin_account", entityId: acc.id }, tx);
    return { created: true, revokedSessions: 0 };
  });
}

export async function adminAccountExists(): Promise<boolean> {
  return (await db().adminAccount.count({ where: { isActive: true } })) > 0;
}
