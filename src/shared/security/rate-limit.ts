import { db } from "@/shared/db";
import { sha256Hex } from "@/shared/security/crypto";

/**
 * Rate limiter berbasis PostgreSQL (docs/06 §3.3) — aman untuk multi-instance.
 * Kunci disimpan sebagai hash; tidak ada IP/username mentah di DB.
 */
export type RateLimitPolicy = { maxFailures: number; windowMs: number; blockMs: number };

export function rateLimitKey(...parts: string[]): string {
  return sha256Hex(parts.join("\u0000"));
}

/** Mengembalikan sisa detik blokir, atau null bila tidak diblokir. */
export async function blockedSeconds(key: string, now: Date): Promise<number | null> {
  const row = await db().rateLimitBucket.findUnique({ where: { key }, select: { blockedUntil: true } });
  if (!row?.blockedUntil) return null;
  const ms = row.blockedUntil.getTime() - now.getTime();
  return ms > 0 ? Math.ceil(ms / 1000) : null;
}

/**
 * Catat satu kegagalan secara atomik (satu pernyataan UPSERT).
 * Mengembalikan jumlah kegagalan dalam jendela dan waktu blokir bila ambang tercapai.
 */
export async function registerFailure(
  key: string,
  now: Date,
  policy: RateLimitPolicy,
): Promise<{ count: number; blockedUntil: Date | null }> {
  const windowFloor = new Date(now.getTime() - policy.windowMs);
  const blockUntil = new Date(now.getTime() + policy.blockMs);
  const rows = await db().$queryRaw<Array<{ count: number; blocked_until: Date | null }>>`
    INSERT INTO "rate_limit_bucket" ("key", "window_start", "count", "blocked_until")
    VALUES (${key}, ${now}, 1, CASE WHEN 1 >= ${policy.maxFailures} THEN ${blockUntil}::timestamptz ELSE NULL END)
    ON CONFLICT ("key") DO UPDATE SET
      "window_start" = CASE WHEN "rate_limit_bucket"."window_start" < ${windowFloor} THEN ${now} ELSE "rate_limit_bucket"."window_start" END,
      "count" = CASE WHEN "rate_limit_bucket"."window_start" < ${windowFloor} THEN 1 ELSE "rate_limit_bucket"."count" + 1 END,
      "blocked_until" = CASE
        WHEN (CASE WHEN "rate_limit_bucket"."window_start" < ${windowFloor} THEN 1 ELSE "rate_limit_bucket"."count" + 1 END) >= ${policy.maxFailures}
          THEN ${blockUntil}::timestamptz
        ELSE "rate_limit_bucket"."blocked_until"
      END
    RETURNING "count", "blocked_until"`;
  const row = rows[0];
  return { count: row?.count ?? 0, blockedUntil: row?.blocked_until ?? null };
}

export async function resetBucket(key: string): Promise<void> {
  await db().rateLimitBucket.deleteMany({ where: { key } });
}

/** Kebijakan kuota permintaan (bukan kegagalan): maksimal `limit` permintaan per jendela tetap `windowMs`. */
export type RatePolicy = { limit: number; windowMs: number };

/**
 * Konsumsi satu unit kuota secara atomik (satu UPSERT). Mengembalikan izin & sisa detik jendela.
 * Dipakai endpoint publik M4 (lapisan token×IP, IP global) — mempertimbangkan banyak peserta di balik NAT yang sama.
 */
export async function consumeRate(key: string, now: Date, policy: RatePolicy): Promise<{ allowed: boolean; count: number; retryAfterSeconds: number }> {
  const windowFloor = new Date(now.getTime() - policy.windowMs);
  const rows = await db().$queryRaw<Array<{ count: number; window_start: Date }>>`
    INSERT INTO "rate_limit_bucket" ("key", "window_start", "count")
    VALUES (${key}, ${now}, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "window_start" = CASE WHEN "rate_limit_bucket"."window_start" < ${windowFloor} THEN ${now} ELSE "rate_limit_bucket"."window_start" END,
      "count" = CASE WHEN "rate_limit_bucket"."window_start" < ${windowFloor} THEN 1 ELSE "rate_limit_bucket"."count" + 1 END
    RETURNING "count", "window_start"`;
  const row = rows[0];
  const count = row?.count ?? 1;
  const resetAt = (row?.window_start ?? now).getTime() + policy.windowMs;
  return { allowed: count <= policy.limit, count, retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now.getTime()) / 1000)) };
}
