import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { cache } from "react";
import { clientIpFromHeaders } from "@/shared/config/deploy-target";
import { serverEnv } from "@/shared/config/env";
import { AppError, toEnvelope } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";
import { isSameOrigin } from "@/shared/security/request-context";
import { csrfTokenFor, validateSession, verifyCsrfToken, type AdminSessionView, type RequestMeta } from "../index";

/** Header penanda request otomatis (polling) — tidak memperpanjang idle (DEC-072). */
export const BACKGROUND_HEADER = "x-absen-background";
export const CSRF_HEADER = "x-csrf-token";

/**
 * Nama cookie: `__Host-` (wajib Secure, Path=/, tanpa Domain) di HTTPS.
 * Pada http://localhost (pengembangan) prefiks tidak dapat dipakai sehingga memakai nama biasa.
 */
export function sessionCookieName(): string {
  return serverEnv().cookieSecure ? "__Host-ad_sess" : "ad_sess";
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: serverEnv().cookieSecure,
    sameSite: "lax" as const,
    path: "/",
    // Tanpa maxAge: cookie sesi peramban (tidak ada "Remember Me"). Kedaluwarsa ditegakkan server.
  };
}

export function requestMeta(req: Request): RequestMeta {
  return {
    // M9.3: lokal = perilaku M8; cloud = hanya header IP platform yang dinyatakan (header kiriman klien diabaikan).
    ip: clientIpFromHeaders(req.headers),
    userAgent: req.headers.get("user-agent"),
    requestId: req.headers.get("x-request-id"),
  };
}

export type AdminPageContext = { session: AdminSessionView; csrfToken: string };

/**
 * Wajib dipanggil di SETIAP halaman admin (bukan hanya layout, karena layout tidak
 * dirender ulang saat navigasi klien). Navigasi halaman = aktivitas pengguna → touch.
 */
export const requireAdminPage = cache(async function requireAdminPage(): Promise<AdminPageContext> {
  const jar = await cookies();
  const token = jar.get(sessionCookieName())?.value;
  const session = await validateSession(token, { touch: true });
  if (!session || !token) {
    redirect(token ? "/masuk?alasan=sesi-berakhir" : "/masuk");
  }
  return { session, csrfToken: csrfTokenFor(token) };
});

/** Untuk halaman publik /masuk: arahkan ke dashboard bila sudah punya sesi valid. */
export async function currentSessionOrNull(): Promise<AdminSessionView | null> {
  const jar = await cookies();
  return validateSession(jar.get(sessionCookieName())?.value, { touch: false });
}

export async function readRequestId(): Promise<string | null> {
  return (await headers()).get("x-request-id");
}

type ApiAuth = { session: AdminSessionView; token: string };

/**
 * Otorisasi server-side untuk route handler admin.
 * - Tanpa sesi valid → 401.
 * - Mutasi: wajib Origin sama + token CSRF sinkron (docs/08 §4).
 * - Request berlabel background tidak memperpanjang idle.
 */
export async function requireAdminApi(req: Request, opts: { mutation: boolean }): Promise<ApiAuth> {
  if (opts.mutation) {
    const env = serverEnv();
    if (!isSameOrigin(req.headers.get("origin"), req.headers.get("sec-fetch-site"), env.appOrigin)) {
      throw new AppError("FORBIDDEN_ORIGIN");
    }
  }
  const token = readCookie(req, sessionCookieName());
  const background = req.headers.get(BACKGROUND_HEADER) === "1";
  const session = await validateSession(token, { touch: opts.mutation || !background });
  if (!session || !token) throw new AppError("UNAUTHENTICATED");
  if (opts.mutation && !verifyCsrfToken(token, req.headers.get(CSRF_HEADER))) {
    throw new AppError("CSRF_FAILED");
  }
  return { session, token };
}

export function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

/** Bungkus route handler: envelope galat seragam, tanpa detail internal, `no-store`. */
export function apiHandler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const started = Date.now();
    try {
      const res = await fn(req);
      // Selalu no-store; handler boleh mempertegas (mis. "no-store, private" untuk PDF M6) tetapi tidak melonggarkan.
      if (!/\bno-store\b/.test(res.headers.get("Cache-Control") ?? "")) res.headers.set("Cache-Control", "no-store");
      return res;
    } catch (err) {
      const { status, body, retryAfterSeconds } = toEnvelope(err, requestId);
      if (status >= 500) {
        logger.error("api.error", { requestId, route: new URL(req.url).pathname, status, durationMs: Date.now() - started });
        if (process.env.NODE_ENV !== "production" && err instanceof Error) console.error(err);
      }
      const res = NextResponse.json(body, { status });
      res.headers.set("Cache-Control", "no-store");
      if (retryAfterSeconds !== undefined) res.headers.set("Retry-After", String(retryAfterSeconds));
      return res;
    }
  };
}
