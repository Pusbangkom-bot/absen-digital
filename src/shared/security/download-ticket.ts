/**
 * M9.3C — Tiket unduh PDF sekali pakai untuk worker PDF (Cloud Run).
 *
 * - Diterbitkan API Netlify SETELAH otorisasi admin + CSRF; berisi jti 128-bit acak, id sesi admin, kegiatan, dan
 *   dokumen (jenis+orientasi untuk PDF dinamis, atau id arsip), kedaluwarsa ≤ 60 s.
 * - Format `base64url(JSON).base64url(HMAC-SHA256)` dengan rahasia `DOWNLOAD_TICKET_SECRET` (terpisah dari token layanan).
 * - Worker memverifikasi tanda tangan (waktu-konstan) & masa berlaku, lalu MENGONSUMSI jti secara atomik di DB
 *   (`INSERT … ON CONFLICT DO NOTHING` pada `rate_limit_bucket`, kunci di-hash) — pemakaian ulang ditolak lintas instance.
 * - Tiket hanya dikirim di BADAN permintaan POST (bukan URL) sehingga tidak masuk log permintaan/referrer.
 */
import { randomBytes } from "node:crypto";
import { db } from "@/shared/db";
import { hmacBase64Url, safeEqual, sha256Hex } from "./crypto";

export const TICKET_TTL_MS = 60_000;
const KINDS = new Set(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TicketPayload =
  | { v: 1; jti: string; sid: string; act: string; mode: "dynamic"; kind: string; o: "portrait" | "landscape"; iat: number; exp: number }
  | { v: 1; jti: string; sid: string; act: string; mode: "archive"; aid: string; iat: number; exp: number };

export type TicketInput =
  | { sid: string; act: string; mode: "dynamic"; kind: string; o: "portrait" | "landscape" }
  | { sid: string; act: string; mode: "archive"; aid: string };

export class TicketError extends Error {
  constructor(readonly reason: "MALFORMED" | "BAD_SIGNATURE" | "EXPIRED" | "REPLAYED" | "SESSION_INVALID") {
    super(reason);
    this.name = "TicketError";
  }
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

function assertSecret(secret: string): void {
  if (secret.length < 32) throw new Error("DOWNLOAD_TICKET_SECRET terlalu pendek.");
}

export function issueTicket(input: TicketInput, secret: string, now = Date.now()): string {
  assertSecret(secret);
  const payload = { v: 1, jti: randomBytes(16).toString("base64url"), ...input, iat: now, exp: now + TICKET_TTL_MS };
  const body = b64(JSON.stringify(payload));
  return `${body}.${hmacBase64Url(secret, body)}`;
}

/** Verifikasi tanda tangan, struktur, dan masa berlaku (tanpa efek samping). */
export function verifyTicket(token: unknown, secret: string, now = Date.now()): TicketPayload {
  assertSecret(secret);
  if (typeof token !== "string" || token.length > 2048) throw new TicketError("MALFORMED");
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new TicketError("MALFORMED");
  if (!safeEqual(hmacBase64Url(secret, parts[0]), parts[1])) throw new TicketError("BAD_SIGNATURE");
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new TicketError("MALFORMED");
  }
  const ok =
    p.v === 1 &&
    typeof p.jti === "string" && /^[A-Za-z0-9_-]{22}$/.test(p.jti) &&
    typeof p.sid === "string" && UUID.test(p.sid) &&
    typeof p.act === "string" && UUID.test(p.act) &&
    typeof p.iat === "number" && typeof p.exp === "number" && p.exp - p.iat <= TICKET_TTL_MS &&
    ((p.mode === "dynamic" && typeof p.kind === "string" && KINDS.has(p.kind) && (p.o === "portrait" || p.o === "landscape")) ||
      (p.mode === "archive" && typeof p.aid === "string" && UUID.test(p.aid)));
  if (!ok) throw new TicketError("MALFORMED");
  if (now >= (p.exp as number) || now < (p.iat as number) - 5_000) throw new TicketError("EXPIRED");
  return p as unknown as TicketPayload;
}

/** Konsumsi atomik lintas instance: true hanya untuk pemakaian pertama. */
export async function consumeTicket(t: TicketPayload, now = new Date()): Promise<boolean> {
  const key = sha256Hex(`download-ticket\u0000${t.jti}`);
  const rows = await db().$queryRaw<Array<{ key: string }>>`
    INSERT INTO "rate_limit_bucket" ("key", "window_start", "count", "blocked_until")
    VALUES (${key}, ${now}, 1, ${new Date(t.exp + TICKET_TTL_MS)}::timestamptz)
    ON CONFLICT ("key") DO NOTHING
    RETURNING "key"`;
  return rows.length === 1;
}

/** Sesi admin penerbit tiket masih aktif (tidak dicabut, belum kedaluwarsa idle/absolut). */
export async function ticketSessionActive(t: TicketPayload, now = new Date()): Promise<boolean> {
  const s = await db().adminSession.findUnique({ where: { id: t.sid }, select: { revokedAt: true, idleExpiresAt: true, absoluteExpiresAt: true } });
  return !!s && !s.revokedAt && s.idleExpiresAt > now && s.absoluteExpiresAt > now;
}
