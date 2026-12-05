import { NextResponse } from "next/server";
import { correctionState, submitCorrection, SIGNATURE_LIMITS } from "@/modules/attendance";
import { correctionAction, readJsonLimited } from "@/modules/attendance/interface/http";
import { apiHandler, requestMeta } from "@/modules/auth/interface/server";
import { serverEnv } from "@/shared/config/env";
import { AppError } from "@/shared/errors";
import { blockedSeconds, consumeRate, rateLimitKey, registerFailure, type RatePolicy } from "@/shared/security/rate-limit";
import { isSameOrigin } from "@/shared/security/request-context";

export const dynamic = "force-dynamic";

/**
 * M7 §7 — endpoint PUBLIK pengisian ulang individual. Token grant hanya di BADAN (tidak di URL API), same-origin,
 * batas badan sebelum parsing, Zod strict, rate limit (IP, token×IP, kegagalan token), `no-store`, galat generik.
 * Grant hanya berlaku untuk sasaran persis; tidak memberi akses ke nama/sesi lain.
 */
const RATE: Record<"ip" | "read" | "submit", RatePolicy> = {
  ip: { limit: 300, windowMs: 5 * 60_000 },
  read: { limit: 60, windowMs: 5 * 60_000 },
  submit: { limit: 10, windowMs: 10 * 60_000 },
};
const BAD_TOKEN = { maxFailures: 20, windowMs: 10 * 60_000, blockMs: 10 * 60_000 };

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
    const badKey = rateLimitKey("correction-bad-token", ip);
    const blocked = await blockedSeconds(badKey, now);
    if (blocked) throw new AppError("RATE_LIMITED", { message: "Terlalu banyak permintaan. Silakan tunggu sebentar lalu coba lagi.", retryAfterSeconds: blocked });
    await limit(rateLimitKey("correction-ip", ip), RATE.ip, now);
    const body = await readJsonLimited(req, SIGNATURE_LIMITS.maxRequestBytes);
    const parsed = correctionAction.safeParse(body);
    if (!parsed.success) throw new AppError("VALIDATION_FAILED");
    const a = parsed.data;
    await limit(rateLimitKey(`correction-${a.action === "submit" ? "submit" : "read"}`, a.token, ip), RATE[a.action === "submit" ? "submit" : "read"], now);
    try {
      if (a.action === "state") return NextResponse.json(await correctionState(a.token));
      const receipt = await submitCorrection({ token: a.token, idempotencyKey: a.idempotencyKey, signature: a.signature, kit: a.kit ?? null }, { requestId: meta.requestId });
      return NextResponse.json({ receipt }, { status: receipt.replayed ? 200 : 201 });
    } catch (err) {
      if (err instanceof AppError && err.code === "GRANT_UNAVAILABLE") await registerFailure(badKey, now, BAD_TOKEN);
      throw err;
    }
  })(req);
}
