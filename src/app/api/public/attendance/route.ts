import { NextResponse } from "next/server";
import { publicIdentity, publicNames, publicState, submitAttendance, SIGNATURE_LIMITS } from "@/modules/attendance";
import { publicAction, readJsonLimited } from "@/modules/attendance/interface/http";
import { apiHandler, requestMeta } from "@/modules/auth/interface/server";
import { serverEnv } from "@/shared/config/env";
import { AppError } from "@/shared/errors";
import { blockedSeconds, consumeRate, rateLimitKey, registerFailure, type RatePolicy } from "@/shared/security/rate-limit";
import { isSameOrigin } from "@/shared/security/request-context";

export const dynamic = "force-dynamic";

/**
 * Endpoint PUBLIK pengisian daftar hadir (M4 §5–11). Tanpa cookie/sesi admin (tidak memberi hak admin).
 * - Token berada di BADAN permintaan (tidak di URL API) → tidak tercatat pada log akses API.
 * - Same-origin wajib (Origin = APP_BASE_URL, Sec-Fetch-Site same-origin) — pengganti CSRF untuk formulir tanpa sesi.
 * - Batas badan sebelum parsing, Zod, rate limit berlapis (IP global, token×IP per operasi, kegagalan token).
 * - Respons `no-store`, galat generik tanpa token/stack.
 */
const RATE: Record<"ip" | "read" | "submit", RatePolicy> = {
  // TD-M4-04: longgar untuk banyak peserta di balik NAT yang sama (kelas 300 orang), ketat terhadap otomasi.
  ip: { limit: 3000, windowMs: 5 * 60_000 },
  read: { limit: 1500, windowMs: 5 * 60_000 },
  submit: { limit: 600, windowMs: 10 * 60_000 },
};
const BAD_TOKEN = { maxFailures: 30, windowMs: 10 * 60_000, blockMs: 10 * 60_000 };

async function limit(key: string, policy: RatePolicy, now: Date) {
  const r = await consumeRate(key, now, policy);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { message: "Terlalu banyak permintaan. Silakan tunggu sebentar lalu coba lagi.", retryAfterSeconds: r.retryAfterSeconds });
}

export function POST(req: Request) {
  return apiHandler(async () => {
    const env = serverEnv();
    if (!isSameOrigin(req.headers.get("origin"), req.headers.get("sec-fetch-site"), env.appOrigin)) throw new AppError("FORBIDDEN_ORIGIN");
    const meta = requestMeta(req);
    const ip = meta.ip ?? "unknown";
    const now = new Date();
    const badKey = rateLimitKey("public-bad-token", ip);
    const blocked = await blockedSeconds(badKey, now);
    if (blocked) throw new AppError("RATE_LIMITED", { message: "Terlalu banyak permintaan. Silakan tunggu sebentar lalu coba lagi.", retryAfterSeconds: blocked });
    await limit(rateLimitKey("public-ip", ip), RATE.ip, now);

    const body = await readJsonLimited(req, SIGNATURE_LIMITS.maxRequestBytes);
    const parsed = publicAction.safeParse(body);
    if (!parsed.success) throw new AppError("VALIDATION_FAILED");
    const a = parsed.data;
    const op = a.action === "submit" ? "submit" : "read";
    await limit(rateLimitKey(`public-${op}`, a.token, ip), RATE[op], now);

    try {
      switch (a.action) {
        case "state":
          return NextResponse.json(await publicState(a.token));
        case "names":
          return NextResponse.json(await publicNames(a.token, a.q, a.cursor));
        case "identity":
          return NextResponse.json(await publicIdentity(a.token, a.entryId));
        case "submit": {
          const receipt = await submitAttendance(
            { token: a.token, sessionId: a.sessionId, entryId: a.entryId ?? null, other: a.other ?? null, idempotencyKey: a.idempotencyKey, signature: a.signature, kit: a.kit ?? null },
            { requestId: meta.requestId },
          );
          return NextResponse.json({ receipt }, { status: receipt.replayed ? 200 : 201 });
        }
      }
    } catch (err) {
      if (err instanceof AppError && err.code === "FORM_NOT_FOUND") await registerFailure(badKey, now, BAD_TOKEN);
      throw err;
    }
  })(req);
}
