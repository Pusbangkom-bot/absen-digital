import { downloadArchive } from "@/modules/archive";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, routeId } from "@/modules/master-data/interface/http";
import { pdfDelivery, workerTicketResponse } from "@/modules/documents/interface/pdf-worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string; archiveId: string }> };

/**
 * M7: unduh arsip final — byte PERSIS sama dengan saat finalisasi (hash diverifikasi; tidak pernah dirender ulang).
 * Admin saja; arsip wajib milik kegiatan pada URL (tanpa IDOR); attachment `no-store, private`; tanpa URL publik.
 */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: false });
    const delivery = pdfDelivery();
    const p = await ctx.params;
    if (delivery === "worker") return workerTicketResponse({ sid: session.sessionId, act: routeId(p.id), mode: "archive", aid: routeId(p.archiveId) });
    const out = await downloadArchive(routeId(p.id), routeId(p.archiveId), actorOf(session, req));
    return new Response(new Uint8Array(out.pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${out.fileName}"`,
        "Content-Length": String(out.pdf.length),
        "Cache-Control": "no-store, private",
        Pragma: "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "X-Archive-SHA256": out.sha256,
      },
    });
  })(req);
}
