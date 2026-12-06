import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { documentCatalog, generateActivityDocument } from "@/modules/documents";
import { downloadBody } from "@/modules/documents/interface/http";
import { routeId } from "@/modules/master-data/interface/http";
import { pdfDelivery, workerTicketResponse } from "@/modules/documents/interface/pdf-worker";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Katalog dokumen kegiatan (jenis, jumlah bagian dari data nyata). Tanpa PII. */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    return NextResponse.json(await documentCatalog(id));
  })(req);
}

/**
 * Unduh PDF daftar hadir dinamis (admin saja). POST + CSRF + same-origin: render mahal tidak dapat dipicu
 * lintas situs. Parameter hanya jenis & orientasi (allowlist). Respons: attachment, no-store, private.
 * Tidak ada PII di URL; nama berkas tanpa identitas orang.
 */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const auth = await requireAdminApi(req, { mutation: true });
    const delivery = pdfDelivery();
    const id = routeId((await ctx.params).id);
    const raw = (await req.json().catch(() => null)) as unknown;
    const p = downloadBody.safeParse(raw);
    if (!p.success) throw new AppError("VALIDATION_FAILED");
    // M9.4: mode browser-print tidak merender PDF server-side di fungsi/server; pencetakan lewat /cetak/dokumen.
    if (delivery === "browser-print") {
      throw new AppError("DOCUMENT_UNAVAILABLE", { message: "Lingkungan ini menggunakan pencetakan melalui browser. Buka halaman Cetak / Simpan PDF." });
    }
    // M9.3C: di cloud PDF dibuat worker; API hanya menerbitkan tiket sekali pakai (tanpa PDF lewat fungsi).
    if (delivery === "worker") return workerTicketResponse({ sid: auth.session.sessionId, act: id, mode: "dynamic", kind: p.data.kind, o: p.data.orientation });
    const out = await generateActivityDocument(id, p.data.kind, p.data.orientation, { sessionId: auth.session.sessionId, requestId: req.headers.get("x-request-id") }, req.signal);
    const name = out.fileName;
    if (!/^[A-Za-z0-9._-]{1,160}$/.test(name)) throw new AppError("PDF_RENDER_FAILED");
    return new Response(new Uint8Array(out.pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Content-Length": String(out.pdf.length),
        "Cache-Control": "no-store, private",
        Pragma: "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  })(req);
}
