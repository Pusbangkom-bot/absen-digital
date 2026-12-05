import { NextResponse, type NextRequest } from "next/server";

/**
 * Proxy (Next 16): CSP ber-nonce per request, X-Request-Id, header keamanan.
 * Bukan mekanisme otorisasi — otorisasi selalu di server (requireAdminPage/requireAdminApi).
 */
/**
 * M9.3C: origin worker PDF (Cloud Run) yang boleh dihubungi klien untuk unduhan bertiket — nilai build non-rahasia,
 * hanya origin HTTPS yang sah; tanpa nilai → CSP identik M8 (`connect-src 'self'`).
 */
const PDF_WORKER_ORIGIN = (() => {
  const v = process.env.NEXT_PUBLIC_PDF_WORKER_ORIGIN ?? "";
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.origin === v ? u.origin : "";
  } catch {
    return "";
  }
})();

export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const requestId = crypto.randomUUID();
  const isDev = process.env.NODE_ENV === "development";

  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    isDev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    // Atribut style (komponen Radix memakai inline style posisi) — hanya atribut, bukan <style>.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${PDF_WORKER_ORIGIN ? ` ${PDF_WORKER_ORIGIN}` : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(request.nextUrl.protocol === "https:" ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("x-request-id", requestId);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|icon.svg).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
