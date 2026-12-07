import { resolvePrintTemplateCss, scopePrintRouteCss, type Orientation } from "@/modules/documents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TEMPLATE_RE = /^[a-z0-9._-]{1,64}$/i;

/**
 * M9.4 / M9.4.2 (WP-3) — Stylesheet cetak eksternal same-origin (`style-src 'self'`).
 * Menggunakan registri versi template `resolvePrintTemplateCss(template, orientation)` (G2)
 * lalu menyekop ketat seluruh aturan lewat `scopePrintRouteCss()` agar tidak pernah bocor
 * ke tema terang/gelap halaman administrasi pada navigasi SPA maupun Back/Forward.
 */
export function GET(req: Request) {
  const url = new URL(req.url);
  const orientation: Orientation = url.searchParams.get("orientasi") === "landscape" ? "landscape" : "portrait";
  const rawTemplate = url.searchParams.get("template") ?? "";
  const templateParam = TEMPLATE_RE.test(rawTemplate) ? rawTemplate : undefined;
  const resolved = resolvePrintTemplateCss(templateParam, orientation);
  const contentWidthMm = orientation === "landscape" ? 267 : 180;
  const css = scopePrintRouteCss(resolved.css, contentWidthMm);

  return new Response(css, {
    status: 200,
    headers: {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Print-Template-Version": resolved.resolvedVersion,
      "X-Print-Template-Matched": resolved.knownVersion ? "1" : "0",
    },
  });
}
